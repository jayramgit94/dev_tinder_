const express = require("express");
const mongoose = require("mongoose");
const userRouter = express.Router();
const { userAuth, invalidateAuthCache } = require("../middlewares/auth");
const User = require("../models/user");
const ConnectionRequest = require("../models/connectionRequest");
const Message = require("../models/message");
const Report = require("../models/report");
const { buildMatchContext, calcMatchProfile } = require("../utils/compat");
const { escapeRegex } = require("../utils/validation");

const USER_SAFE = "firstName lastName photoUrl age gender about skills city githubUrl linkedinUrl portfolioUrl calendlyUrl lookingFor";
const FEED_TOTAL_CACHE_TTL_MS =
  process.env.NODE_ENV === "test"
    ? 0
    : parseInt(process.env.FEED_TOTAL_CACHE_TTL_MS || "5000", 10);
const feedTotalCache = new Map();

const getCachedFeedTotal = (key) => {
  if (FEED_TOTAL_CACHE_TTL_MS <= 0) return null;
  const entry = feedTotalCache.get(key);
  if (!entry || Date.now() > entry.expiresAt) {
    if (entry) feedTotalCache.delete(key);
    return null;
  }
  return entry.total;
};

const setCachedFeedTotal = (key, total) => {
  if (FEED_TOTAL_CACHE_TTL_MS <= 0) return;
  if (feedTotalCache.size >= 5000) {
    const firstKey = feedTotalCache.keys().next().value;
    if (firstKey) feedTotalCache.delete(firstKey);
  }
  feedTotalCache.set(key, { total, expiresAt: Date.now() + FEED_TOTAL_CACHE_TTL_MS });
};

const mapSafeUser = (user, extra = {}) => {
  if (!user) return null;
  return {
    _id: user._id.toString(),
    firstName: user.firstName,
    lastName: user.lastName,
    photoUrl: user.photoUrl,
    age: user.age,
    gender: user.gender,
    about: user.about,
    skills: user.skills,
    city: user.city,
    githubUrl: user.githubUrl,
    linkedinUrl: user.linkedinUrl,
    portfolioUrl: user.portfolioUrl,
    calendlyUrl: user.calendlyUrl,
    lookingFor: user.lookingFor,
    ...extra,
  };
};

