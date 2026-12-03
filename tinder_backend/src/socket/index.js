const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const User = require("../models/user");
const ConnectionRequest = require("../models/connectionRequest");
const { buildPairKey } = require("../models/connectionRequest");
const { recordWsEvent } = require("../utils/telemetry");
const { recordPromWsEvent } = require("../utils/prometheusMetrics");

const parseCookieHeader = (header = "") =>
  header.split(";").reduce((acc, part) => {
    const [key, ...rest] = part.trim().split("=");
    if (key) {
      try {
        acc[key] = decodeURIComponent(rest.join("=") || "");
      } catch {
        acc[key] = rest.join("=") || "";
      }
    }
    return acc;
  }, {});

const authenticateSocket = async (socket, next) => {
  try {
    const parsed = parseCookieHeader(socket.handshake.headers.cookie || "");
    const token = parsed.token || socket.handshake.auth?.token;

    if (!token) {
      return next(new Error("Unauthorized"));
    }

    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      return next(new Error("JWT secret not configured"));
    }

    const decoded = jwt.verify(token, jwtSecret);
    if (!decoded?.userId || !mongoose.isValidObjectId(decoded.userId)) {
      return next(new Error("Invalid token"));
    }

    const user = await User.findById(decoded.userId).select("-password");
    if (!user) {
      return next(new Error("User not found"));
    }

    socket.user = user;
    return next();
  } catch {
    return next(new Error("Invalid token"));
  }
};

const canSocketCommunicate = async (userId, targetUserId) => {
  if (!mongoose.isValidObjectId(targetUserId) || userId === targetUserId) {
    return false;
  }

  const pairKey = buildPairKey(userId, targetUserId);
  const [match, users] = await Promise.all([
    ConnectionRequest.findOne({ pairKey, status: "accepted" }).lean(),
    User.find({ _id: { $in: [userId, targetUserId] } }).select("blockedUsers").lean(),
  ]);

  if (!match || users.length < 2) return false;

  const isBlocked = users.some((u) =>
    u.blockedUsers?.some((id) => {
      const idStr = id.toString();
      return (u._id.toString() === userId && idStr === targetUserId) ||
        (u._id.toString() === targetUserId && idStr === userId);
    }),
  );

  return !isBlocked;
};

const initSocket = (io) => {
  io.use(authenticateSocket);

  io.on("connection", (socket) => {
    const userId = socket.user._id.toString();
    socket.join(`user:${userId}`);

    socket.on("join_chat", async ({ targetUserId } = {}) => {
      recordWsEvent();
      recordPromWsEvent("join_chat");
      if (!targetUserId) return;
      const allowed = await canSocketCommunicate(userId, targetUserId);
      if (!allowed) return;
      const room = buildPairKey(userId, targetUserId);
      socket.join(`chat:${room}`);
    });

    socket.on("leave_chat", ({ targetUserId } = {}) => {
      recordWsEvent();
      recordPromWsEvent("leave_chat");
      if (targetUserId && mongoose.isValidObjectId(targetUserId)) {
        const room = buildPairKey(userId, targetUserId);
        socket.leave(`chat:${room}`);
      }
    });

    socket.on("typing", async ({ targetUserId, isTyping } = {}) => {
      recordWsEvent();
      recordPromWsEvent("typing");
      if (!targetUserId) return;
      const allowed = await canSocketCommunicate(userId, targetUserId);
      if (!allowed) return;
      io.to(`user:${targetUserId}`).emit("typing", {
        fromUserId: userId,
        isTyping: Boolean(isTyping),
      });
    });

    socket.on("disconnect", () => {
      /* user room cleaned up automatically */
    });
  });
};

module.exports = { initSocket, canSocketCommunicate };
