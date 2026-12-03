import http from "k6/http";
import { check, group, sleep } from "k6";
import { Trend, Counter } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3000";
const PASSWORD = __ENV.BENCH_PASSWORD || "BenchPass123!";
const ACCOUNT_POOL_SIZE = Math.max(1, parseInt(__ENV.ACCOUNT_POOL_SIZE || "20", 10));
const SLEEP_SEC = Math.max(0, parseFloat(__ENV.SLEEP_SEC || "0.25"));
const RPS_CAP = Math.max(0, parseInt(__ENV.RPS_CAP || "0", 10));

const feedDuration = new Trend("feed_duration_ms", true);
const inboxDuration = new Trend("inbox_duration_ms", true);
const chatDuration = new Trend("chat_duration_ms", true);
const searchDuration = new Trend("search_duration_ms", true);
const notifDuration = new Trend("notifications_duration_ms", true);
const swipeDuration = new Trend("swipe_duration_ms", true);
const failedStatusCounter = new Counter("non_2xx_responses");

const stages = __ENV.STAGES_JSON
  ? JSON.parse(__ENV.STAGES_JSON)
  : [
      { duration: "10s", target: 100 },
      { duration: "15s", target: 100 },
      { duration: "5s", target: 0 },
    ];

export const options = {
  scenarios: {
    user_journey: {
      executor: "ramping-vus",
      startVUs: 1,
      stages,
      gracefulRampDown: "5s",
    },
  },
  ...(RPS_CAP > 0 ? { rps: RPS_CAP } : {}),
  thresholds: {
    http_req_failed: ["rate<0.15"],
  },
  discardResponseBodies: false,
};

export function setup() {
  const accounts = [];
  for (let i = 0; i < ACCOUNT_POOL_SIZE; i += 1) {
    const email = `bench${i}@devtinder.local`;
    const loginRes = http.post(
      `${BASE_URL}/login`,
      JSON.stringify({ email, password: PASSWORD }),
      { headers: { "Content-Type": "application/json" } },
    );

    if (loginRes.status === 200) {
      const token = loginRes.cookies?.token?.[0]?.value || "";
      const body = loginRes.json();
      const userId = body?.user?._id || "";
      if (token && userId) {
        accounts.push({ email, token, userId });
      }
    }
  }

  if (!accounts.length) {
    throw new Error(`Setup failed: could not log in any benchmark accounts at ${BASE_URL}`);
  }

  // Fetch bench0's matched user IDs for realistic chat reads/writes
  const primary = accounts[0];
  const inboxRes = http.get(`${BASE_URL}/inbox/conversations`, {
    headers: { Cookie: `token=${primary.token}` },
  });
  let matchUserIds = [];
  if (inboxRes.status === 200) {
    const convos = inboxRes.json()?.data || [];
    matchUserIds = convos.map((c) => c.matchUser?._id).filter(Boolean).slice(0, 10);
  }

  // Also grab a few feed candidate IDs for swipe+undo tests
  const feedRes = http.get(`${BASE_URL}/feed?page=1&limit=10`, {
    headers: { Cookie: `token=${primary.token}` },
  });
  let candidateIds = [];
  if (feedRes.status === 200) {
    candidateIds = (feedRes.json()?.data || []).map((u) => u._id).filter(Boolean);
  }

  return { accounts, matchUserIds, candidateIds };
}

export default function (data) {
  const vuIdx = (__VU - 1) % data.accounts.length;
  const acct = data.accounts[vuIdx];
  const params = {
    headers: {
      Cookie: `token=${acct.token}`,
      "Content-Type": "application/json",
    },
    timeout: "15s",
  };

  group("Feed & Search", () => {
    const feedRes = http.get(`${BASE_URL}/feed?page=1&limit=10`, params);
    feedDuration.add(feedRes.timings.duration);
    if (feedRes.status !== 200) failedStatusCounter.add(1);
    check(feedRes, { "feed 200": (r) => r.status === 200 });

    const searchRes = http.get(`${BASE_URL}/user/search?q=Node&city=Bangalore`, params);
    searchDuration.add(searchRes.timings.duration);
    if (searchRes.status !== 200) failedStatusCounter.add(1);
    check(searchRes, { "search 200": (r) => r.status === 200 });
  });

  group("Inbox & Notifications", () => {
    const inboxRes = http.get(`${BASE_URL}/inbox/conversations`, params);
    inboxDuration.add(inboxRes.timings.duration);
    if (inboxRes.status !== 200) failedStatusCounter.add(1);
    check(inboxRes, { "inbox 200": (r) => r.status === 200 });

    const notifRes = http.get(`${BASE_URL}/notifications?limit=20`, params);
    notifDuration.add(notifRes.timings.duration);
    if (notifRes.status !== 200) failedStatusCounter.add(1);
    check(notifRes, { "notif 200": (r) => r.status === 200 });
  });

  // Primary account exercises chat & swipe/undo journeys realistically on 25% of iterations
  if (vuIdx === 0 && data.matchUserIds.length > 0 && __ITER % 4 === 0) {
    group("Matched Chat & Stats", () => {
      const peerId = data.matchUserIds[__ITER % data.matchUserIds.length];
      const chatRes = http.get(`${BASE_URL}/chat/${peerId}/messages?limit=50`, params);
      chatDuration.add(chatRes.timings.duration);
      if (chatRes.status !== 200) failedStatusCounter.add(1);
      check(chatRes, { "chat 200": (r) => r.status === 200 });

      const statsRes = http.get(`${BASE_URL}/user/stats`, params);
      check(statsRes, { "stats 200": (r) => r.status === 200 });
    });
  }

  if (vuIdx === 0 && data.candidateIds.length > 0 && __ITER % 10 === 0) {
    group("Swipe & Undo", () => {
      const targetId = data.candidateIds[__ITER % data.candidateIds.length];
      const swipeRes = http.post(`${BASE_URL}/request/send/ignore/${targetId}`, null, params);
      swipeDuration.add(swipeRes.timings.duration);
      check(swipeRes, { "swipe ok": (r) => r.status === 200 || r.status === 400 });
      if (swipeRes.status === 200) {
        http.del(`${BASE_URL}/request/undo/${targetId}`, null, params);
      }
    });
  }

  sleep(SLEEP_SEC);
}
