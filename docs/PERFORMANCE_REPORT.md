# DevTinder Performance & Load-Testing Report

**Test Date:** 2026-12-03  
**Tooling:** Grafana `k6 v2.4.0` (HTTP + `k6/ws`), Node.js `v22.12.0`, MongoDB `v8.0.4` (isolated local instance on port `27018`, 2,000 seeded developer profiles, 250+ connection edges, 600 messages, 30 notifications), Live Telemetry Dashboard (`http://127.0.0.1:4100`).  
**Test Rig Hardware:** 8 logical CPU cores, 12 GB physical RAM (Windows x64).  
**Safety Guardrail:** All load tests ran exclusively against an isolated local MongoDB instance (`127.0.0.1:27018`); production Atlas credentials/data were never targeted. Rate limiters (`API_RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX`, `SWIPE_RATE_LIMIT_MAX`) retain secure defaults in production and were disabled via `DISABLE_RATE_LIMIT=true` only during capacity testing.

---

## 1. Executive Summary (Actual Measured Capacity)

| Metric | Baseline (Before) | Single-Process Optimized | 4-Worker Cluster Optimized | Net Change (Baseline → Cluster) |
| :--- | :--- | :--- | :--- | :--- |
| **Max Stable Concurrent HTTP Users** (`< 1%` err, `< 1.5s` p95) | **< 100 VUs** (`p95=1,684ms` at 100 VUs) | **~300–450 VUs** (`100 VUs p95=563ms`, `500 VUs p95=2,598ms`) | **500 VUs** (`p95=1,192.73ms`, `0.06%` err) | **> 5× stable user capacity** |
| **Peak Sustained HTTP Throughput** | `202.18` RPS (500 VU soak) | `299.83` RPS (500 VU soak) | **`533.48` RPS** (500 VU soak) | **+163.9% (2.64×)** |
| **100 VU Throughput / p95 Latency** | `88.22` RPS / `1,684.05 ms` | `228.89` RPS / `562.65 ms` | **`342.82` RPS / `337.31 ms`** | **+288.6% RPS / -80.0% p95** |
| **Auth (`/login` bcrypt + `/profile/view`, 200 VUs)** | `342.09` RPS / `693.08 ms` p95 | `510.45` RPS / `296.75 ms` p95 | **`800.99` RPS / `134.44 ms` p95** | **+134.1% RPS / -80.6% p95** |
| **2,000 VU Spike Error Rate** | `94.79%` (TCP refused) | `92.73%` (single-loop/backlog) | **`8.39%`** (`91.61%` succeeded) | **-86.4 percentage points** |
| **5,000 VU Stress Error Rate** | `98.09%` (TCP refused) | `95.66%` (TCP refused) | **`17.24%`** (`82.76%` succeeded) | **-80.9 percentage points** |
| **Peak Live WebSocket Connections** (`09-websocket-2500`) | `1,721` live (`33,397` failed checks) | `1,899` live (`40,621` failed checks) | **`2,369` live (`0` failed checks, `397ms` WS p95)** | **+37.7% conns, 0% check failures** |
| **Post-Overload Recovery (`05b-recovery-50` after 10K VUs)** | `203.48` RPS / `269.43 ms` p95 (`0%` err) | `286.99` RPS / `174.68 ms` p95 (`0%` err) | **`467.34` RPS / `64.45 ms` p95 (`0%` err)** | **Full 0% error recovery** |

> **Important Note on Production Rate Limiting:** With default production `express-rate-limit` settings (`apiLimiter=120/min/IP`, `authLimiter=30/15min/IP`, `swipeLimiter=40/min/IP`), a single IP saturates at `2 req/sec` (`429 Too Many Requests`). Capacity numbers above measure backend + MongoDB capacity with `DISABLE_RATE_LIMIT=true` in the isolated benchmark environment.

---

## 2. Detailed Measured Results Across All Scenarios

### 2.1 Gradual Ramp, Stress, Breakpoint & Recovery (`journey-ramp.js`)

