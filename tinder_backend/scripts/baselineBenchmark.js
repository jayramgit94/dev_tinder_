const http = require("http");
const { performance } = require("perf_hooks");
const mongoose = require("mongoose");
const bcrypt = require("bcrypt");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "production";
process.env.JWT_SECRET = process.env.JWT_SECRET || "devtinder-baseline-bench-secret";

const createApp = require("../src/createApp");
const User = require("../src/models/user");
const ConnectionRequest = require("../src/models/connectionRequest");
const Message = require("../src/models/message");
const Notification = require("../src/models/notification");

const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
};

const requestJson = (baseUrl, path, { method = "GET", cookie = "", body } = {}) =>
  new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });

const seedSyntheticData = async (userCount = 2000) => {
  const passwordHash = await bcrypt.hash("BenchPass123!", 4);
  const cities = ["Bangalore", "Mumbai", "Hyderabad", "Pune", "Delhi"];
  const skillsPool = ["JavaScript", "TypeScript", "React", "Node.js", "MongoDB", "Redis", "Docker", "Go", "Python"];

  const userDocs = [];
  for (let i = 0; i < userCount; i += 1) {
    userDocs.push({
      firstName: i === 0 ? "Bench" : `Dev${i}`,
      lastName: `User${i}`,
      email: `bench${i}@devtinder.local`,
      password: passwordHash,
      age: 22 + (i % 15),
      gender: i % 2 === 0 ? "male" : "female",
      city: cities[i % cities.length],
      about: `Developer #${i} working on backend and distributed systems.`,
      skills: [skillsPool[i % skillsPool.length], skillsPool[(i + 2) % skillsPool.length], skillsPool[(i + 5) % skillsPool.length]],
      onboardingComplete: true,
    });
  }

  const users = await User.insertMany(userDocs, { ordered: false });
  const primaryId = users[0]._id;
  const connections = [];
  const messages = [];
  const notifications = [];

  for (let i = 1; i <= 40; i += 1) {
    connections.push({ fromUserId: primaryId, toUserId: users[i]._id, status: "accepted" });
    for (let m = 0; m < 15; m += 1) {
      messages.push({
        fromUserId: m % 2 === 0 ? primaryId : users[i]._id,
        toUserId: m % 2 === 0 ? users[i]._id : primaryId,
        messageText: `Message #${m} in match ${i}`,
        readAt: m < 12 ? new Date() : null,
      });
    }
  }

  for (let i = 41; i <= 100; i += 1) {
    connections.push({ fromUserId: users[i]._id, toUserId: primaryId, status: "interested" });
  }

  for (let i = 101; i <= 250; i += 1) {
    connections.push({ fromUserId: primaryId, toUserId: users[i]._id, status: "ignore" });
  }

  for (let i = 0; i < 30; i += 1) {
    notifications.push({
      userId: primaryId,
      type: "request",
      title: `Dev${i + 41} wants to connect`,
      body: "Review profile",
      fromUserId: users[i + 41]._id,
      readAt: i % 2 === 0 ? new Date() : null,
    });
  }

  await Promise.all([
    ConnectionRequest.insertMany(connections, { ordered: false }),
    Message.insertMany(messages, { ordered: false }),
    Notification.insertMany(notifications, { ordered: false }),
  ]);

  return { users: users.length, connections: connections.length, messages: messages.length, notifications: notifications.length };
};

const run = async () => {
  const mongoServer = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongoServer.getUri();
  global.mongoose = { conn: null, promise: null };

  let queryCount = 0;
  mongoose.set("debug", () => {
    queryCount += 1;
  });

  await mongoose.connect(process.env.MONGO_URI);
  global.mongoose.conn = mongoose;
  global.mongoose.promise = Promise.resolve(mongoose);

  const dataset = await seedSyntheticData(2000);
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const loginRes = await requestJson(baseUrl, "/login", {
    method: "POST",
    body: { email: "bench0@devtinder.local", password: "BenchPass123!" },
  });
  const setCookie = loginRes.headers["set-cookie"]?.[0] || "";
  const cookie = setCookie.split(";")[0];

  const endpoints = [
    { name: "GET /feed?page=1&limit=10", path: "/feed?page=1&limit=10" },
    { name: "GET /inbox/conversations", path: "/inbox/conversations" },
    { name: "GET /notifications?limit=20", path: "/notifications?limit=20" },
    { name: "GET /user/search?q=Node&city=Bangalore", path: "/user/search?q=Node&city=Bangalore" },
  ];

  // Warmup 1 call each
  for (const ep of endpoints) {
    await requestJson(baseUrl, ep.path, { cookie });
  }

  const results = [];
  const iterations = 20; // Stays under apiLimiter=120/min (4*20 + 4 warmup + 1 login = 85 reqs)

  for (const ep of endpoints) {
    const durations = [];
    let totalQueries = 0;
    let okCount = 0;

    for (let i = 0; i < iterations; i += 1) {
      const qBefore = queryCount;
      const t0 = performance.now();
      const res = await requestJson(baseUrl, ep.path, { cookie });
      const dt = performance.now() - t0;
      totalQueries += queryCount - qBefore;
      if (res.status === 200) okCount += 1;
      durations.push(dt);
    }

    durations.sort((a, b) => a - b);
    results.push({
      endpoint: ep.name,
      iterations,
      okCount,
      avgQueriesPerReq: Number((totalQueries / iterations).toFixed(1)),
      p50Ms: percentile(durations, 50),
      p95Ms: percentile(durations, 95),
      p99Ms: percentile(durations, 99),
    });
  }

  console.log(JSON.stringify({ dataset, results }, null, 2));

  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await mongoServer.stop();
};

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
