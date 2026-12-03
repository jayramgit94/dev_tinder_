const express = require("express");
const mongoose = require("mongoose");
const { userAuth } = require("../middlewares/auth");
const User = require("../models/user");
const ConnectionRequest = require("../models/connectionRequest");
const Message = require("../models/message");
const { createNotification } = require("../services/notificationService");
const { getIO } = require("../socket/ioInstance");

const messagesRouter = express.Router();

const notifySafely = async (payload) => {
  try {
    await createNotification(payload);
  } catch (err) {
    if (process.env.NODE_ENV !== "test") {
      console.error("[notification]", err.message);
    }
  }
};

const canUsersMessageEachOther = async (userAId, userBId) => {
  const acceptedConnection = await ConnectionRequest.findOne({
    status: "accepted",
    $or: [
      { fromUserId: userAId, toUserId: userBId },
      { fromUserId: userBId, toUserId: userAId },
    ],
  }).lean();
  return Boolean(acceptedConnection);
};

const isBlockedBetween = (userA, userB) => {
  const aId = userA._id.toString();
  const bId = userB._id.toString();
  const aBlockedB = userA.blockedUsers?.some((id) => id.toString() === bId);
  const bBlockedA = userB.blockedUsers?.some((id) => id.toString() === aId);
  return Boolean(aBlockedB || bBlockedA);
};

