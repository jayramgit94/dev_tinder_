import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const request = require("supertest");
const createApp = require("../src/createApp");
const User = require("../src/models/user");
const ConnectionRequest = require("../src/models/connectionRequest");
const Notification = require("../src/models/notification");
const Report = require("../src/models/report");
const { clearDatabase, signupAndLogin } = require("./helpers");

const ALICE = {
  firstName: "Alice",
  lastName: "Dev",
  email: "alice@example.com",
  password: "StrongPass123!",
};

const BOB = {
  firstName: "Bob",
  lastName: "Builder",
  email: "bob@example.com",
  password: "StrongPass123!",
};

const CHARLIE = {
  firstName: "Charlie",
  lastName: "Ops",
  email: "charlie@example.com",
  password: "StrongPass123!",
};

describe("DevTinder Phase 1 Baseline API Contracts", () => {
  let app;

  beforeEach(async () => {
    await clearDatabase();
    app = createApp();
  });

  it("GET / and GET /health report healthy API and MongoDB connection", async () => {
    const rootRes = await request(app).get("/");
    expect(rootRes.status).toBe(200);
    expect(rootRes.body).toMatchObject({
      success: true,
      health: "/health",
    });

    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      mongo: "connected",
    });

    const metricsRes = await request(app).get("/metrics");
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.text).toContain("devtinder_http_requests_total");
  });

  it("handles signup, duplicate conflict, login, profile view/edit, and logout", async () => {
    const weakRes = await request(app)
      .post("/signup")
      .send({ firstName: "Weak", email: "weak@example.com", password: "123" });
    expect(weakRes.status).toBe(400);

    const { agent, signupRes, loginRes } = await signupAndLogin(app, ALICE);
    expect(signupRes.status).toBe(201);
    expect(signupRes.body.user.password).toBeUndefined();
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers["set-cookie"]).toBeDefined();

    const dupRes = await request(app).post("/signup").send(ALICE);
    expect(dupRes.status).toBe(409);

    const unauthProfile = await request(app).get("/profile/view");
    expect(unauthProfile.status).toBe(401);

    const viewRes = await agent.get("/profile/view");
    expect(viewRes.status).toBe(200);
    expect(viewRes.body.email).toBe(ALICE.email);
    expect(viewRes.body.password).toBeUndefined();

    const editRes = await agent.patch("/profile/edit").send({
      city: "Bangalore",
      gender: "female",
      skills: ["Node.js", "MongoDB", "Redis"],
      onboardingComplete: true,
    });
    expect(editRes.status).toBe(200);
    expect(editRes.body.user.city).toBe("Bangalore");
    expect(editRes.body.user.onboardingComplete).toBe(true);

    const logoutRes = await agent.post("/logout");
    expect(logoutRes.status).toBe(200);
  });

  it("filters /feed and /user/search and computes baseline compatibility", async () => {
    const { agent: aliceAgent, signupRes: aliceSignup } = await signupAndLogin(app, ALICE);
    const { agent: bobAgent } = await signupAndLogin(app, BOB);
    const { agent: charlieAgent } = await signupAndLogin(app, CHARLIE);

    await aliceAgent.patch("/profile/edit").send({
      city: "Bangalore",
      gender: "female",
      skills: ["Node.js", "React"],
      onboardingComplete: true,
    });
    await bobAgent.patch("/profile/edit").send({
      city: "Bangalore",
      gender: "male",
      skills: ["Node.js", "Docker"],
      onboardingComplete: true,
    });
    await charlieAgent.patch("/profile/edit").send({
      city: "Mumbai",
      gender: "male",
      skills: ["Python", "ML"],
      onboardingComplete: true,
    });

    const feedAll = await aliceAgent.get("/feed?page=1&limit=10");
    expect(feedAll.status).toBe(200);
    expect(feedAll.body.data.map((u) => u.firstName)).not.toContain("Alice");
    expect(feedAll.body.total).toBe(2);

    const bobCard = feedAll.body.data.find((u) => u.firstName === "Bob");
    expect(bobCard.compatibility).toBe(50);

    const feedCity = await aliceAgent.get("/feed?city=Bangalore&skills=Node.js");
    expect(feedCity.status).toBe(200);
    expect(feedCity.body.data).toHaveLength(1);
    expect(feedCity.body.data[0].firstName).toBe("Bob");

    const searchRes = await aliceAgent.get("/user/search?q=Python");
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data).toHaveLength(1);
    expect(searchRes.body.data[0].firstName).toBe("Charlie");
    expect(aliceSignup.body.user._id).toBeDefined();
  });

  it("handles swipe -> mutual match, review accept, undo, super-connect limit, block, and report", async () => {
    const { agent: aliceAgent, signupRes: aliceSignup } = await signupAndLogin(app, ALICE);
    const { agent: bobAgent, signupRes: bobSignup } = await signupAndLogin(app, BOB);
    const { agent: charlieAgent, signupRes: charlieSignup } = await signupAndLogin(app, CHARLIE);

    const aliceId = aliceSignup.body.user._id;
    const bobId = bobSignup.body.user._id;
    const charlieId = charlieSignup.body.user._id;

    const sendRes = await aliceAgent.post(`/request/send/interested/${bobId}`);
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.matched).toBe(false);

    const receivedRes = await bobAgent.get("/user/requests/received");
    expect(receivedRes.status).toBe(200);
    expect(receivedRes.body.data).toHaveLength(1);

    const requestId = receivedRes.body.data[0]._id;
    const reviewRes = await bobAgent.post(`/request/review/accepted/${requestId}`);
    expect(reviewRes.status).toBe(200);

    const ignoreRes = await aliceAgent.post(`/request/send/ignore/${charlieId}`);
    expect(ignoreRes.status).toBe(200);
    const undoRes = await aliceAgent.delete(`/request/undo/${charlieId}`);
    expect(undoRes.status).toBe(200);

    const superRes = await aliceAgent.post(`/request/super/${charlieId}`);
    expect(superRes.status).toBe(200);
    expect(superRes.body.super).toBe(true);

    const secondSuperRes = await aliceAgent.post(`/request/super/${bobId}`);
    expect(secondSuperRes.status).toBe(429);

    const reportRes = await charlieAgent.post("/user/report").send({
      userId: aliceId,
      reason: "Spam links in bio",
    });
    expect(reportRes.status).toBe(200);
    expect(await Report.countDocuments({ reportedId: aliceId })).toBe(1);

    const blockRes = await aliceAgent.post(`/user/block/${bobId}`);
    expect(blockRes.status).toBe(200);
    const aliceDoc = await User.findById(aliceId);
    expect(aliceDoc.blockedUsers.map(String)).toContain(bobId);
    expect(
      await ConnectionRequest.countDocuments({
        $or: [
          { fromUserId: aliceId, toUserId: bobId },
          { fromUserId: bobId, toUserId: aliceId },
        ],
      }),
    ).toBe(0);
  });

  it("supports matched chat messaging, inbox summaries, stats, and notifications", async () => {
    const { agent: aliceAgent, signupRes: aliceSignup } = await signupAndLogin(app, ALICE);
    const { agent: bobAgent, signupRes: bobSignup } = await signupAndLogin(app, BOB);
    const aliceId = aliceSignup.body.user._id;
    const bobId = bobSignup.body.user._id;

    const forbiddenChat = await aliceAgent
      .post(`/chat/${bobId}/messages`)
      .send({ messageText: "Hello before match" });
    expect(forbiddenChat.status).toBe(403);

    const sendRes = await aliceAgent.post(`/request/send/interested/${bobId}`);
    await bobAgent.post(`/request/review/accepted/${sendRes.body.data._id}`);

    const msgRes = await aliceAgent
      .post(`/chat/${bobId}/messages`)
      .send({ messageText: "Hey Bob, want to pair on Node?" });
    expect(msgRes.status).toBe(201);
    expect(msgRes.body.data.messageText).toBe("Hey Bob, want to pair on Node?");

    const inboxRes = await bobAgent.get("/inbox/conversations");
    expect(inboxRes.status).toBe(200);
    expect(inboxRes.body.data).toHaveLength(1);
    expect(inboxRes.body.data[0].unreadCount).toBe(1);

    const statsBefore = await bobAgent.get("/user/stats");
    expect(statsBefore.status).toBe(200);
    expect(statsBefore.body.data).toMatchObject({
      matches: 1,
      unreadMessages: 1,
    });

    const chatRes = await bobAgent.get(`/chat/${aliceId}/messages`);
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.data).toHaveLength(1);

    const statsAfter = await bobAgent.get("/user/stats");
    expect(statsAfter.body.data.unreadMessages).toBe(0);

    const notifRes = await bobAgent.get("/notifications");
    expect(notifRes.status).toBe(200);
    expect(notifRes.body.data.length).toBeGreaterThanOrEqual(2);
    expect(notifRes.body.unreadCount).toBeGreaterThanOrEqual(2);

    const firstNotifId = notifRes.body.data[0]._id;
    const markOne = await bobAgent.patch(`/notifications/${firstNotifId}/read`);
    expect(markOne.status).toBe(200);

    const markAll = await bobAgent.post("/notifications/read-all");
    expect(markAll.status).toBe(200);
    expect(await Notification.countDocuments({ userId: bobId, readAt: null })).toBe(0);
  });

  it("enforces auth rate limiting and returns 404 JSON for unknown routes", async () => {
    const unknownRes = await request(app).get("/does-not-exist");
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.body.success).toBe(false);

    for (let i = 0; i < 30; i += 1) {
      await request(app)
        .post("/login")
        .send({ email: "missing@example.com", password: "WrongPassword1!" });
    }
    const throttled = await request(app)
      .post("/login")
      .send({ email: "missing@example.com", password: "WrongPassword1!" });
    expect(throttled.status).toBe(429);
  });
});