userRouter.get("/user/requests/received", userAuth, async (req, res) => {
  try {
    const rows = await ConnectionRequest.find({ toUserId: req.user._id, status: "interested" })
      .populate("fromUserId", USER_SAFE)
      .lean();
    const data = rows
      .filter((r) => Boolean(r.fromUserId))
      .map((r) => ({ ...r, fromUserId: mapSafeUser(r.fromUserId) }));
    res.json({ data });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

userRouter.get("/user/requests/sent", userAuth, async (req, res) => {
  try {
    const rows = await ConnectionRequest.find({ fromUserId: req.user._id, status: "interested" })
      .populate("toUserId", USER_SAFE)
      .lean();
    const data = rows
      .filter((r) => Boolean(r.toUserId))
      .map((r) => ({ ...r, toUserId: mapSafeUser(r.toUserId) }));
    res.json({ data });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

userRouter.get("/user/connections", userAuth, async (req, res) => {
  try {
    const rows = await ConnectionRequest.find({
      $or: [
        { toUserId: req.user._id, status: "accepted" },
        { fromUserId: req.user._id, status: "accepted" },
      ],
    })
      .populate("fromUserId", USER_SAFE)
      .populate("toUserId", USER_SAFE)
      .lean();
    const data = rows
      .filter((r) => Boolean(r.fromUserId) && Boolean(r.toUserId))
      .map((r) => ({
        ...r,
        fromUserId: mapSafeUser(r.fromUserId),
        toUserId: mapSafeUser(r.toUserId),
      }));
    res.json({ data });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

userRouter.get("/user/stats", userAuth, async (req, res) => {
  try {
    const userId = req.user._id;
    const [received, sent, matches, unreadMessages] = await Promise.all([
      ConnectionRequest.countDocuments({ toUserId: userId, status: "interested" }),
      ConnectionRequest.countDocuments({ fromUserId: userId, status: "interested" }),
      ConnectionRequest.countDocuments({
        $or: [{ toUserId: userId, status: "accepted" }, { fromUserId: userId, status: "accepted" }],
      }),
      Message.countDocuments({ toUserId: userId, readAt: null }),
    ]);
    res.json({ data: { received, sent, matches, unreadMessages } });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

userRouter.get("/user/search", userAuth, async (req, res) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 64) : "";
    const city = typeof req.query.city === "string" ? req.query.city.trim().slice(0, 64) : "";
    const skills = typeof req.query.skills === "string" ? req.query.skills : "";

    const excludedIds = [req.user._id, ...(req.user.blockedUsers || [])];
    const filter = {
      _id: { $nin: excludedIds },
      blockedUsers: { $ne: req.user._id },
      onboardingComplete: true,
    };

    if (city) filter.city = { $regex: escapeRegex(city), $options: "i" };
    if (skills.trim()) {
      const list = skills.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
      if (list.length) filter.skills = { $in: list };
    }
    if (q) {
      const safeQ = escapeRegex(q);
      filter.$or = [
        { firstName: { $regex: safeQ, $options: "i" } },
        { lastName: { $regex: safeQ, $options: "i" } },
        { about: { $regex: safeQ, $options: "i" } },
        { skills: { $regex: safeQ, $options: "i" } },
      ];
    }
    const users = await User.find(filter).select(USER_SAFE).limit(20).lean();
    const matchCtx = buildMatchContext(req.user);
    const ranked = users
      .map((u) => {
        const { compatibility, matchScore, matchReasons } = calcMatchProfile(req.user, u, matchCtx);
        return mapSafeUser(u, { compatibility, matchScore, matchReasons });
      })
      .sort((a, b) => b.matchScore - a.matchScore);
    res.json({ data: ranked });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

userRouter.post("/user/block/:userId", userAuth, async (req, res) => {
  try {
    const targetId = req.params.userId;
    if (!mongoose.isValidObjectId(targetId)) {
      return res.status(400).json({ message: "Invalid user ID" });
    }
    if (targetId === req.user._id.toString()) {
      return res.status(400).json({ message: "You cannot block yourself" });
    }

    const targetExists = await User.exists({ _id: targetId });
    if (!targetExists) {
      return res.status(404).json({ message: "User not found" });
    }

    await Promise.all([
      User.updateOne({ _id: req.user._id }, { $addToSet: { blockedUsers: targetId } }),
      ConnectionRequest.deleteMany({
        $or: [
          { fromUserId: req.user._id, toUserId: targetId },
          { fromUserId: targetId, toUserId: req.user._id },
        ],
      }),
    ]);
    invalidateAuthCache(req.user._id);

    return res.json({ message: "User blocked" });
  } catch (err) {
    return res.status(400).json({ message: err.message });
  }
});

userRouter.post("/user/report", userAuth, async (req, res) => {
  try {
    const { userId, reason } = req.body || {};
    if (!userId || typeof reason !== "string" || !reason.trim()) {
      return res.status(400).json({ message: "userId and reason required" });
    }
    if (!mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ message: "Invalid user ID" });
    }
    if (userId.toString() === req.user._id.toString()) {
      return res.status(400).json({ message: "You cannot report yourself" });
    }
    const targetExists = await User.exists({ _id: userId });
    if (!targetExists) {
      return res.status(404).json({ message: "User not found" });
    }

    await Report.create({
      reporterId: req.user._id,
      reportedId: userId,
      reason: reason.trim().slice(0, 500),
    });
    return res.json({ message: "Report submitted" });
  } catch (err) {
    return res.status(400).json({ message: err.message });
  }
});

userRouter.get("/feed", userAuth, async (req, res) => {
  try {
    const loggedInUser = req.user;
    const rawPage = parseInt(req.query.page, 10);
    const rawLimit = parseInt(req.query.limit, 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Math.min(Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 10, 50);
    const skip = (page - 1) * limit;
    const { city, gender, skills } = req.query;

    const [connectionRequests, blockedByUsers] = await Promise.all([
      ConnectionRequest.find({
        $or: [{ fromUserId: loggedInUser._id }, { toUserId: loggedInUser._id }],
      }).select("fromUserId toUserId").lean(),
      User.find({ blockedUsers: loggedInUser._id }).select("_id").lean(),
    ]);

    const hide = new Set([loggedInUser._id.toString(), ...(loggedInUser.blockedUsers || []).map(String)]);
    for (let i = 0; i < connectionRequests.length; i += 1) {
      hide.add(connectionRequests[i].fromUserId.toString());
      hide.add(connectionRequests[i].toUserId.toString());
    }
    for (let i = 0; i < blockedByUsers.length; i += 1) {
      hide.add(blockedByUsers[i]._id.toString());
    }

    const filter = {
      _id: { $nin: Array.from(hide) },
      onboardingComplete: true,
    };
    if (typeof city === "string" && city.trim()) {
      filter.city = { $regex: escapeRegex(city.trim().slice(0, 64)), $options: "i" };
    }
    if (gender && ["male", "female", "other"].includes(gender)) filter.gender = gender;
    if (typeof skills === "string" && skills.trim()) {
      const list = skills.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
      if (list.length) filter.skills = { $in: list };
    }

    const usersWithExtra = await User.find(filter)
      .select(USER_SAFE)
      .sort({ _id: 1 })
      .skip(skip)
      .limit(limit + 1)
      .lean();
    const hasMore = usersWithExtra.length > limit;
    const users = hasMore ? usersWithExtra.slice(0, limit) : usersWithExtra;

    let total;
    if (!hasMore) {
      total = skip + users.length;
    } else {
      const cacheKey = `${loggedInUser._id}:${city || ""}:${gender || ""}:${skills || ""}`;
      total = getCachedFeedTotal(cacheKey);
      if (total === null) {
        total = await User.countDocuments(filter);
        setCachedFeedTotal(cacheKey, total);
      }
    }

    const matchCtx = buildMatchContext(loggedInUser);
    const ranked = users
      .map((u) => {
        const { compatibility, matchScore, matchReasons } = calcMatchProfile(loggedInUser, u, matchCtx);
        return mapSafeUser(u, { compatibility, matchScore, matchReasons });
      })
      .sort((a, b) => b.matchScore - a.matchScore);

    res.json({
      data: ranked,
      total,
      page,
      limit,
      hasMore,
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

module.exports = userRouter;
