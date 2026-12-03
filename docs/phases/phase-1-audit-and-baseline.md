# Phase 1 Engineering Report: Codebase Audit, Test Harness & Baseline Benchmarks

## 1. Executive Summary
Phase 1 establishes the **source-of-truth audit**, an **isolated automated integration test suite** (`vitest` + `supertest` + `mongodb-memory-server`), a **deterministic synthetic dataset seeder**, and **baseline performance measurements** before changing any production route or schema behavior.

---

## 2. Complete Codebase Audit (Verified Findings)

### 2.1 Security & Data Integrity Gaps
| Severity | Finding | Exact Location | Why It Matters |
| :--- | :--- | :--- | :--- |
| **Critical** | Hardcoded `adminAuth` bypass (`const token = "xyz"; const isAdminAuth = token === "xyz";`) | `src/middlewares/auth.js:6-18` | Any route ever guarded by `adminAuth` would grant unconditional access. |
| **High** | Unescaped `$regex` user input (`q`, `city`) | `src/routes/user.js:91-103`, `:164` | Regex metacharacters (`(.*)+`) cause ReDoS CPU spikes and unexpected matches; bypasses B-tree indexes. |
| **High** | Non-atomic swipe/match check-then-insert (`findOne` → `create`) | `src/routes/requests.js:23-57` | Concurrent swipes between A and B can insert duplicate edges or miss mutual matches. |
| **High** | Super-Connect limit mutation before validation | `src/routes/requests.js:80-95` | `lastSuperConnectAt` is saved before checking target existence or duplicate connections, wasting daily quota on failed calls and allowing race bypasses. |
| **High** | Unchecked Socket.IO room authorization | `src/socket/index.js:47-67` | `join_chat` and `typing` accept any `targetUserId` without verifying an `accepted` match or block status. |
| **Medium** | Unvalidated profile URLs & `onboardingComplete` mass assignment | `src/utils/validation.js:27-40`, `src/routes/profile.js:22-36` | `githubUrl`/`linkedinUrl`/`portfolioUrl`/`calendlyUrl` allow arbitrary schemes (e.g., `javascript:` URIs). |
| **Medium** | One-way block check | `src/routes/user.js:115-132`, `src/routes/requests.js:19-21` | Blocking checks `req.user.blockedUsers` only; blocked user B can still see/request A if A blocked B. |
| **Medium** | Poisoned DB promise cache on transient failure | `src/config/database.js:20-28` | If initial `mongoose.connect()` fails, `cached.promise` stays rejected forever until process restart. |
| **Medium** | Missing `trust proxy` + in-memory rate limiters | `src/createApp.js:65-91` | Multi-instance deploys count limits independently; behind Nginx/Render all clients collide on proxy IP. |

### 2.2 Database, Query & Scalability Bottlenecks
| Bottleneck | Exact Location | Query / Complexity Issue |
| :--- | :--- | :--- |
| **Inbox N+1 Loop** | `src/routes/messages.js:21-58` | Iterates every accepted connection and runs 3 DB queries per match (`User`, `Message.findOne` + 2 populates, `Message.countDocuments`) = `1 + 3M` queries for `M` matches. |
| **Notifications N+1 Loop** | `src/routes/notifications.js:15`, `src/services/notificationService.js:4-11` | Up to 50 sequential `User.findById` calls instead of `.populate()` or batched `$in`. |
| **Feed `$nin` + `skip()` + `countDocuments`** | `src/routes/user.js:145-188` | Loads all `ConnectionRequest` docs into JS `Set`, passes growing `$nin` array, counts total collection matches, and offsets via `.skip(skip)`. |
| **Unbounded Chat History** | `src/routes/messages.js:90-98` | Fetches every message ever exchanged in a conversation with no `.limit()` or cursor. |
| **Per-Request DB Auth Read** | `src/middlewares/auth.js:34-45` | Hydrates full `User` Mongoose document on every authenticated endpoint. |
| **Missing Indexes** | `src/models/*.js` | Missing `{ toUserId: 1, status: 1 }`, unique canonical `pairKey` on `ConnectionRequest`; missing `conversationKey` & `{ toUserId: 1, readAt: 1 }` on `Message`; missing compound/text indexes on `User` and `Report`. |

