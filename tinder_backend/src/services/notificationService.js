const Notification = require("../models/notification");
const User = require("../models/user");

const populateFromUser = async (notification) => {
  const doc = notification.toObject ? notification.toObject() : notification;
  if (doc.fromUserId) {
    const fromUser = await User.findById(doc.fromUserId).select("firstName lastName photoUrl").lean();
    return { ...doc, fromUser };
  }
  return doc;
};

const populateNotifications = async (notifications = []) => {
  if (!notifications.length) return [];

  const docs = notifications.map((n) => (n.toObject ? n.toObject() : n));
  const fromUserIds = Array.from(
    new Set(docs.map((d) => d.fromUserId?.toString()).filter(Boolean)),
  );

  let userMap = new Map();
  if (fromUserIds.length > 0) {
    const users = await User.find({ _id: { $in: fromUserIds } })
      .select("firstName lastName photoUrl")
      .lean();
    userMap = new Map(users.map((u) => [u._id.toString(), u]));
  }

  return docs.map((doc) => {
    if (!doc.fromUserId) return doc;
    const fromUser = userMap.get(doc.fromUserId.toString()) || null;
    return { ...doc, fromUser };
  });
};

const createNotification = async ({ userId, type, title, body, fromUserId, link }) => {
  const notification = await Notification.create({
    userId,
    type,
    title,
    body,
    fromUserId: fromUserId || null,
    link: link || null,
  });

  return populateFromUser(notification);
};

module.exports = { createNotification, populateFromUser, populateNotifications };
