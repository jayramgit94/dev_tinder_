<div align="center">

<br />

<sub><code>01</code> &nbsp;/&nbsp; FULL-STACK SYSTEMS MONOGRAPH &nbsp;·&nbsp; BENCHMARKED &nbsp;·&nbsp; OBSERVABLE</sub>

# DevTinder

**A developer matchmaking platform engineered beyond CRUD — benchmarked from a `< 100`-user bottleneck to `500+` concurrent HTTP users and `2,369` live WebSockets.**

<br />

[Live App](https://dev-tinder-theta-pied.vercel.app/) &nbsp;&nbsp;·&nbsp;&nbsp; [Performance Report](./docs/PERFORMANCE_REPORT.md) &nbsp;&nbsp;·&nbsp;&nbsp; [Load Controls](./tinder_backend/load-tests/runSuite.js) &nbsp;&nbsp;·&nbsp;&nbsp; [Quick Start](#running-locally)

<br />

`React 19` &nbsp; `Express 5` &nbsp; `MongoDB` &nbsp; `Socket.IO` &nbsp; `Grafana k6` &nbsp; `Prometheus` &nbsp; `Vitest`

<br />

</div>

---

> Most side projects stop once `/login` returns `200 OK`. This repository documents what happened *after* building the product: auditing race conditions, wiring real Prometheus telemetry, hitting a wall under `100` virtual users, fixing the root causes in code, and measuring every gain honestly.

---

## Interface

A clean, distraction-free workspace in light and dark themes — custom UI primitives, `useId()`-scoped password toggles, live inline validation synced with backend schemas, and a responsive `420px` card layout.

<div align="center">
  <img src="./docs/assets/ui-landing.png" alt="DevTinder Landing Page" width="94%" />
  <br />
  <sub><b>Landing Surface</b> — Static studio hero, developer preview deck, and theme switcher.</sub>
</div>

<br />

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/ui-login.png" alt="DevTinder Sign In" width="100%" />
      <br />
      <sub><b>Sign In</b> — One-click demo credentials & post-signup email prefill.</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/ui-register.png" alt="DevTinder Create Account" width="100%" />
      <br />
      <sub><b>Create Account</b> — Password reveal toggle, mismatch guard & submit lock.</sub>
    </td>
  </tr>
</table>

---

## What Makes It Interesting Under the Hood

Instead of leaving typical tutorial shortcuts in place, four core subsystems were rewritten and tested under concurrency:

| Subsystem | Problem in v1 | Engineering Fix | Source |
| :--- | :--- | :--- | :--- |
| **Compatibility Ranking** | Exact string overlap (`["React"]` vs `["Next.js"]` scored `0`) and unranked `_id` feeds. | Weighted `0–100` `matchScore` combining shared skills, complementary stack pairs, same `city`, `lookingFor` goals, and human `matchReasons` — preserving legacy `compatibility` contracts. | [`compat.js`](./tinder_backend/src/utils/compat.js) |
| **Swipe & Quota Races** | Simultaneous mutual swipes could fail or create duplicate edges; Super Connect counts drifted under burst requests. | Canonical `pairKey` partial unique index + atomic single-document `findOneAndUpdate` quota claims with compensating rollback. | [`requests.js`](./tinder_backend/src/routes/requests.js) |
| **Auth & Feed Latency** | Full Mongoose hydration on every request, `$ne` array scans, and `countDocuments()` per page slowed `100` VUs to `1,684 ms` p95. | `.lean()` reads with a bounded 5s invalidating cache, compound indexes, `limit + 1` pagination, and `Promise.all` lookups. | [`auth.js`](./tinder_backend/src/middlewares/auth.js) |
| **Spike Connection Drops** | Default Node TCP backlog (`511`) and single event loop refused `94.8%` of requests during `2,000`-VU spikes. | `TCP_BACKLOG=4096`, `UV_THREADPOOL_SIZE=16`, `maxPoolSize=250`, and round-robin 4-worker clustering (`clusterServer.js`). | [`clusterServer.js`](./tinder_backend/src/clusterServer.js) |

---

## Performance Numbers (Measured, Not Estimated)

All load benchmarks were executed locally using **Grafana `k6 v2.4.0`** against an isolated **MongoDB `v8.0.4`** instance seeded with `2,000` developer profiles, `250+` connections, and `600` messages (with `express-rate-limit` toggled off solely in the isolated benchmark runner so raw server + database ceilings could be measured without touching production Atlas). Full methodology lives in [`docs/PERFORMANCE_REPORT.md`](./docs/PERFORMANCE_REPORT.md).

<div align="center">
  <img src="./docs/assets/benchmark-charts.png" alt="DevTinder Before vs After Benchmark Charts" width="96%" />
</div>

<br />

| Scenario | Baseline (`1x`) | Optimized (`1x`) | Cluster (`4x Workers`) | Net Impact |
| :--- | :---: | :---: | :---: | :--- |
| **Max Stable HTTP Users** (`< 1%` err) | `< 100` VUs | `~300–450` VUs | **`500` VUs** (`0.06%` err) | **5×+ concurrent capacity** |
| **100-VU Journey Latency (`p95`)** | `1,684.05 ms` | `562.65 ms` | **`337.31 ms`** (`0.00%` err) | **-80.0% tail latency** |
| **Sustained Throughput (`500` VUs soak)** | `202.18` RPS | `299.83` RPS | **`533.48` RPS** | **2.64× throughput** |
| **Auth / `bcrypt` Stress (`200` VUs)** | `342.09` RPS | `510.45` RPS | **`800.99` RPS** (`134 ms` p95) | **+134.1% login capacity** |
| **Instant Spike (`50 → 2,000` VUs)** | `94.79%` failed | `92.73%` failed | **`8.39%` failed** (`91.61%` ok) | **-86.4 pts failure drop** |
| **Live WebSockets (`09-websocket-2500`)** | `1,721` (`33.4k` err) | `1,899` (`40.6k` err) | **`2,369` (`0` fails, `397 ms` p95)** | **100% clean handshakes** |
| **Post-`10K` Overload Recovery (`50` VUs)** | `269.43 ms` p95 | `174.68 ms` p95 | **`64.45 ms` p95** (`0.00%` err) | **Instant zero-error recovery** |

<details>
<summary><b>Engineering Post-Mortem — Exact Root Causes Found During Testing</b></summary>

<br />

1. **Mongoose Hydration Overhead in Auth Middleware:** Every authenticated endpoint hydrated full Mongoose documents (`User.findById()`). Switching to `.lean()` plus an explicitly invalidated 5-second cache cut `GET /feed` p95 latency from `1,850.8 ms` to `417.1 ms` (4-worker).
2. **Pool Saturation at `102` Connections:** Default `maxPoolSize=100` forced high-concurrency queries to queue. Raising `MONGO_POOL_SIZE` to `250` removed pool stalls across `500`-VU soak runs.
3. **Unindexed Scans & Redundant `countDocuments()`:** Replaced `{ blockedUsers: { $ne } }` full scans with compound indexes (`{ onboardingComplete: 1, city: 1 }`, `{ onboardingComplete: 1, skills: 1 }`) and swapped per-page total counts for `limit + 1` cursor lookahead + a 5-second cache.
4. **SYN Drops Under Burst Spikes:** Raising `server.listen` TCP backlog from `511` to `4096` and distributing accepts across 4 Node workers (`clusterServer.js`) dropped `2,000`-VU spike rejections from `94.79%` to `8.39%`.

</details>

---

## Live Telemetry & Prometheus Captures

Both screenshots below were captured live during an actual `80`-VU `k6` burst hitting a freshly seeded local API (`242.3 req/sec`, `0%` errors, `85` TCP connections, `98` MongoDB connections).

<div align="center">
  <img src="./docs/assets/dashboard-live.png" alt="Live Performance Dashboard During 80-VU Burst" width="96%" />
  <br />
  <sub><b>Real-Time Telemetry Dashboard</b> (<code>:4100</code>) — SSE stream showing RPS, latency percentiles, event-loop p95 lag, RAM/Mongo connections, and automated bottleneck alerts.</sub>
</div>

<br />

<div align="center">
  <img src="./docs/assets/prometheus-graph.png" alt="Prometheus PromQL Graph Scraping DevTinder /metrics" width="96%" />
  <br />
  <sub><b>Prometheus v3.16.0</b> (<code>:9090</code>) — PromQL <code>sum by (route) (rate(devtinder_http_requests_total[10s]))</code> scraped live from <code>prom-client</code> <code>/metrics</code>.</sub>
</div>

---

## Automated Quality Checks

| Check | Scope | Result | Command |
| :--- | :--- | :---: | :--- |
| **Backend Integration Suite** | Auth, concurrency, mutual match, Super Connect atomicity, bidirectional block, ReDoS, ranking (`Vitest` + `Supertest` + `mongodb-memory-server`) | **`14 / 14` passed** | `cd tinder_backend && npm test` |
| **Frontend Lint & Build** | Zero warnings/errors across components, hooks & production bundle (`ESLint` + `Vite 8`) | **`0` errors** | `cd devTinder-web && npm run lint && npm run build` |
| **Remote Smoke Validation** | Rate-limit-aware `k6` probe (`429` vs `5xx` separation) | **`k6 inspect` ok** | `node load-tests/runSuite.js --target=https://... --vus=5 --prom` |

---

## Running Locally

```powershell
# 1. Backend (tinder_backend/.env requires MONGO_URI and JWT_SECRET)
cd tinder_backend
npm install
npm test        # 14 integration & security tests
npm run dev     # API on :3000 (or set PORT=3001 if port 3000 is occupied)

# 2. Frontend
cd devTinder-web
npm install
npm run dev     # App on :5173
```

<details>
<summary><b>Granular Load Testing & Monitoring Commands (Resource-Safe Controls)</b></summary>

<br />

You control exact user pool size, VUs, duration, and RPS limits so local CPU/RAM or live Vercel quotas are never wasted:

```powershell
cd tinder_backend

# Controlled custom run on isolated local MongoDB (50 users, 30 VUs, 30 RPS hard cap)
node load-tests/runSuite.js --users=50 --vus=30 --ramp=5 --duration=15 --rps-cap=30 --sleep=0.25

# Full 4-worker cluster benchmark suite + keep telemetry dashboard alive at :4100
node load-tests/runSuite.js --suite=cluster --cluster --workers=4 --keep-dashboard

# Live Prometheus (9090) + Grafana (3100) stack
npm run monitoring:start

# Rate-limit-safe remote Vercel smoke test streaming client metrics to local Prometheus
node load-tests/runSuite.js --target=https://dev-tinder-theta-pied.vercel.app/api --vus=5 --duration=20 --rps-cap=10 --sleep=1.0 --prom
```

</details>

---

## Vercel Deployment vs. Stateful Scale (Honest Notes)

The live deployment uses [`vercel.json`](./vercel.json) + [`api/index.js`](./api/index.js) to serve `devTinder-web/dist` alongside `/api/*` as serverless functions backed by **MongoDB Atlas**.

* **What works cleanly on Vercel:** REST endpoints (`/api/feed`, `/api/login`, `/api/request/*`, `/api/chat/*`), profile matching, atomic indexes, and automated polling notifications for portfolio/demo traffic (`~20–100` concurrent users).
* **What requires a stateful host:** Persistent `Socket.IO` WebSockets (Vercel serverless functions freeze between requests, so the frontend gracefully polls) and direct Prometheus `/metrics` scraping. Scaling sustained traffic to `500–2,000+` concurrent users online simply means running `npm run start:cluster` on a container/VM (**Render / Railway / AWS EC2**) with **Redis** + **MongoDB Atlas `M10+`**.

<br />

<div align="center">
<sub>Built with measured data, not guesswork &nbsp;·&nbsp; <a href="./docs/PERFORMANCE_REPORT.md">Full Benchmark Tables</a> &nbsp;·&nbsp; ISC / MIT</sub>
</div>