### 2.3 Real-Time & Reliability Gaps
- **Unused Socket.IO Server + Polling Storm:** `src/server.js` calls `app.listen(port)` without attaching `socket.io` (`socket.io` is missing from `tinder_backend/package.json`). Meanwhile `devTinder-web/src/context/SocketProvider.jsx` polls every 5s and `Inbox.jsx` polls every 3s.
- **Synchronous Side Effects:** `requests.js` and `messages.js` `await createNotification(...)` inline; notification failure after primary DB write returns `400` despite partial state persistence.
- **Naïve Compatibility:** `src/utils/compat.js` only measures exact string overlap (`overlap / max(|A|, |B|)`), scoring complementary pairs (e.g., React + Node.js) at `0%` and never ranking `/feed`.

---

## 3. Phase 1 Deliverables Created

1. **Test Configuration & Harness:**
   - `vitest.config.mjs`: Node test environment with isolated in-memory MongoDB lifecycle.
   - `tests/setup.js` & `tests/helpers.js`: Sets `JWT_SECRET` prior to module imports (avoiding module-scope env capture bugs), manages `MongoMemoryServer`, and exposes Supertest cookie-jar helpers.
   - `tests/baseline.api.test.js`: Integration tests locking down existing contracts across `/health`, `/signup`, `/login`, `/logout`, `/profile/view`, `/profile/edit`, `/feed`, `/user/search`, `/request/send`, `/request/review`, `/request/undo`, `/request/super`, `/user/block`, `/user/report`, `/chat/:id/messages`, `/inbox/conversations`, `/user/stats`, `/notifications`, 404 JSON envelope, and `authLimiter` `429` behavior.
2. **Deterministic Benchmark Seeder (`scripts/seedBenchmark.js`):**
   - Seeds configurable user counts (`--users=2000` default) plus realistic graph edges (`40` accepted matches, `60` pending requests, `120` ignores, `600` messages, `60` notifications for `bench0@devtinder.local`) to reproduce worst-case Inbox N+1 and Feed `$nin` latency.
   - Refuses `--clean` against non-local MongoDB URIs unless `--confirm-clean` is explicitly passed.
3. **Baseline Benchmark & k6 Load Scripts:**
   - `scripts/baselineBenchmark.js`: Self-contained baseline latency (`p50`/`p95`/`p99`) and **exact MongoDB query-count instrumentation** per endpoint.
   - `load-tests/k6/baseline-http.js` & `load-tests/k6/README.md`: Ramping-VU HTTP load test compatible with both native `k6` and `grafana/k6` Docker container.

---

## 4. Architecture Decisions & Failure Scenarios

- **Decision: `mongodb-memory-server` over mocking Mongoose models.**
  - *Why:* Mocking Mongoose hides real query semantics, schema validators, unique-index errors, and `.populate()` behavior. An ephemeral `mongod` catches real query/index regressions in CI without external DB state.
- **Decision: `fileParallelism: false` in `vitest.config.mjs`.**
  - *Why:* Avoids spinning up multiple `mongod` processes concurrently and keeps rate-limit/DB timing deterministic.
- **Failure Scenario Handled:** `auth.js`, `user.js` model, and `socket/index.js` capture `process.env.JWT_SECRET` at `require()` time. `tests/setup.js` sets `process.env.JWT_SECRET` before any test file imports `createApp()`, preventing `JWT_SECRET is not set` crashes.
- **Safety Guardrail:** `seedBenchmark.js` blocks `--clean` on remote URIs without `--confirm-clean` to prevent accidental Atlas wipes.

---

## 5. Observed Baseline Results

