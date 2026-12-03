# DevTinder k6 Baseline Load Tests

## 1. Prerequisites
Run against a **local** MongoDB + backend (never load-test a shared Atlas free tier or production URL).

Start a local MongoDB container if needed:
```powershell
docker run -d --name devtinder-bench-mongo -p 27017:27017 mongo:7
```

Seed deterministic benchmark data (`2,000`+ users, `40` active matches and `600` messages for `bench0@devtinder.local`):
```powershell
Set-Location deploy_clean\tinder_backend
node scripts/seedBenchmark.js --users=2000 --clean --uri="mongodb://127.0.0.1:27017/devtinder_bench"
```

Start the API server against that benchmark DB:
```powershell
$env:MONGO_URI="mongodb://127.0.0.1:27017/devtinder_bench"
$env:JWT_SECRET="bench-local-secret"
npm start
```

> Note: In Phase 1, the existing `apiLimiter` in `src/createApp.js` caps `/api` traffic at `120 req/min/IP` (`express-rate-limit`), so high-VU runs from a single IP will observe `429` responses until Phase 4 replaces IP-only limits or load tests use multi-account tokens + configured limits.

## 2. Run Baseline HTTP Load Test
Using native `k6`:
```powershell
k6 run load-tests/k6/baseline-http.js
```

Or using Docker (no local k6 install required):
```powershell
docker run --rm -i --add-host=host.docker.internal:host-gateway -e BASE_URL=http://host.docker.internal:3000 grafana/k6 run - < load-tests/k6/baseline-http.js
```
