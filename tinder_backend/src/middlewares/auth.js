const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const User = require("../models/user");

const AUTH_CACHE_TTL_MS =
  process.env.NODE_ENV === "test"
    ? 0
    : parseInt(process.env.AUTH_CACHE_TTL_MS || "5000", 10);
const AUTH_CACHE_MAX = 5000;
const authCache = new Map();

const getCachedUser = (userId) => {
  if (AUTH_CACHE_TTL_MS <= 0) return null;
  const entry = authCache.get(userId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    authCache.delete(userId);
    return null;
  }
  return entry.user;
};

const setCachedUser = (userId, user) => {
  if (AUTH_CACHE_TTL_MS <= 0) return;
  if (authCache.size >= AUTH_CACHE_MAX) {
    const oldestKey = authCache.keys().next().value;
    if (oldestKey) authCache.delete(oldestKey);
  }
  authCache.set(userId, { user, expiresAt: Date.now() + AUTH_CACHE_TTL_MS });
};

const invalidateAuthCache = (userId) => {
  if (userId) authCache.delete(userId.toString());
};

const userAuth = async (req, res, next) => {
  const token = req.cookies?.token;

  if (!token) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    return res.status(500).json({ success: false, message: "JWT secret is not configured" });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, jwtSecret);
  } catch {
    return res.status(401).json({ success: false, message: "Invalid token" });
  }

  if (!decoded?.userId || !mongoose.isValidObjectId(decoded.userId)) {
    return res.status(401).json({ success: false, message: "Invalid token" });
  }

  try {
    const userIdStr = decoded.userId.toString();
    let user = getCachedUser(userIdStr);
    if (!user) {
      user = await User.findById(decoded.userId).select("-password").lean();
      if (!user) {
        return res.status(404).json({ success: false, message: "User not found" });
      }
      setCachedUser(userIdStr, user);
    }

    req.user = user;
    return next();
  } catch {
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
};

module.exports = {
  userAuth,
  invalidateAuthCache,
};
