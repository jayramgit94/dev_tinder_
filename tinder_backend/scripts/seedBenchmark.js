const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const mongoose = require("mongoose");
const bcrypt = require("bcrypt");
const User = require("../src/models/user");
const ConnectionRequest = require("../src/models/connectionRequest");
const Message = require("../src/models/message");
const Notification = require("../src/models/notification");

const parseArg = (name, fallback) => {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
};

const hasFlag = (name) => process.argv.includes(`--${name}`);

const CITIES = ["Bangalore", "Mumbai", "Hyderabad", "Pune", "Delhi", "Chennai", "Remote"];
const GENDERS = ["male", "female", "other"];
const SKILL_POOL = [
  "JavaScript",
  "TypeScript",
  "React",
  "Next.js",
  "Node.js",
  "Express",
  "MongoDB",
  "PostgreSQL",
  "Redis",
  "Docker",
  "Kubernetes",
  "Go",
  "Python",
  "FastAPI",
  "AWS",
  "GraphQL",
  "Tailwind CSS",
  "System Design",
];
const LOOKING_FOR = ["Hackathon", "Co-founder", "Open Source", "Side Project", "Mentorship"];

const pickSkills = (seed) => {
  const count = 3 + (seed % 4);
  const picked = [];
  for (let i = 0; i < count; i += 1) {
    picked.push(SKILL_POOL[(seed * 3 + i * 5) % SKILL_POOL.length]);
  }
  return Array.from(new Set(picked));
};

const run = async () => {
  const userCount = Math.max(100, parseInt(parseArg("users", "2000"), 10));
  const clean = hasFlag("clean");
  const confirmClean = hasFlag("confirm-clean");
  const mongoUri = parseArg("uri", process.env.BENCHMARK_MONGO_URI || process.env.MONGO_URI);

  if (!mongoUri) {
    console.error("MONGO_URI or BENCHMARK_MONGO_URI (or --uri=...) is required.");
    process.exit(1);
  }

  const isLocal =
    mongoUri.includes("127.0.0.1") ||
    mongoUri.includes("localhost") ||
    mongoUri.includes("mongodb://mongo");

  if (clean && !isLocal && !confirmClean) {
    console.error("Refusing to wipe a non-local database without --confirm-clean.");
    process.exit(1);
  }

  const startedAt = Date.now();
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });
  console.log(`Connected to ${mongoose.connection.db.databaseName}`);

  if (clean) {
    await Promise.all([
      User.deleteMany({ email: /@devtinder\.local$/ }),
      ConnectionRequest.deleteMany({}),
      Message.deleteMany({}),
      Notification.deleteMany({}),
    ]);
    console.log("Cleaned previous benchmark data.");
  }

  // Low bcrypt rounds strictly for synthetic benchmark seeding speed.
  const passwordHash = await bcrypt.hash("BenchPass123!", 4);
  const batchSize = 1000;
  const userIds = [];

  for (let offset = 0; offset < userCount; offset += batchSize) {
    const end = Math.min(offset + batchSize, userCount);
    const docs = [];
    for (let i = offset; i < end; i += 1) {
      const skills = pickSkills(i);
      docs.push({
        firstName: i === 0 ? "Bench" : `Dev${i}`,
        lastName: `User${i}`,
        email: `bench${i}@devtinder.local`,
        password: passwordHash,
        age: 20 + (i % 20),
        gender: GENDERS[i % GENDERS.length],
        city: CITIES[i % CITIES.length],
        about: `Benchmark developer #${i} building scalable systems with ${skills.join(", ")}.`,
        skills,
        lookingFor: [LOOKING_FOR[i % LOOKING_FOR.length]],
        photoUrl: `https://randomuser.me/api/portraits/men/${(i % 90) + 1}.jpg`,
        onboardingComplete: true,
      });
    }
    const inserted = await User.insertMany(docs, { ordered: false });
    for (const doc of inserted) {
      userIds.push(doc._id);
    }
    console.log(`Seeded users: ${userIds.length}/${userCount}`);
  }

  const primaryUserId = userIds[0];
  const connectionDocs = [];
  const messageDocs = [];
  const notificationDocs = [];

  // Primary benchmark user gets 40 accepted matches + 60 interested + 100 ignored
  // to stress-test Inbox N+1 and Feed $nin queries realistically.
  const acceptedPeers = userIds.slice(1, 41);
  for (const peerId of acceptedPeers) {
    connectionDocs.push({
      fromUserId: primaryUserId,
      toUserId: peerId,
      status: "accepted",
    });

    // 15 messages per accepted conversation = 600 messages for primary user
    for (let m = 0; m < 15; m += 1) {
      const isFromPrimary = m % 2 === 0;
      messageDocs.push({
        fromUserId: isFromPrimary ? primaryUserId : peerId,
        toUserId: isFromPrimary ? peerId : primaryUserId,
        messageText: `Benchmark message #${m} on scalable Node.js & MongoDB architectures.`,
        readAt: m < 12 ? new Date() : null,
      });
    }
  }

  for (let i = 41; i < 101 && i < userIds.length; i += 1) {
    connectionDocs.push({
      fromUserId: userIds[i],
      toUserId: primaryUserId,
      status: "interested",
    });
    notificationDocs.push({
      userId: primaryUserId,
      type: "request",
      title: `Dev${i} wants to connect`,
      body: "Review their profile and accept to start collaborating",
      fromUserId: userIds[i],
      link: "/app/profile",
      readAt: i % 3 === 0 ? new Date() : null,
    });
  }

  for (let i = 101; i < 220 && i < userIds.length; i += 1) {
    connectionDocs.push({
      fromUserId: primaryUserId,
      toUserId: userIds[i],
      status: "ignore",
    });
  }

  // Background graph edges across remaining users
  const seenPairs = new Set(
    connectionDocs.map((c) => [c.fromUserId.toString(), c.toUserId.toString()].sort().join(":")),
  );
  for (let i = 1; i < userIds.length - 5; i += 1) {
    const peerA = userIds[i];
    const peerB = userIds[(i + 7) % userIds.length];
    const pairKey = [peerA.toString(), peerB.toString()].sort().join(":");
    if (peerA.toString() !== peerB.toString() && !seenPairs.has(pairKey)) {
      seenPairs.add(pairKey);
      connectionDocs.push({
        fromUserId: peerA,
        toUserId: peerB,
        status: i % 5 === 0 ? "accepted" : i % 2 === 0 ? "interested" : "ignore",
      });
    }
  }

  await ConnectionRequest.insertMany(connectionDocs, { ordered: false });
  await Message.insertMany(messageDocs, { ordered: false });
  await Notification.insertMany(notificationDocs, { ordered: false });

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log(
    JSON.stringify(
      {
        seeded: true,
        users: userIds.length,
        connections: connectionDocs.length,
        messages: messageDocs.length,
        notifications: notificationDocs.length,
        primaryBenchmarkAccount: "bench0@devtinder.local / BenchPass123!",
        elapsedSeconds: Number(elapsedSec),
      },
      null,
      2,
    ),
  );

  await mongoose.disconnect();
};

run().catch((err) => {
  console.error("Benchmark seed failed:", err);
  process.exit(1);
});