| Phase | Peak VUs | Suite | RPS | p50 (ms) | p95 (ms) | p99 (ms) | Error % | Peak CPU % | Peak RSS (MB) | Loop p95 (ms) | Conns (HTTP / Mongo) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `01-ramp-100` | 100 | Baseline | 88.22 | 700.78 | 1,684.05 | 2,024.04 | 0.06% | 20.23% | 205 | 850.40 | 104 / 83 |
| `01-ramp-100` | 100 | Optimized (1x) | 228.89 | 252.34 | 562.65 | 836.42 | 0.02% | 21.44% | 205 | 133.63 | 104 / 102 |
| `01-ramp-100` | 100 | **Cluster (4x)** | **342.82** | **151.54** | **337.31** | **494.36** | **0.00%** | 55.37% | 536 | 308.02 | 102 / 154 |
| `02-ramp-500` | 500 | Baseline | 169.60 | 1,977.55 | 5,254.25 | 5,802.45 | 0.24% | 17.61% | 274 | 186.65 | 504 / 102 |
| `02-ramp-500` | 500 | Optimized (1x) | 291.20 | 1,046.87 | 2,598.33 | 2,978.24 | 0.18% | 30.96% | 269 | 145.36 | 504 / 210 |
| `02-ramp-500` | 500 | **Cluster (4x)** | **485.71** | **584.19** | **1,192.73** | **7,905.89** | **0.06%** | 55.70% | 770 | 417.33 | 502 / 457 |
| `03-ramp-1000` | 1,000 | Baseline | 187.01 | 3,927.50 | 5,887.43 | 6,090.81 | 0.03% | 14.50% | 352 | 232.39 | 488 / 102 |
| `03-ramp-1000` | 1,000 | Optimized (1x) | 259.94 | 2,181.70 | 5,978.09 | 8,039.01 | 3.90% | 12.27% | 327 | 55.61 | 667 / 252 |
| `03-ramp-1000` | 1,000 | **Cluster (4x)** | **516.84** | 599.21* | 7,419.83 | 15,001.10 | 3.46% | 48.47% | 845 | 368.05 | 643 / 551 |
| `04-stress-5000` | 5,000 | Baseline | 2,580.41* | 0* | 0* | 15,402.38 | **98.09%** | 12.11% | 352 | 171.44 | 266 / 102 |
| `04-stress-5000` | 5,000 | Optimized (1x) | 3,271.22* | 0* | 0* | 10,741.21 | **95.66%** | 13.00% | 334 | 155.71 | 604 / 252 |
| `04-stress-5000` | 5,000 | **Cluster (4x)** | **501.23** | — | 15,479.90 | 15,755.20 | **17.24%** | 46.22% | 848 | 463.21 | 504 / 571 |
| `05-breakpoint-10000` | 10,000 | Baseline | 3,094.65* | 0* | 0* | 1,880.04 | **99.29%** | 15.54% | 417 | 97.52 | 105 / 102 |
| `05-breakpoint-10000` | 10,000 | Optimized (1x) | 3,469.63* | 0* | 0* | 4,906.13 | **97.86%** | 14.66% | 337 | 179.18 | 424 / 252 |
| `05-breakpoint-10000` | 10,000 | Cluster (4x) | 1,495.76* | 0* | 392.55 | 17,548.42 | **89.00%** | 51.79% | 852 | 600.31 | 415 / 603 |
| `05b-recovery-50` | 50 | Baseline | 203.48 | 144.58 | 269.43 | 382.67 | 0.00% | 14.58% | 426 | 206.31 | 54 / 102 |
| `05b-recovery-50` | 50 | Optimized (1x) | 286.99 | 81.03 | 174.68 | 197.76 | 0.00% | 22.81% | 341 | 53.94 | 54 / 252 |
| `05b-recovery-50` | 50 | **Cluster (4x)** | **467.34** | — | **64.45** | **85.75** | **0.00%** | 45.05% | 838 | 45.61 | 51 / 324 |

*\*Note: Under `WSAECONNREFUSED` overload (`04-stress-5000`, `05-breakpoint-10000`), failed TCP dials return in `0ms`, inflating raw k6 attempt RPS while effective successful throughput drops.*

### 2.2 Spike, Soak, Auth Stress & WebSocket Load

