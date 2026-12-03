import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const request = require("supertest");
const mongoose = require("mongoose");
const createApp = require("../src/createApp");
const authMiddleware = require("../src/middlewares/auth");
const ConnectionRequest = require("../src/models/connectionRequest");
const User = require("../src/models/user");
const { canSocketCommunicate } = require("../src/socket");
const { clearDatabase, signupAndLogin } = require("./helpers");

const ALICE = {
  firstName: "Alice",
  lastName: "Dev",
  email: "alice.sec@example.com",
  password: "StrongPass123!",
};

const BOB = {
  firstName: "Bob",
  lastName: "Builder",
  email: "bob.sec@example.com",
  password: "StrongPass123!",
};

const CHARLIE = {
  firstName: "Charlie",
  lastName: "Ops",
  email: "charlie.sec@example.com",
  password: "StrongPass123!",
};

describe("Security, Concurrency & Bug Audit Regressions", () => {
  let app;

  beforeEach(async () => {
    await clearDatabase();
    app = createApp();
  });

  it("removes hardcoded adminAuth bypass and validates login payloads", async () => {
    expect(authMiddleware.adminAuth).toBeUndefined();

    const missingPass = await request(app).post("/login").send({ email: "alice@example.com" });
    expect(missingPass.status).toBe(400);

    const nonStringPass = await request(app)
      .post("/login")
      .send({ email: "alice@example.com", password: { $ne: "" } });
    expect(nonStringPass.status).toBe(400);
  });

  it("supports mutual swipe matching without false 400 and prevents duplicate edges under concurrency", async () => {
    const { agent: aliceAgent, signupRes: aliceSignup } = await signupAndLogin(app, ALICE);
    const { agent: bobAgent, signupRes: bobSignup } = await signupAndLogin(app, BOB);
    const { agent: charlieAgent, signupRes: charlieSignup } = await signupAndLogin(app, CHARLIE);

    const aliceId = aliceSignup.body.user._id;
    const bobId = bobSignup.body.user._id;
    const charlieId = charlieSignup.body.user._id;

    // Mutual match: Bob likes Alice, then Alice likes Bob
    const bobLike = await bobAgent.post(`/request/send/interested/${aliceId}`);
    expect(bobLike.status).toBe(200);
    expect(bobLike.body.matched).toBe(false);

    const aliceLike = await aliceAgent.post(`/request/send/interested/${bobId}`);
    expect(aliceLike.status).toBe(200);
    expect(aliceLike.body.matched).toBe(true);
    expect(aliceLike.body.data.status).toBe("accepted");

    // Concurrent duplicate swipes between Alice and Charlie create at most 1 edge
    const [r1, r2] = await Promise.all([
      aliceAgent.post(`/request/send/interested/${charlieId}`),
      charlieAgent.post(`/request/send/interested/${aliceId}`),
    ]);
    expect([r1.status, r2.status]).toContain(200);
    const edges = await ConnectionRequest.find({
      $or: [
        { fromUserId: aliceId, toUserId: charlieId },
        { fromUserId: charlieId, toUserId: aliceId },
      ],
    });
    expect(edges).toHaveLength(1);
  });

  it("does not burn Super Connect quota on invalid/duplicate targets and enforces atomic daily limit", async () => {
    const { agent: aliceAgent, signupRes: aliceSignup } = await signupAndLogin(app, ALICE);
    const { signupRes: bobSignup } = await signupAndLogin(app, BOB);
    const { signupRes: charlieSignup } = await signupAndLogin(app, CHARLIE);

    const fakeId = new mongoose.Types.ObjectId().toString();
    const bobId = bobSignup.body.user._id;
    const charlieId = charlieSignup.body.user._id;

    // 404 on missing target must NOT consume daily super-connect quota
    const missingTarget = await aliceAgent.post(`/request/super/${fakeId}`);
    expect(missingTarget.status).toBe(404);

    // Valid target immediately after still succeeds
    const validSuper = await aliceAgent.post(`/request/super/${bobId}`);
    expect(validSuper.status).toBe(200);
    expect(validSuper.body.super).toBe(true);

    // Concurrent super-connect attempts by Bob cannot both succeed
    const { agent: bobAgent } = await signupAndLogin(app, { ...BOB, email: "bob2.sec@example.com" });
    const [s1, s2] = await Promise.all([
      bobAgent.post(`/request/super/${charlieId}`),
      bobAgent.post(`/request/super/${aliceSignup.body.user._id}`),
    ]);
    expect([s1.status, s2.status].sort()).toEqual([200, 429]);

    const aliceDoc = await User.findById(aliceSignup.body.user._id);
    expect(aliceDoc.lastSuperConnectAt).toBeInstanceOf(Date);
  });

  it("enforces bidirectional blocking across feed, search, requests, chat, and socket auth", async () => {
    const { agent: aliceAgent, signupRes: aliceSignup } = await signupAndLogin(app, ALICE);
    const { agent: bobAgent, signupRes: bobSignup } = await signupAndLogin(app, BOB);
    const aliceId = aliceSignup.body.user._id;
    const bobId = bobSignup.body.user._id;

    await aliceAgent.patch("/profile/edit").send({ onboardingComplete: true, skills: ["Node.js"] });
    await bobAgent.patch("/profile/edit").send({ onboardingComplete: true, skills: ["Node.js"] });

    // Self-block & self-report rejected
    expect((await aliceAgent.post(`/user/block/${aliceId}`)).status).toBe(400);
    expect((await aliceAgent.post("/user/report").send({ userId: aliceId, reason: "test" })).status).toBe(400);

    // Match first, then Alice blocks Bob
    const reqRes = await aliceAgent.post(`/request/send/interested/${bobId}`);
    await bobAgent.post(`/request/review/accepted/${reqRes.body.data._id}`);
    expect(await canSocketCommunicate(aliceId, bobId)).toBe(true);

    const blockRes = await aliceAgent.post(`/user/block/${bobId}`);
    expect(blockRes.status).toBe(200);
    expect(await canSocketCommunicate(aliceId, bobId)).toBe(false);

    // Bob (the blocked user) cannot see Alice in feed or search, nor request or chat
    const bobFeed = await bobAgent.get("/feed");
    expect(bobFeed.status).toBe(200);
    expect(bobFeed.body.data.map((u) => u._id)).not.toContain(aliceId);

    const bobSearch = await bobAgent.get("/user/search?q=Alice");
    expect(bobSearch.status).toBe(200);
    expect(bobSearch.body.data.map((u) => u._id)).not.toContain(aliceId);

    const bobReq = await bobAgent.post(`/request/send/interested/${aliceId}`);
    expect(bobReq.status).toBe(403);

    const bobChat = await bobAgent.post(`/chat/${aliceId}/messages`).send({ messageText: "hi" });
    expect(bobChat.status).toBe(403);
  });

  it("escapes regex special characters in /user/search and /feed and clamps pagination", async () => {
    const { agent: aliceAgent } = await signupAndLogin(app, ALICE);
    const { agent: bobAgent } = await signupAndLogin(app, BOB);

    await aliceAgent.patch("/profile/edit").send({ onboardingComplete: true, skills: ["React"] });
    await bobAgent.patch("/profile/edit").send({
      onboardingComplete: true,
      city: "San Jose (CA)",
      skills: ["C++", "Node.js"],
    });

    const cppSearch = await aliceAgent.get(`/user/search?q=${encodeURIComponent("C++")}`);
    expect(cppSearch.status).toBe(200);
    expect(cppSearch.body.data).toHaveLength(1);
    expect(cppSearch.body.data[0].firstName).toBe("Bob");

    const redosSearch = await aliceAgent.get(`/user/search?q=${encodeURIComponent("(a+)+$")}`);
    expect(redosSearch.status).toBe(200);
    expect(redosSearch.body.data).toHaveLength(0);

    const clampedFeed = await aliceAgent.get("/feed?page=-5&limit=-2");
    expect(clampedFeed.status).toBe(200);
    expect(clampedFeed.body.page).toBe(1);
    expect(clampedFeed.body.data).toHaveLength(1);
  });

  it("rejects javascript: URLs and allows clearing optional profile fields", async () => {
    const { agent: aliceAgent } = await signupAndLogin(app, ALICE);

    const xssRes = await aliceAgent.patch("/profile/edit").send({
      githubUrl: "javascript:alert(1)",
    });
    expect(xssRes.status).toBe(400);

    const setRes = await aliceAgent.patch("/profile/edit").send({
      githubUrl: "https://github.com/alice",
      city: "Pune",
      gender: "female",
    });
    expect(setRes.status).toBe(200);
    expect(setRes.body.user.githubUrl).toBe("https://github.com/alice");

    const clearRes = await aliceAgent.patch("/profile/edit").send({
      githubUrl: "",
      city: "",
      gender: "",
    });
    expect(clearRes.status).toBe(200);
    expect(clearRes.body.user.githubUrl).toBe("");
    expect(clearRes.body.user.city).toBe("");
    expect(clearRes.body.user.gender).toBeUndefined();
  });

  it("returns clean 400 on invalid ObjectIds and bounds chat message history", async () => {
    const { agent: aliceAgent, signupRes: aliceSignup } = await signupAndLogin(app, ALICE);
    const { agent: bobAgent, signupRes: bobSignup } = await signupAndLogin(app, BOB);
    const aliceId = aliceSignup.body.user._id;
    const bobId = bobSignup.body.user._id;

    expect((await aliceAgent.post("/request/send/interested/not-an-id")).status).toBe(400);
    expect((await aliceAgent.delete("/request/undo/not-an-id")).status).toBe(400);
    expect((await aliceAgent.post("/request/review/accepted/not-an-id")).status).toBe(400);
    expect((await aliceAgent.get("/chat/not-an-id/messages")).status).toBe(400);
    expect((await aliceAgent.patch("/notifications/not-an-id/read")).status).toBe(400);

    const reqRes = await aliceAgent.post(`/request/send/interested/${bobId}`);
    await bobAgent.post(`/request/review/accepted/${reqRes.body.data._id}`);

    await aliceAgent.post(`/chat/${bobId}/messages`).send({ messageText: "msg 1" });
    await aliceAgent.post(`/chat/${bobId}/messages`).send({ messageText: "msg 2" });
    await aliceAgent.post(`/chat/${bobId}/messages`).send({ messageText: "msg 3" });

    const bounded = await bobAgent.get(`/chat/${aliceId}/messages?limit=2`);
    expect(bounded.status).toBe(200);
    expect(bounded.body.data.map((m) => m.messageText)).toEqual(["msg 2", "msg 3"]);

    const inbox = await bobAgent.get("/inbox/conversations");
    expect(inbox.status).toBe(200);
    expect(inbox.body.data).toHaveLength(1);
    expect(inbox.body.data[0].latestMessage.messageText).toBe("msg 3");
    expect(inbox.body.data[0].unreadCount).toBe(0);
  });

  it("ranks feed candidates by multi-factor matchScore while preserving exact skill compatibility", async () => {
    const { agent: aliceAgent } = await signupAndLogin(app, ALICE);
    const { signupRes: bobSignup } = await signupAndLogin(app, BOB);
    const { signupRes: charlieSignup } = await signupAndLogin(app, CHARLIE);

    await aliceAgent.patch("/profile/edit").send({
      skills: ["Node.js", "React"],
      city: "Pune",
      lookingFor: ["Hackathon"],
    });
    await User.updateOne(
      { _id: bobSignup.body.user._id },
      {
        skills: ["Node.js", "Docker"],
        city: "Delhi",
        lookingFor: ["Networking"],
        onboardingComplete: true,
      },
    );
    await User.updateOne(
      { _id: charlieSignup.body.user._id },
      {
        skills: ["Node.js", "React", "TypeScript"],
        city: "Pune",
        lookingFor: ["Hackathon"],
        about: "Full-stack builder ready for hackathons",
        onboardingComplete: true,
      },
    );

    const feedRes = await aliceAgent.get("/feed?page=1&limit=10");
    expect(feedRes.status).toBe(200);
    expect(feedRes.body.data).toHaveLength(2);

    const [first, second] = feedRes.body.data;
    expect(first._id).toBe(charlieSignup.body.user._id);
    expect(first.matchScore).toBeGreaterThan(second.matchScore);
    expect(Array.isArray(first.matchReasons)).toBe(true);
    expect(first.matchReasons.length).toBeGreaterThan(0);
    expect(second._id).toBe(bobSignup.body.user._id);
    expect(second.compatibility).toBe(50);
  });
});
