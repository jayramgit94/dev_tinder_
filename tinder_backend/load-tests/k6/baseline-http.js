import http from "k6/http";
import { check, group, sleep } from "k6";
import { Trend } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const EMAIL = __ENV.BENCH_EMAIL || "bench0@devtinder.local";
const PASSWORD = __ENV.BENCH_PASSWORD || "BenchPass123!";

const feedDuration = new Trend("feed_duration_ms", true);
const inboxDuration = new Trend("inbox_duration_ms", true);
const searchDuration = new Trend("search_duration_ms", true);
const notificationsDuration = new Trend("notifications_duration_ms", true);

export const options = {
  scenarios: {
    baseline_api: {
      executor: "ramping-vus",
      startVUs: 1,
      stages: [
        { duration: "15s", target: 10 },
        { duration: "30s", target: 25 },
        { duration: "15s", target: 0 },
      ],
      gracefulRampDown: "5s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.05"],
    http_req_duration: ["p(95)<1500"],
  },
};

export function setup() {
  const loginRes = http.post(
    `${BASE_URL}/login`,
    JSON.stringify({ email: EMAIL, password: PASSWORD }),
    { headers: { "Content-Type": "application/json" } },
  );

  check(loginRes, {
    "setup login succeeded": (r) => r.status === 200,
  });

  const tokenCookie = loginRes.cookies?.token?.[0]?.value || "";
  if (!tokenCookie) {
    throw new Error(`Login failed during setup: status=${loginRes.status} body=${loginRes.body}`);
  }

  return { tokenCookie };
}

export default function (data) {
  const params = {
    headers: {
      Cookie: `token=${data.tokenCookie}`,
      "Content-Type": "application/json",
    },
  };

  group("GET /feed", () => {
    const res = http.get(`${BASE_URL}/feed?page=1&limit=10`, params);
    feedDuration.add(res.timings.duration);
    check(res, { "feed 200": (r) => r.status === 200 });
  });

  group("GET /inbox/conversations", () => {
    const res = http.get(`${BASE_URL}/inbox/conversations`, params);
    inboxDuration.add(res.timings.duration);
    check(res, { "inbox 200": (r) => r.status === 200 });
  });

  group("GET /notifications", () => {
    const res = http.get(`${BASE_URL}/notifications?limit=20`, params);
    notificationsDuration.add(res.timings.duration);
    check(res, { "notifications 200": (r) => r.status === 200 });
  });

  group("GET /user/search", () => {
    const res = http.get(`${BASE_URL}/user/search?q=Node&city=Bangalore`, params);
    searchDuration.add(res.timings.duration);
    check(res, { "search 200": (r) => r.status === 200 });
  });

  sleep(0.5);
}