### 5.1 Automated Integration Tests (`npm test`)
Executed `vitest run` against `MongoMemoryServer` (Vitest `v2.1.9`, Node `v22.12.0`):
- **Test Files:** `1 passed (1)` (`tests/baseline.api.test.mjs`)
- **Tests:** `6 passed (6)` in `6.85s`
- **Additional Observation:** Mongoose 9 emitted a deprecation warning on `notifications.js` (`{ new: true }` in `findOneAndUpdate` -> replace with `{ returnDocument: "after" }` in Phase 2).

### 5.2 Baseline Latency & MongoDB Query Count (`node scripts/baselineBenchmark.js`)
Executed against `MongoMemoryServer` seeded with **2,000 users**, **250 connections** (`40` accepted matches, `60` incoming requests, `150` ignored), **600 messages**, and **30 notifications** for `bench0@devtinder.local` (`20` iterations/endpoint after `1` warmup request):

| Endpoint | Queries / Req | p50 (ms) | p95 (ms) | p99 (ms) | Root Cause Confirmed |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `GET /inbox/conversations` | **202.0** | **188.94** | **245.61** | **259.66** | `1` auth + `1` connections + `40 × 5` N+1 queries (`User`, `Message.findOne`, 2 `.populate()` `$in` queries, `Message.countDocuments`) |
| `GET /notifications?limit=20` | **23.0** | **24.92** | **36.02** | **49.20** | `1` auth + `1` Notification query + `20` `populateFromUser` queries + `1` `countDocuments` |
| `GET /feed?page=1&limit=10` | **4.0** | **17.77** | **29.54** | **31.11** | `1` auth + `1` ConnectionRequest scan + `1` `countDocuments` + `1` `.skip()` scan (degrades as N and swipe history grow) |
| `GET /user/search?q=Node&city=Bangalore` | **2.0** | **12.98** | **15.48** | **16.51** | `1` auth + `1` unindexed `$regex` scan (degrades $O(N)$ on large collections) |

> **Why `202` queries on `/inbox/conversations`?** Even worse than 3 queries per match, `Message.findOne(...).populate("fromUserId").populate("toUserId")` triggers 2 separate `$in` User queries on top of `User.findById` and `Message.countDocuments` (`2 + 40 × 5 = 202` DB round-trips per poll!). Combined with `devTinder-web`'s 3s/5s polling, a single user with 40 matches causes **~40–67 DB queries/sec** while idle.

### 5.3 Multi-VU k6 Load Testing Status
- Docker Desktop CLI is installed (`docker.exe`), but the Docker daemon was not running during Phase 1 (`dockerDesktopLinuxEngine` pipe unavailable).
- `load-tests/k6/baseline-http.js` and `scripts/seedBenchmark.js` are ready to run against local MongoDB + `grafana/k6` as soon as Docker Desktop is started (and will be executed directly in Phase 6/7).

---

## 6. Success Criteria Check (Phase 1)
- [x] Complete backend & frontend-integration codebase audited with exact file/line evidence.
- [x] Isolated, repeatable Vitest + Supertest + `mongodb-memory-server` suite passing (`6/6`).
- [x] Deterministic synthetic seeder (`scripts/seedBenchmark.js`) and `k6` baseline script (`load-tests/k6/baseline-http.js`) created.
- [x] Baseline per-endpoint query count and p50/p95/p99 latency quantified (`202` queries/req on `/inbox/conversations`, `23` on `/notifications`).

---

## 7. Deep Interview Practice Q&A (Phase 1 Topics)

### Q1. Why do baseline integration tests and query counting come *before* adding Redis or rewriting queries?
**Answer:** Without a baseline, optimizations are guesswork—you risk breaking existing API contracts (e.g., response shapes expected by `devTinder-web`) and cannot prove improvement. In DevTinder, instrumenting MongoDB query counts reveals *why* `/inbox/conversations` is slow (`1 + 3M` queries for `M` matches) before touching a single line of caching code.
- **Example from this codebase:** `buildConversationSummary` in `src/routes/messages.js` runs 3 separate queries inside a `for...of` loop over `acceptedConnections`. Adding Redis on top of a broken N+1 loop without fixing the query first would mask a bug and cause stale cache invalidation headaches.