const buildConversationSummary = async (currentUser, acceptedConnections) => {
  if (!acceptedConnections.length) return [];

  const currentUserId = currentUser._id;
  const currentIdStr = currentUserId.toString();

  const connectionPeers = acceptedConnections.map((connection) => {
    const otherUserId =
      connection.fromUserId.toString() === currentIdStr
        ? connection.toUserId
        : connection.fromUserId;
    return { connection, otherUserId, otherIdStr: otherUserId.toString() };
  });

  const peerObjectIds = connectionPeers.map((p) => p.otherUserId);

  const [peerUsers, latestDocs, unreadDocs] = await Promise.all([
    User.find({ _id: { $in: peerObjectIds } })
      .select("firstName lastName photoUrl")
      .lean(),
    Message.aggregate([
      {
        $match: {
          $or: [
            { fromUserId: currentUserId, toUserId: { $in: peerObjectIds } },
            { fromUserId: { $in: peerObjectIds }, toUserId: currentUserId },
          ],
        },
      },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: {
            $cond: [{ $eq: ["$fromUserId", currentUserId] }, "$toUserId", "$fromUserId"],
          },
          doc: { $first: "$$ROOT" },
        },
      },
    ]),
    Message.aggregate([
      {
        $match: {
          toUserId: currentUserId,
          fromUserId: { $in: peerObjectIds },
          readAt: null,
        },
      },
      {
        $group: {
          _id: "$fromUserId",
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  const currentUserSummary = {
    _id: currentUser._id,
    firstName: currentUser.firstName,
    lastName: currentUser.lastName,
    photoUrl: currentUser.photoUrl,
  };
  const userMap = new Map(peerUsers.map((u) => [u._id.toString(), u]));
  userMap.set(currentIdStr, currentUserSummary);

  const latestMap = new Map(latestDocs.map((entry) => [entry._id.toString(), entry.doc]));
  const unreadMap = new Map(unreadDocs.map((entry) => [entry._id.toString(), entry.count]));

  const conversations = [];
  for (const { connection, otherIdStr } of connectionPeers) {
    const matchUser = userMap.get(otherIdStr);
    if (!matchUser) continue;

    const rawLatest = latestMap.get(otherIdStr) || null;
    const latestMessage = rawLatest
      ? {
          ...rawLatest,
          fromUserId: userMap.get(rawLatest.fromUserId.toString()) || rawLatest.fromUserId,
          toUserId: userMap.get(rawLatest.toUserId.toString()) || rawLatest.toUserId,
        }
      : null;

    conversations.push({
      matchUser,
      latestMessage,
      unreadCount: unreadMap.get(otherIdStr) || 0,
      connectionId: connection._id,
    });
  }

  conversations.sort((a, b) => {
    const aTime = a.latestMessage?.createdAt ? new Date(a.latestMessage.createdAt).getTime() : 0;
    const bTime = b.latestMessage?.createdAt ? new Date(b.latestMessage.createdAt).getTime() : 0;
    return bTime - aTime;
  });

  return conversations;
};

messagesRouter.get("/inbox/conversations", userAuth, async (req, res) => {
  try {
    const currentUserId = req.user._id;
    const acceptedConnections = await ConnectionRequest.find({
      status: "accepted",
      $or: [{ fromUserId: currentUserId }, { toUserId: currentUserId }],
    }).lean();

    const conversations = await buildConversationSummary(req.user, acceptedConnections);
    return res.json({ message: "Inbox conversations retrieved successfully", data: conversations });
  } catch (error) {
    return res.status(400).send("ERROR: " + error.message);
  }
});

messagesRouter.get("/chat/:targetUserId/messages", userAuth, async (req, res) => {
  try {
    const { targetUserId } = req.params;
    const currentUserId = req.user._id;

    if (!mongoose.isValidObjectId(targetUserId)) {
      return res.status(400).send("Invalid user ID");
    }

    if (currentUserId.toString() === targetUserId) {
      return res.status(400).send("You cannot chat with yourself");
    }

    const rawLimit = parseInt(req.query.limit, 10);
    const limit = Math.min(Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 100, 200);

    const [targetUser, canMessage, recentMessagesDesc] = await Promise.all([
      User.findById(targetUserId).select("firstName lastName photoUrl blockedUsers").lean(),
      canUsersMessageEachOther(currentUserId, targetUserId),
      Message.find({
        $or: [
          { fromUserId: currentUserId, toUserId: targetUserId },
          { fromUserId: targetUserId, toUserId: currentUserId },
        ],
      })
        .sort({ createdAt: -1 })
        .limit(limit)
        .populate("fromUserId", "firstName lastName photoUrl")
        .populate("toUserId", "firstName lastName photoUrl")
        .lean(),
    ]);

    if (!targetUser) return res.status(404).send("User not found");
    if (isBlockedBetween(req.user, targetUser)) {
      return res.status(403).send("User blocked");
    }
    if (!canMessage) return res.status(403).send("You can only message accepted matches");

    const messages = recentMessagesDesc.reverse();

    if (req.user.readReceipts !== false) {
      const hasUnread = messages.some(
        (m) => m.toUserId?._id?.toString() === currentUserId.toString() && !m.readAt,
      );
      if (hasUnread) {
        await Message.updateMany(
          { fromUserId: targetUserId, toUserId: currentUserId, readAt: null },
          { $set: { readAt: new Date() } },
        );
      }
    }

    const safeTargetUser = {
      _id: targetUser._id,
      firstName: targetUser.firstName,
      lastName: targetUser.lastName,
      photoUrl: targetUser.photoUrl,
    };

    return res.json({
      message: "Chat messages retrieved successfully",
      data: messages,
      targetUser: safeTargetUser,
    });
  } catch (error) {
    return res.status(400).send("ERROR: " + error.message);
  }
});

messagesRouter.post("/chat/:targetUserId/messages", userAuth, async (req, res) => {
  try {
    const { targetUserId } = req.params;
    const { messageText } = req.body || {};
    const currentUserId = req.user._id;

    if (!mongoose.isValidObjectId(targetUserId)) {
      return res.status(400).send("Invalid user ID");
    }

    if (!messageText || typeof messageText !== "string" || !messageText.trim()) {
      return res.status(400).send("Message text is required");
    }

    if (messageText.trim().length > 2000) {
      return res.status(400).send("Message text must be 2000 characters or fewer");
    }

    if (currentUserId.toString() === targetUserId) {
      return res.status(400).send("You cannot chat with yourself");
    }

    const targetUser = await User.findById(targetUserId).select("firstName blockedUsers");
    if (!targetUser) return res.status(404).send("User not found");
    if (isBlockedBetween(req.user, targetUser)) {
      return res.status(403).send("User blocked");
    }

    const canMessage = await canUsersMessageEachOther(currentUserId, targetUserId);
    if (!canMessage) return res.status(403).send("You can only message accepted matches");

    const trimmed = messageText.trim();
    const message = await Message.create({
      fromUserId: currentUserId,
      toUserId: targetUserId,
      messageText: trimmed,
    });

    const populatedMessage = await Message.findById(message._id)
      .populate("fromUserId", "firstName lastName photoUrl")
      .populate("toUserId", "firstName lastName photoUrl");

    await notifySafely({
      userId: targetUserId,
      type: "message",
      title: `${req.user.firstName} sent you a message`,
      body: trimmed.slice(0, 100),
      fromUserId: currentUserId,
      link: "/app/inbox",
    });

    const io = getIO();
    if (io) {
      const room = [currentUserId.toString(), targetUserId.toString()].sort().join(":");
      io.to(`chat:${room}`).emit("new_message", populatedMessage);
      io.to(`user:${targetUserId}`).emit("new_message", populatedMessage);
    }

    return res.status(201).json({ message: "Message sent successfully", data: populatedMessage });
  } catch (error) {
    return res.status(400).send("ERROR: " + error.message);
  }
});

module.exports = messagesRouter;
