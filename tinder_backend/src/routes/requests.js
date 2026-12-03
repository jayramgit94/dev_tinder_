const express = require("express");
const mongoose = require("mongoose");
const { userAuth, invalidateAuthCache } = require("../middlewares/auth");
const requestsRouter = express.Router();
const User = require("../models/user");
const ConnectionRequest = require("../models/connectionRequest");
const { buildPairKey } = require("../models/connectionRequest");
const { createNotification } = require("../services/notificationService");

const notifySafely = async (payload) => {
  try {
    await createNotification(payload);
  } catch (err) {
    if (process.env.NODE_ENV !== "test") {
      console.error("[notification]", err.message);
    }
  }
};

const isBlockedBetween = (userA, userB) => {
  const aId = userA._id.toString();
  const bId = userB._id.toString();
  const aBlockedB = userA.blockedUsers?.some((id) => id.toString() === bId);
  const bBlockedA = userB.blockedUsers?.some((id) => id.toString() === aId);
  return Boolean(aBlockedB || bBlockedA);
};

const sendMatchNotifications = async (fromUser, toUser, isSuper) => {
  await Promise.all([
    notifySafely({
      userId: toUser._id,
      type: "match",
      title: isSuper ? `⭐ Super match with ${fromUser.firstName}!` : `It's a match with ${fromUser.firstName}!`,
      body: "You both connected — start chatting",
      fromUserId: fromUser._id,
      link: "/app/inbox",
    }),
    notifySafely({
      userId: fromUser._id,
      type: "match",
      title: isSuper ? `⭐ Super match with ${toUser.firstName}!` : `It's a match with ${toUser.firstName}!`,
      body: "You both connected — start chatting",
      fromUserId: toUser._id,
      link: "/app/inbox",
    }),
  ]);
};

const validateSwipeTarget = async (fromUser, toUserId) => {
  if (!mongoose.isValidObjectId(toUserId)) {
    return { error: { status: 400, message: "Invalid user ID" } };
  }
  if (fromUser._id.toString() === toUserId) {
    return { error: { status: 400, message: "You cannot send a connection request to yourself" } };
  }

  const toUser = await User.findById(toUserId).select("firstName blockedUsers").lean();
  if (!toUser) {
    return { error: { status: 404, message: "User not found" } };
  }
  if (isBlockedBetween(fromUser, toUser)) {
    return { error: { status: 403, message: "User blocked" } };
  }

  return { toUser };
};

const executeSwipe = async ({ fromUser, toUser, status, isSuper = false }) => {
  const fromUserId = fromUser._id;
  const toUserId = toUser._id;
  const pairKey = buildPairKey(fromUserId, toUserId);

  const existing = await ConnectionRequest.findOne({ pairKey });
  if (existing) {
    if (existing.fromUserId.toString() === fromUserId.toString()) {
      return { statusCode: 400, body: { message: "Connection already exists" } };
    }

    if (existing.status === "interested" && status === "interested") {
      const updated = await ConnectionRequest.findOneAndUpdate(
        { _id: existing._id, status: "interested" },
        { $set: { status: "accepted" } },
        { returnDocument: "after" },
      );
      if (!updated) {
        return { statusCode: 400, body: { message: "Connection already exists" } };
      }

      await sendMatchNotifications(fromUser, toUser, isSuper);
      return {
        statusCode: 200,
        body: {
          message: isSuper ? "Super match!" : "It's a match!",
          matched: true,
          ...(isSuper ? { super: true } : {}),
          data: updated,
        },
      };
    }

    if (existing.status === "interested" && status === "ignore") {
      const updated = await ConnectionRequest.findOneAndUpdate(
        { _id: existing._id, status: "interested" },
        { $set: { status: "rejected" } },
        { returnDocument: "after" },
      );
      if (!updated) {
        return { statusCode: 400, body: { message: "Connection already exists" } };
      }
      return {
        statusCode: 200,
        body: { message: "Connection request sent", matched: false, data: updated },
      };
    }

    return { statusCode: 400, body: { message: "Connection already exists" } };
  }

  let connectionRequest;
  try {
    connectionRequest = await ConnectionRequest.create({ fromUserId, toUserId, pairKey, status });
  } catch (err) {
    if (err.code === 11000) {
      const raceExisting = await ConnectionRequest.findOne({ pairKey });
      if (
        raceExisting &&
        raceExisting.fromUserId.toString() === toUserId.toString() &&
        raceExisting.status === "interested" &&
        status === "interested"
      ) {
        const updated = await ConnectionRequest.findOneAndUpdate(
          { _id: raceExisting._id, status: "interested" },
          { $set: { status: "accepted" } },
          { returnDocument: "after" },
        );
        if (updated) {
          await sendMatchNotifications(fromUser, toUser, isSuper);
          return {
            statusCode: 200,
            body: {
              message: isSuper ? "Super match!" : "It's a match!",
              matched: true,
              ...(isSuper ? { super: true } : {}),
              data: updated,
            },
          };
        }
      }
      return { statusCode: 400, body: { message: "Connection already exists" } };
    }
    throw err;
  }

  if (status === "interested") {
    await notifySafely({
      userId: toUserId,
      type: "request",
      title: isSuper ? `⭐ ${fromUser.firstName} Super Connected!` : `${fromUser.firstName} wants to connect`,
      body: isSuper
        ? "They highlighted you — review their profile"
        : "Review their profile and accept to start collaborating",
      fromUserId,
      link: "/app/profile",
    });
  }

  return {
    statusCode: 200,
    body: {
      message: isSuper ? "Super Connect sent!" : "Connection request sent",
      matched: false,
      ...(isSuper ? { super: true } : {}),
      data: connectionRequest,
    },
  };
};