| Phase | Suite | RPS | p50 (ms) | p95 (ms) | p99 (ms) | Error % | Peak CPU % | RSS Start → End (MB) | Conns (HTTP / WS / Mongo) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `06-spike-2000` (50→2K→50) | Baseline | 1,606.30* | 0* | 10.49* | 7,930.17 | **94.79%** | 17.52% | 419 → 419 | 94 / 0 / 102 |
| `06-spike-2000` (50→2K→50) | Optimized (1x) | 2,398.28* | 0* | 94.69* | 5,456.35 | **92.73%** | 19.51% | 336 → 341 | 532 / 0 / 252 |
| `06-spike-2000` (50→2K→50) | **Cluster (4x)** | **432.78** | — | 15,602.71 | 16,005.43 | **8.39%** | 50.57% | 838 → 854 | 581 / 0 / 424 |
| `07-soak-500` (45s @ 500 VUs) | Baseline | 202.18 | 2,096.66 | 3,056.92 | 3,472.15 | 0.19% | 15.63% | 420 → 419 | 501 / 0 / 102 |
| `07-soak-500` (45s @ 500 VUs) | Optimized (1x) | 299.83 | 1,171.34 | 2,565.75 | 3,024.88 | 0.11% | 17.18% | 341 → 335 | 503 / 0 / 252 |
| `07-soak-500` (45s @ 500 VUs) | **Cluster (4x)** | **533.48** | — | **1,251.15** | **3,175.96** | **0.05%** | 48.17% | 854 → 865 | 501 / 0 / 595 |
| `08-auth-bcrypt-200` | Baseline | 342.09 | 225.98 | 693.08 | 925.91 | 0.00% | 28.64% | 420 → 414 | 203 / 0 / 102 |
| `08-auth-bcrypt-200` | Optimized (1x) | 510.45 | 111.92 | 296.75 | 343.76 | 0.00% | 25.72% | 335 → 336 | 203 / 0 / 252 |
| `08-auth-bcrypt-200` | **Cluster (4x)** | **800.99** | **27.02** | **134.44** | **169.90** | **0.00%** | 63.39% | 861 → 858 | 200 / 0 / 595 |
| `09-websocket-2500` | Baseline | — | 175 (ws) | 3,046.2 (ws) | 3,714.24 (ws) | 33,397 failed checks | 37.58% | 415 → 423 | 1,669 / **1,721** / 102 |
| `09-websocket-2500` | Optimized (1x) | — | 127 (ws) | 5,101.75 (ws) | 5,810.65 (ws) | 40,621 failed checks | 16.23% | 336 → 346 | 1,908 / **1,899** / 252 |
| `09-websocket-2500` | **Cluster (4x)** | — | **15 (ws)** | **397.0 (ws)** | **612.6 (ws)** | **0 failed checks** | 39.03% | 859 → 858 | 2,398 / **2,369** / 559 |

### 2.3 Per-Endpoint Latency Comparison (`100 VUs` — `01-ramp-100`)

| Endpoint | Baseline Avg / p95 (ms) | Single Optimized Avg / p95 (ms) | Cluster 4x Avg / p95 (ms) | Speedup (p95) |
| :--- | :--- | :--- | :--- | :--- |
| `GET /feed` | 1,005.14 / 1,850.82 | 415.83 / 754.44 | **200.29 / 417.11** | **4.4× faster** |
| `GET /inbox/conversations` | 942.11 / 1,731.30 | 300.89 / 591.34 | **190.76 / 354.28** | **4.9× faster** |
| `GET /user/search` | 729.56 / 1,361.50 | 201.05 / 332.20 | **128.36 / 256.49** | **5.3× faster** |
| `GET /notifications` | 687.07 / 1,364.14 | 204.81 / 392.71 | **130.84 / 265.59** | **5.1× faster** |
| `GET /chat/:id/messages` | 1,192.95 / 1,975.38 | 345.30 / 834.35 | **200.26 / 390.37** | **5.1× faster** |

---

## 3. Bottlenecks Identified, Root Causes & Fixes Applied

1. **Per-Request Mongoose Document Hydration in `userAuth`** (`src/middlewares/auth.js`):
   - *Root cause:* Every authenticated request hydrated a full Mongoose `User` document via `User.findById(decoded.userId)` without `.lean()` or caching.
   - *Fix:* Switched `userAuth` to `.lean()` + bounded 5s in-process LRU cache (disabled in `NODE_ENV=test`, explicitly invalidated on `profile/edit`, `user/block`, `request/super`).
