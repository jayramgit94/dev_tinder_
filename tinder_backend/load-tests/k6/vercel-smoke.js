import http from "k6/http";
import { check, group, sleep } from "k6";
import { Trend, Counter } from "k6/metrics";

/**
 * Resource-safe smoke test for deployed Vercel URLs (or local API behind rate limits).
 * Uses low VUs + pacing + optional RPS cap so serverless functions and DB quota aren't wasted.
 *
 * Example:
 *   k6 run -e BASE_URL=https://your-app.vercel.app/api -e VUS=5 -e DURATION_SEC=20 load-tests/k6/vercel-smoke.js
 */
const RAW_BASE = (__ENV.BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const BASE_URL = RAW_BASE;
const TEST_EMAIL = __ENV.TEST_EMAIL || "";
const TEST_PASSWORD = __ENV.TEST_PASSWORD || "";
const MAX_SAFE_REMOTE_VUS = __ENV.ALLOW_REMOTE_STRESS === "true" ? 200 : 20;
const REQUESTED_VUS = Math.max(1, parseInt(__ENV.VUS || "5", 10));
const VUS = RAW_BASE.includes("127.0.0.1") || RAW_BASE.includes("localhost")
  ? REQUESTED_VUS
  : Math.min(REQUESTED_VUS, MAX_SAFE_REMOTE_VUS);
const DURATION_SEC = Math.max(5, parseInt(__ENV.DURATION_SEC || "20", 10));
const SLEEP_SEC = Math.max(0.5, parseFloat(__ENV.SLEEP_SEC || "1.0"));
const RPS_CAP = Math.max(1, parseInt(__ENV.RPS_CAP || "15", 10));

const healthTrend = new Trend("vercel_health_ms", true);
const feedTrend = new Trend("vercel_feed_ms", true);
const rateLimitCounter = new Counter("rate_limited_429_total");
const serverErrorCounter = new Counter("server_error_5xx_total");

export const options = {
  vus: VUS,
  duration: `${DURATION_SEC}s`,
  rps: RPS_CAP,
  thresholds: {
    server_error_5xx_total: ["count==0"],
  },
};

export function setup() {
  if (!TEST_EMAIL || !TEST_PASSWORD) {
    return { token: "", mode: "public-health-only" };
  }
  const loginRes = http.post(
    `${BASE_URL}/login`,
    JSON.stringify({ email: TEST_EMAIL, password: TEST_PASSWORD }),
    { headers: { "Content-Type": "application/json" }, timeout: "15s" },
  );
  const token = loginRes.cookies?.token?.[0]?.value || "";
  return {
    token,
    loginStatus: loginRes.status,
    mode: token ? "authenticated" : "login-failed",
  };
}

export default function (data) {
  group("Health Probe", () => {
    const res = http.get(`${BASE_URL}/health`, { timeout: "15s" });
    healthTrend.add(res.timings.duration);
    if (res.status === 429) rateLimitCounter.add(1);
    if (res.status >= 500) serverErrorCounter.add(1);
    check(res, {
      "health 200 or 429": (r) => r.status === 200 || r.status === 429,
    });
  });

  if (data.token) {
    group("Authenticated Read Path", () => {
      const params = {
        headers: { Cookie: `token=${data.token}` },
        timeout: "15s",
      };
      const feedRes = http.get(`${BASE_URL}/feed?page=1&limit=10`, params);
      feedTrend.add(feedRes.timings.duration);
      if (feedRes.status === 429) rateLimitCounter.add(1);
      if (feedRes.status >= 500) serverErrorCounter.add(1);
      check(feedRes, {
        "feed ok (200 or 429)": (r) => r.status === 200 || r.status === 429,
      });
    });
  }

  sleep(SLEEP_SEC);
}
