import http from "k6/http";
import { check, sleep } from "k6";
import { Trend } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3000";
const PASSWORD = __ENV.BENCH_PASSWORD || "BenchPass123!";
const ACCOUNT_POOL_SIZE = parseInt(__ENV.ACCOUNT_POOL_SIZE || "50", 10);

const loginDuration = new Trend("login_duration_ms", true);
const profileDuration = new Trend("profile_view_duration_ms", true);

const stages = __ENV.STAGES_JSON
  ? JSON.parse(__ENV.STAGES_JSON)
  : [
      { duration: "10s", target: 50 },
      { duration: "15s", target: 150 },
      { duration: "5s", target: 0 },
    ];

export const options = {
  scenarios: {
    auth_stress: {
      executor: "ramping-vus",
      startVUs: 1,
      stages,
      gracefulRampDown: "5s",
    },
  },
};

export default function () {
  const idx = (__VU + __ITER) % ACCOUNT_POOL_SIZE;
  const email = `bench${idx}@devtinder.local`;

  const loginRes = http.post(
    `${BASE_URL}/login`,
    JSON.stringify({ email, password: PASSWORD }),
    { headers: { "Content-Type": "application/json" }, timeout: "15s" },
  );
  loginDuration.add(loginRes.timings.duration);
  check(loginRes, { "login 200": (r) => r.status === 200 });

  const token = loginRes.cookies?.token?.[0]?.value;
  if (token) {
    const viewRes = http.get(`${BASE_URL}/profile/view`, {
      headers: { Cookie: `token=${token}` },
      timeout: "15s",
    });
    profileDuration.add(viewRes.timings.duration);
    check(viewRes, { "profile/view 200": (r) => r.status === 200 });
  }

  sleep(0.2);
}