2. **Mongoose Pool Saturation (`maxPoolSize = 100`)** (`src/config/database.js`):
   - *Root cause:* Under 500–1,000 VUs, MongoDB connections hit `102` and queued waiting for sockets.
   - *Fix:* Raised `maxPoolSize` to `250` (`MONGO_POOL_SIZE`), `minPoolSize: 10`, `maxIdleTimeMS: 30000`.
3. **Expensive `GET /feed` Scans & Sequential DB Calls** (`src/routes/user.js`, `src/routes/messages.js`, `src/models/user.js`):
   - *Root cause:* `GET /feed` ran `countDocuments(filter)` + `{ blockedUsers: { $ne } }` scan + non-lean queries on every request; `GET /chat/:id/messages` executed `User.findById` and `ConnectionRequest` checks sequentially; `calcCompatibility` rebuilt `new Set` per candidate card.
   - *Fix:* Added `{ blockedUsers: 1 }`, `{ onboardingComplete: 1, city: 1 }`, `{ onboardingComplete: 1, skills: 1 }` indexes; replaced `blockedUsers: $ne` with an indexed lookup; implemented `limit + 1` exact `hasMore` + 5s `feedTotal` cache; parallelized `GET /chat/:id/messages` checks with `Promise.all` + `.lean()`; precomputed `buildSkillSet` once per request.
4. **Single Event-Loop & TCP Backlog Saturation (`511`) + `UV_THREADPOOL_SIZE=4`** (`src/server.js`, `src/clusterServer.js`):
   - *Root cause:* Default `server.listen(port)` backlog (`511`) dropped SYN connections with `WSAECONNREFUSED` during 2,000+ VU spikes (`94.8%` errors), and a single Node event loop maxed out at `~187–291 RPS` while leaving CPU cores idle. `UV_THREADPOOL_SIZE=4` capped concurrent `bcrypt` logins.
   - *Fix:* Raised TCP listen backlog to `4096` (`TCP_BACKLOG`), added Node `clusterServer.js` multi-worker runner (`SCHED_RR`) with aggregated telemetry, and tuned `UV_THREADPOOL_SIZE=16`.

---

## 4. Breaking Point & Recovery Behavior

- **Single-Process Breaking Point:** Throughput saturates at **~187 RPS (Baseline)** / **~299 RPS (Optimized)** around **500 VUs**; at **2,000+ VUs** (spike/stress), TCP listen backlog and single-loop accept capacity break down (`92%–99%` `WSAECONNREFUSED`).
- **4-Worker Cluster Breaking Point:** Sustains **~485–533 RPS** cleanly up to **500 VUs** (`0.05%–0.06%` errors) and handles **2,000 VU spikes** (`8.39%` errors) and **5,000 VUs** (`17.24%` errors, 15s request timeouts). At **10,000 VUs** (`05-breakpoint-10000`), single-host Windows ephemeral TCP port limits + local `mongod` contention on the same 8-core machine trigger `89.00%` errors.
- **WebSocket Breaking Point:** Single-process maxed out at `1,721–1,899` concurrent sockets with high handshake failure rates above `~1,800`; the 4-worker cluster cleanly sustained **`2,369` simultaneous WebSocket connections** (`0` check failures, `p95=397ms`).
- **Recovery:** In all three suites, the `05b-recovery-50` probe executed 3 seconds after `10,000` VU overload returned **`0.00%` errors** (`p95=64.45ms` clustered), with zero process crashes or memory leaks (`07-soak-500` RSS remained stable at `854 → 865 MB`).

---

## 5. Reproducible Commands & Live Visual Dashboard

```powershell
# 1. Start the live visual dashboard (http://127.0.0.1:4100)
cd deploy_clean/tinder_backend
npm run perf:dashboard

# 2. Run the full automated suite (isolated local mongod + seed + dashboard + k6)
node load-tests/runSuite.js --suite=cluster --cluster
# Keep dashboard open after completion:
node load-tests/runSuite.js --suite=cluster --cluster --keep-dashboard
```