requestsRouter.post("/request/send/:status/:toUserId", userAuth, async (req, res) => {
  try {
    const { toUserId, status } = req.params;
    if (!["interested", "ignore"].includes(status)) {
      return res.status(400).json({ message: "Invalid status value" });
    }

    const { error, toUser } = await validateSwipeTarget(req.user, toUserId);
    if (error) {
      return res.status(error.status).json({ message: error.message });
    }

    const result = await executeSwipe({ fromUser: req.user, toUser, status });
    return res.status(result.statusCode).json(result.body);
  } catch (err) {
    return res.status(400).json({ message: err.message });
  }
});

requestsRouter.post("/request/super/:toUserId", userAuth, async (req, res) => {
  const fromUserId = req.user._id;
  const previousSuperAt = req.user.lastSuperConnectAt || null;
  let quotaClaimed = false;

  try {
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    if (previousSuperAt && previousSuperAt.getTime() > dayAgo) {
      return res.status(429).json({ message: "Super Connect available once per day" });
    }

    const { toUserId } = req.params;
    const { error, toUser } = await validateSwipeTarget(req.user, toUserId);
    if (error) {
      return res.status(error.status).json({ message: error.message });
    }

    const pairKey = buildPairKey(fromUserId, toUser._id);
    const existing = await ConnectionRequest.findOne({ pairKey });
    if (existing && (existing.fromUserId.toString() === fromUserId.toString() || existing.status !== "interested")) {
      return res.status(400).json({ message: "Connection already exists" });
    }

    const dayAgoDate = new Date(dayAgo);
    const claimed = await User.findOneAndUpdate(
      {
        _id: fromUserId,
        $or: [{ lastSuperConnectAt: null }, { lastSuperConnectAt: { $lte: dayAgoDate } }],
      },
      { $set: { lastSuperConnectAt: new Date() } },
      { returnDocument: "after" },
    );

    if (!claimed) {
      return res.status(429).json({ message: "Super Connect available once per day" });
    }
    quotaClaimed = true;
    invalidateAuthCache(fromUserId);

    const result = await executeSwipe({
      fromUser: req.user,
      toUser,
      status: "interested",
      isSuper: true,
    });

    if (result.statusCode >= 400) {
      await User.updateOne({ _id: fromUserId }, { $set: { lastSuperConnectAt: previousSuperAt } });
      invalidateAuthCache(fromUserId);
    }

    return res.status(result.statusCode).json(result.body);
  } catch (err) {
    if (quotaClaimed) {
      await User.updateOne({ _id: fromUserId }, { $set: { lastSuperConnectAt: previousSuperAt } }).catch(() => {});
    }
    return res.status(400).json({ message: err.message });
  }
});

requestsRouter.delete("/request/undo/:toUserId", userAuth, async (req, res) => {
  try {
    const { toUserId } = req.params;
    if (!mongoose.isValidObjectId(toUserId)) {
      return res.status(400).json({ message: "Invalid user ID" });
    }

    const deleted = await ConnectionRequest.findOneAndDelete({
      fromUserId: req.user._id,
      toUserId,
      status: { $in: ["ignore", "interested"] },
    });
    if (!deleted) return res.status(404).json({ message: "Nothing to undo" });
    return res.json({ message: "Undone", data: deleted });
  } catch (err) {
    return res.status(400).json({ message: err.message });
  }
});

requestsRouter.post("/request/review/:status/:requestId", userAuth, async (req, res) => {
  try {
    const { requestId, status } = req.params;
    if (!["accepted", "rejected"].includes(status)) {
      return res.status(400).json({ message: "Invalid status" });
    }
    if (!mongoose.isValidObjectId(requestId)) {
      return res.status(400).json({ message: "Invalid request ID" });
    }

    const connectionRequest = await ConnectionRequest.findOneAndUpdate(
      {
        _id: requestId,
        toUserId: req.user._id,
        status: "interested",
      },
      { $set: { status } },
      { returnDocument: "after" },
    );
    if (!connectionRequest) return res.status(404).json({ message: "Request not found" });

    if (status === "accepted") {
      await notifySafely({
        userId: connectionRequest.fromUserId,
        type: "match",
        title: `${req.user.firstName} accepted your request!`,
        body: "It's a match — start chatting now",
        fromUserId: req.user._id,
        link: "/app/inbox",
      });
    } else if (status === "rejected") {
      await notifySafely({
        userId: connectionRequest.fromUserId,
        type: "request",
        title: `${req.user.firstName} declined your request`,
        body: "Keep exploring — more developers are waiting",
        fromUserId: req.user._id,
        link: "/app",
      });
    }

    return res.json({ message: `Request ${status}`, data: connectionRequest });
  } catch (err) {
    return res.status(400).json({ message: err.message });
  }
});

module.exports = requestsRouter;