### Q2. Why is `mongoose.connect()` promise caching in `src/config/database.js` dangerous on transient startup failures?
**Answer:** Look at `src/config/database.js`:
```js
if (!cached.promise) {
  cached.promise = mongoose.connect(mongoUri).then(...);
}
cached.conn = await cached.promise;
```
If MongoDB is momentarily unreachable on cold start, `cached.promise` becomes a **permanently rejected Promise**. Every subsequent HTTP request hits `await cached.promise`, throws immediately, and never retries `mongoose.connect()` until the Node process crashes/restarts.
- **How to fix (Phase 2):** Attach `.catch((err) => { cached.promise = null; throw err; })` so the next request or readiness probe can re-attempt connection.

### Q3. Why is unescaped `$regex` in `GET /user/search` and `GET /feed` both a security and scalability bug?
**Answer:**
1. **Security (ReDoS):** Passing raw user input like `q=(a+)+$` into MongoDB's PCRE regex engine triggers catastrophic backtracking, spiking MongoDB CPU and starving other queries.
2. **Performance:** Case-insensitive unanchored regexes (`{ $regex: q, $options: "i" }`) cannot use standard B-tree indexes efficiently and degrade into full collection scans ($O(N)$ documents inspected).
- **How to fix:** Escape regex metacharacters (`str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")`) and migrate `/user/search` to a MongoDB **Text Index** (or prefix regex `^escaped` for `city` autocomplete).

### Q4. Why does `offset/skip` pagination (`skip = (page - 1) * limit`) combined with `$nin` break down at 50k+ users?
**Answer:**
1. **`.skip(skip)`:** MongoDB still scans and discards the first `skip` index/document entries. Page 500 (`skip = 5000`) does 500× more wasted work than Page 1, and concurrent inserts/swipes cause **duplicate or skipped profiles** between pages.
2. **`$nin` array growth:** As a user swipes on 10,000 profiles, `hide` grows to 10,000 `ObjectId`s serialized on every `/feed` request—bloating BSON query size, JS memory, and index exclusion cost.
- **How to fix:** Use **cursor/keyset pagination** (`_id < lastSeenId` or `(score, _id)` cursor) and bound exclusion lookups cleanly.

### Q5. Why can't Vercel Serverless Functions (`api/index.js`) scale DevTinder's Socket.IO real-time layer?
**Answer:** Serverless functions are stateless, short-lived, and request/response-scoped—they freeze or terminate between invocations and do not maintain persistent TCP/WebSocket connections or shared in-memory Socket.IO rooms across invocations. That is why `devTinder-web` currently falls back to 3s/5s HTTP polling, generating constant idle load. Moving the API + WebSocket server to long-lived containerized Node processes behind Nginx/ALB with a Redis Pub/Sub adapter unlocks true persistent WebSockets and horizontal scaling.

### Q6. What is a "check-then-act" race condition, and where does it happen in DevTinder?
**Answer:** In `src/routes/requests.js`:
1. Request 1 and Request 2 arrive within 1ms for `Alice -> Bob` (or `Alice <-> Bob` simultaneously).
2. Both execute `ConnectionRequest.findOne(...)` and see `null`.
3. Both execute `ConnectionRequest.create(...)`, creating **duplicate edge documents** (because `{ fromUserId: 1, toUserId: 1 }` is non-unique and doesn't normalize direction).
- **How to fix:** Add a canonical `pairKey = [u1, u2].sort().join(":")` field with a **`unique: true` index**, and use atomic `findOneAndUpdate` / duplicate-key (`11000`) error handling. Similarly, for `lastSuperConnectAt`, use an atomic conditional `User.findOneAndUpdate({ _id, $or: [{ lastSuperConnectAt: null }, { lastSuperConnectAt: { $lte: cutoff } }] }, { $set: { lastSuperConnectAt: now } })` **after** validating the target.
