const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT_DIR = path.join(__dirname, "..");
const RESULTS_DIR = path.join(__dirname, "results");
const K6_EXE = fs.existsSync("C:\\Program Files\\k6\\k6.exe")
  ? "C:\\Program Files\\k6\\k6.exe"
  : "k6";
const MONGOD_EXE = fs.existsSync("C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe")
  ? "C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe"
  : "mongod";

const parseArg = (name, fallback) => {
  const prefix = `--${name}=`;
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
};
const hasFlag = (name) => process.argv.includes(`--${name}`);

const targetArg = parseArg("target", "local");
const isRemoteTarget = targetArg !== "local" && /^https?:\/\//i.test(targetArg);
const explicitApiPort = parseArg("port", "");
const explicitMongoPort = parseArg("mongo-port", "");
let API_PORT = Math.max(1024, parseInt(explicitApiPort || "3000", 10) || 3000);
let MONGO_PORT = Math.max(1024, parseInt(explicitMongoPort || "27018", 10) || 27018);
const DASHBOARD_PORT = parseInt(parseArg("dashboard-port", "4100"), 10) || 4100;
const CLUSTER_METRICS_PORT = 3099;
let MONGO_URI = `mongodb://127.0.0.1:${MONGO_PORT}/devtinder_bench`;
let BASE_URL = isRemoteTarget
  ? targetArg.replace(/\/+$/, "")
  : `http://127.0.0.1:${API_PORT}`;

const suiteTag = parseArg("suite", "baseline");
const keepDashboard = hasFlag("keep-dashboard");
const useCluster = hasFlag("cluster");
const skipSeed = hasFlag("skip-seed");
const enablePromRw = hasFlag("prom");
const allowRemoteStress = hasFlag("allow-remote-stress");
const promRwUrl = parseArg("prom-url", "http://127.0.0.1:9090/api/v1/write");
const onlyPhase = parseArg("only", "");

const seedUsers = Math.max(10, parseInt(parseArg("users", "2000"), 10) || 2000);
const customVUs = parseInt(parseArg("vus", "0"), 10) || 0;
const customDurationSec = Math.max(5, parseInt(parseArg("duration", "15"), 10) || 15);
const customRampSec = Math.max(2, parseInt(parseArg("ramp", "5"), 10) || 5);
const customSleepSec = Math.max(0, parseFloat(parseArg("sleep", "0.3")));
const customRpsCap = Math.max(0, parseInt(parseArg("rps-cap", "0"), 10) || 0);
const customWorkers = Math.max(1, parseInt(parseArg("workers", process.env.CLUSTER_WORKERS || "4"), 10) || 4);
const customAccountPool = Math.max(
  1,
  parseInt(parseArg("account-pool", String(Math.min(seedUsers, Math.max(10, customVUs || 20), 60))), 10) || 20,
);

if (!fs.existsSync(RESULTS_DIR)) {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isPortAvailable = (port, host = "127.0.0.1") =>
  new Promise((resolve) => {
    const tester = net.createServer();
    tester.once("error", () => resolve(false));
    tester.once("listening", () => tester.close(() => resolve(true)));
    tester.listen(port, host);
  });

const findFreePort = async (startPort, maxTries = 20) => {
  for (let p = startPort; p < startPort + maxTries; p += 1) {
    // Check both IPv4 and wildcard IPv6 availability to avoid Grafana/other dual-stack conflicts
    if (await isPortAvailable(p, "127.0.0.1") && await isPortAvailable(p, "0.0.0.0")) {
      return p;
    }
  }
  return startPort;
};

const waitForHttp = async (url, timeoutMs = 20000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      const ct = res.headers.get("content-type") || "";
      if (res.ok && ct.includes("application/json")) {
        const body = await res.json();
        if (body && body.success === true) return true;
      }
    } catch {
      /* retry */
    }
    await sleep(300);
  }
  throw new Error(`Timed out waiting for DevTinder JSON health at ${url}`);
};

const runCmd = (exe, args, { env = process.env, cwd = ROOT_DIR, label = exe } = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout, stderr, label });
    });
  });

const setDashboardPhase = async (name, targetVUs) => {
  try {
    await fetch(`http://127.0.0.1:${DASHBOARD_PORT}/api/phase`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, startedAt: Date.now(), targetVUs }),
    });
  } catch {
    /* ignore */
  }
};

const sampleTelemetry = async () => {
  const metricsUrl = useCluster
    ? `http://127.0.0.1:${CLUSTER_METRICS_PORT}/internal/metrics`
    : `${BASE_URL}/internal/metrics`;
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 800);
    const res = await fetch(metricsUrl, { signal: controller.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
};

const extractTrend = (metrics, key) => {
  const raw = metrics?.[key];
  const m = raw?.values || raw;
  if (!m) return null;
  return {
    avg: Number((m.avg || 0).toFixed(2)),
    p50: Number((m.med || 0).toFixed(2)),
    p90: Number((m["p(90)"] || 0).toFixed(2)),
    p95: Number((m["p(95)"] || 0).toFixed(2)),
    p99: Number((m["p(99)"] || 0).toFixed(2)),
    max: Number((m.max || 0).toFixed(2)),
  };
};

const runPhase = async (phase) => {
  console.log(
    `\n=== Running phase: ${suiteTag}/${phase.name} (target=${BASE_URL}, peak=${phase.peakVUs} VUs, users=${seedUsers}, rpsCap=${phase.rpsCap || "unlimited"}) ===`,
  );
  await setDashboardPhase(`${suiteTag}:${phase.name}`, phase.peakVUs);

  const summaryPath = path.join(RESULTS_DIR, `${suiteTag}-${phase.name}.k6.json`);
  const env = {
    ...process.env,
    BASE_URL,
    BENCH_PASSWORD: process.env.BENCH_PASSWORD || "BenchPass123!",
    ACCOUNT_POOL_SIZE: String(phase.accountPool || customAccountPool),
    SLEEP_SEC: String(phase.sleepSec ?? customSleepSec),
    RPS_CAP: String(phase.rpsCap ?? customRpsCap),
    HOLD_MS: String(phase.holdMs ?? 8000),
    VUS: String(phase.peakVUs),
    DURATION_SEC: String(phase.durationSec || customDurationSec),
    STAGES_JSON: JSON.stringify(phase.stages),
    ...(enablePromRw ? { K6_PROMETHEUS_RW_SERVER_URL: promRwUrl } : {}),
  };

  const telemetrySamples = [];
  let running = true;
  const sampler = (async () => {
    while (running) {
      const snap = isRemoteTarget ? null : await sampleTelemetry();
      if (snap) telemetrySamples.push(snap);
      await sleep(500);
    }
  })();

  const startedAt = Date.now();
  const k6Args = [
    "run",
    ...(enablePromRw ? ["-o", "experimental-prometheus-rw"] : []),
    "--summary-export",
    summaryPath,
    "--summary-trend-stats",
    "avg,min,med,p(90),p(95),p(99),max",
    phase.script,
  ];
  const res = await runCmd(K6_EXE, k6Args, { env, label: phase.name });
  running = false;
  await sampler;
  const durationSec = Number(((Date.now() - startedAt) / 1000).toFixed(2));
  if (res.code !== 0) {
    console.log(`[k6 exit=${res.code}] stderr: ${res.stderr.slice(0, 600)}`);
  }

  let k6Summary = {};
  if (fs.existsSync(summaryPath)) {
    try {
      k6Summary = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
      fs.unlinkSync(summaryPath);
    } catch {
      /* ignore */
    }
  }

  const m = k6Summary.metrics || {};
  const reqsMetric = m.http_reqs?.values || m.http_reqs || {};
  const failMetric = m.http_req_failed?.values || m.http_req_failed || {};
  const checksMetric = m.checks?.values || m.checks || {};
  const wsConnMetric = m.ws_connected_total?.values || m.ws_connected_total || {};
  const wsErrMetric = m.ws_errors_total?.values || m.ws_errors_total || {};

  const httpReqs = reqsMetric.count || 0;
  const rps = reqsMetric.rate || 0;
  const failRate = failMetric.rate ?? failMetric.value ?? 0;
  const errRatePct = Number((failRate * 100).toFixed(2));
  const dur = extractTrend(m, "http_req_duration") || {};
  const wsDur = extractTrend(m, "ws_connect_duration_ms");

  const peakCpuPercent = telemetrySamples.length
    ? Math.max(...telemetrySamples.map((s) => s.system?.processCpuPercent || 0))
    : 0;
  const peakRssMb = telemetrySamples.length
    ? Math.max(...telemetrySamples.map((s) => s.system?.rssMb || 0))
    : 0;
  const peakHeapMb = telemetrySamples.length
    ? Math.max(...telemetrySamples.map((s) => s.system?.heapUsedMb || 0))
    : 0;
  const peakLoopP95Ms = telemetrySamples.length
    ? Math.max(...telemetrySamples.map((s) => s.system?.eventLoopP95Ms || 0))
    : 0;
  const peakHttpConns = telemetrySamples.length
    ? Math.max(...telemetrySamples.map((s) => s.traffic?.httpConnections || 0))
    : 0;
  const peakWsConns = telemetrySamples.length
    ? Math.max(...telemetrySamples.map((s) => s.traffic?.wsConnections || 0))
    : 0;
  const peakMongoConns = telemetrySamples.length
    ? Math.max(...telemetrySamples.map((s) => s.mongo?.connectionsCurrent || 0))
    : 0;
  const startRssMb = telemetrySamples[0]?.system?.rssMb || 0;
  const endRssMb = telemetrySamples[telemetrySamples.length - 1]?.system?.rssMb || 0;

  const result = {
    suite: suiteTag,
    name: `${suiteTag}:${phase.name}`,
    phase: phase.name,
    type: phase.type,
    peakVUs: phase.peakVUs,
    durationSec,
    exitCode: res.code,
    totalRequests: httpReqs,
    rps: Number(rps.toFixed(2)),
    errorRate: errRatePct,
    p50Ms: dur.p50 ?? 0,
    p95Ms: dur.p95 ?? 0,
    p99Ms: dur.p99 ?? 0,
    maxMs: dur.max ?? 0,
    endpoints: {
      feed: extractTrend(m, "feed_duration_ms"),
      inbox: extractTrend(m, "inbox_duration_ms"),
      search: extractTrend(m, "search_duration_ms"),
      notifications: extractTrend(m, "notifications_duration_ms"),
      chat: extractTrend(m, "chat_duration_ms"),
      login: extractTrend(m, "login_duration_ms"),
      profileView: extractTrend(m, "profile_view_duration_ms"),
      wsConnect: wsDur,
    },
    wsConnectedTotal: wsConnMetric.count || 0,
    wsErrorsTotal: wsErrMetric.count || 0,
    checksPassed: checksMetric.passes || 0,
    checksFailed: checksMetric.fails || 0,
    peakCpuPercent: Number(peakCpuPercent.toFixed(2)),
    peakRssMb,
    startRssMb,
    endRssMb,
    peakHeapMb,
    peakLoopP95Ms: Number(peakLoopP95Ms.toFixed(2)),
    peakHttpConns,
    peakWsConns,
    peakMongoConns,
    serverTimedOut: telemetrySamples.length === 0,
  };

  const outPath = path.join(RESULTS_DIR, `${suiteTag}-${phase.name}.json`);
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
  console.log(
    `Result [${result.name}]: rps=${result.rps} p95=${result.p95Ms}ms p99=${result.p99Ms}ms err=${result.errorRate}% cpu=${result.peakCpuPercent}% rss=${result.peakRssMb}MB loopP95=${result.peakLoopP95Ms}ms conns(H=${result.peakHttpConns},W=${result.peakWsConns},M=${result.peakMongoConns})`,
  );

  return result;
};

const PHASES = [
  {
    name: "01-ramp-100",
    type: "ramp",
    peakVUs: 100,
    script: "load-tests/k6/journey-ramp.js",
    stages: [
      { duration: "5s", target: 100 },
      { duration: "10s", target: 100 },
      { duration: "3s", target: 0 },
    ],
  },
  {
    name: "02-ramp-500",
    type: "ramp",
    peakVUs: 500,
    script: "load-tests/k6/journey-ramp.js",
    stages: [
      { duration: "8s", target: 500 },
      { duration: "12s", target: 500 },
      { duration: "4s", target: 0 },
    ],
  },
  {
    name: "03-ramp-1000",
    type: "ramp",
    peakVUs: 1000,
    script: "load-tests/k6/journey-ramp.js",
    stages: [
      { duration: "10s", target: 1000 },
      { duration: "12s", target: 1000 },
      { duration: "4s", target: 0 },
    ],
  },
  {
    name: "04-stress-5000",
    type: "stress",
    peakVUs: 5000,
    sleepSec: 0.5,
    script: "load-tests/k6/journey-ramp.js",
    stages: [
      { duration: "8s", target: 1500 },
      { duration: "8s", target: 3000 },
      { duration: "10s", target: 5000 },
      { duration: "5s", target: 0 },
    ],
  },
  {
    name: "05-breakpoint-10000",
    type: "breakpoint",
    peakVUs: 10000,
    sleepSec: 0.8,
    script: "load-tests/k6/journey-ramp.js",
    stages: [
      { duration: "8s", target: 5000 },
      { duration: "10s", target: 10000 },
      { duration: "5s", target: 0 },
    ],
  },
  {
    name: "05b-recovery-50",
    type: "recovery",
    peakVUs: 50,
    script: "load-tests/k6/journey-ramp.js",
    stages: [
      { duration: "2s", target: 50 },
      { duration: "8s", target: 50 },
      { duration: "2s", target: 0 },
    ],
  },
  {
    name: "06-spike-2000",
    type: "spike",
    peakVUs: 2000,
    sleepSec: 0.3,
    script: "load-tests/k6/journey-ramp.js",
    stages: [
      { duration: "4s", target: 50 },
      { duration: "2s", target: 2000 },
      { duration: "10s", target: 2000 },
      { duration: "2s", target: 50 },
      { duration: "6s", target: 50 },
      { duration: "2s", target: 0 },
    ],
  },
  {
    name: "07-soak-500",
    type: "soak",
    peakVUs: 500,
    sleepSec: 0.25,
    script: "load-tests/k6/journey-ramp.js",
    stages: [
      { duration: "5s", target: 500 },
      { duration: "35s", target: 500 },
      { duration: "5s", target: 0 },
    ],
  },
  {
    name: "08-auth-bcrypt-200",
    type: "auth",
    peakVUs: 200,
    accountPool: 50,
    script: "load-tests/k6/auth-stress.js",
    stages: [
      { duration: "5s", target: 100 },
      { duration: "10s", target: 200 },
      { duration: "3s", target: 0 },
    ],
  },
  {
    name: "09-websocket-2500",
    type: "websocket",
    peakVUs: 2500,
    holdMs: 8000,
    script: "load-tests/k6/websocket-load.js",
    stages: [
      { duration: "6s", target: 500 },
      { duration: "6s", target: 1500 },
      { duration: "8s", target: 2500 },
      { duration: "4s", target: 0 },
    ],
  },
];

const buildSelectedPhases = () => {
  if (isRemoteTarget) {
    const safeVus = allowRemoteStress ? (customVUs || 20) : Math.min(customVUs || 5, 20);
    if (customVUs > 20 && !allowRemoteStress) {
      console.warn(
        `[safety guard] Capping remote target VUs from ${customVUs} to ${safeVus}. Pass --allow-remote-stress to override.`,
      );
    }
    return [
      {
        name: `remote-smoke-${safeVus}vus`,
        type: "remote-smoke",
        peakVUs: safeVus,
        durationSec: customDurationSec,
        sleepSec: Math.max(customSleepSec, 0.8),
        rpsCap: customRpsCap || 15,
        script: "load-tests/k6/vercel-smoke.js",
        stages: [
          { duration: `${customRampSec}s`, target: safeVus },
          { duration: `${customDurationSec}s`, target: safeVus },
          { duration: "3s", target: 0 },
        ],
      },
    ];
  }

  if (customVUs > 0) {
    return [
      {
        name: `custom-${customVUs}vus`,
        type: "custom",
        peakVUs: customVUs,
        accountPool: customAccountPool,
        sleepSec: customSleepSec,
        rpsCap: customRpsCap,
        durationSec: customDurationSec,
        script: "load-tests/k6/journey-ramp.js",
        stages: [
          { duration: `${customRampSec}s`, target: customVUs },
          { duration: `${customDurationSec}s`, target: customVUs },
          { duration: "3s", target: 0 },
        ],
      },
    ];
  }

  return onlyPhase ? PHASES.filter((p) => p.name.includes(onlyPhase)) : PHASES;
};

const main = async () => {
  if (isRemoteTarget) {
    console.log(`Remote target mode -> ${BASE_URL} (skipping local mongod & API startup)`);
    const selectedPhases = buildSelectedPhases();
    const allResults = [];
    for (const phase of selectedPhases) {
      allResults.push(await runPhase(phase));
    }
    const summaryFile = path.join(RESULTS_DIR, `${suiteTag}-suite-summary.json`);
    fs.writeFileSync(
      summaryFile,
      JSON.stringify({ suite: suiteTag, target: BASE_URL, timestamp: new Date().toISOString(), results: allResults }, null, 2),
    );
    console.log(`\nSaved suite summary to ${summaryFile}`);
    return;
  }

  if (!explicitApiPort) {
    const freeApiPort = await findFreePort(API_PORT);
    if (freeApiPort !== API_PORT) {
      console.warn(`[port guard] Port ${API_PORT} is already in use (e.g., Grafana). Using free API port ${freeApiPort} instead.`);
      API_PORT = freeApiPort;
      BASE_URL = `http://127.0.0.1:${API_PORT}`;
    }
  }
  if (!explicitMongoPort && !skipSeed) {
    const freeMongoPort = await findFreePort(MONGO_PORT);
    if (freeMongoPort !== MONGO_PORT) {
      console.warn(`[port guard] Mongo port ${MONGO_PORT} is already in use. Using free Mongo port ${freeMongoPort} instead.`);
      MONGO_PORT = freeMongoPort;
      MONGO_URI = `mongodb://127.0.0.1:${MONGO_PORT}/devtinder_bench`;
    }
  }

  const dbPath = path.join(os.tmpdir(), `devtinder-bench-mongo-${MONGO_PORT}`);
  if (!skipSeed) {
    try {
      fs.rmSync(dbPath, { recursive: true, force: true });
    } catch (err) {
      throw new Error(
        `Cannot clear ${dbPath} (${err.code || err.message}). An older mongod may still be running on port ${MONGO_PORT}; pass --mongo-port=27019 or --skip-seed.`,
      );
    }
  }
  fs.mkdirSync(dbPath, { recursive: true });

  console.log(`Starting isolated local mongod on port ${MONGO_PORT} at ${dbPath}...`);
  const mongodProc = spawn(
    MONGOD_EXE,
    ["--port", String(MONGO_PORT), "--dbpath", dbPath, "--bind_ip", "127.0.0.1", "--quiet"],
    { stdio: "ignore" },
  );

  let dashboardProc = null;
  let apiProc = null;

  const cleanup = () => {
    if (apiProc && !apiProc.killed) apiProc.kill();
    if (!keepDashboard && dashboardProc && !dashboardProc.killed) dashboardProc.kill();
    if (mongodProc && !mongodProc.killed) mongodProc.kill();
  };
  process.on("SIGINT", () => { cleanup(); process.exit(1); });

  try {
    await sleep(2500);

    if (!skipSeed) {
      console.log(`Seeding ${seedUsers} benchmark users and connections into isolated local MongoDB...`);
      const seedRes = await runCmd(
        "node",
        ["scripts/seedBenchmark.js", `--users=${seedUsers}`, "--clean", `--uri=${MONGO_URI}`],
        { label: "seedBenchmark" },
      );
      if (seedRes.code !== 0) {
        throw new Error(`Seed failed: ${seedRes.stderr}\n${seedRes.stdout}`);
      }
      console.log("Seed complete.");
    } else {
      console.log("Skipping seed (--skip-seed enabled).");
    }

    const metricsUrl = useCluster
      ? `http://127.0.0.1:${CLUSTER_METRICS_PORT}/internal/metrics`
      : `${BASE_URL}/internal/metrics`;

    console.log(`Starting live telemetry dashboard on http://127.0.0.1:${DASHBOARD_PORT}...`);
    dashboardProc = spawn("node", ["load-tests/dashboard/server.js"], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        DASHBOARD_PORT: String(DASHBOARD_PORT),
        TARGET_METRICS_URL: metricsUrl,
      },
      stdio: "inherit",
    });

    const serverEntry = useCluster ? "src/clusterServer.js" : "src/server.js";
    console.log(`Starting DevTinder API (${serverEntry}, workers=${customWorkers}) on ${BASE_URL}...`);
    apiProc = spawn("node", [serverEntry], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(API_PORT),
        CLUSTER_METRICS_PORT: String(CLUSTER_METRICS_PORT),
        CLUSTER_WORKERS: String(customWorkers),
        MONGO_URI,
        JWT_SECRET: "bench-local-secret-do-not-use-in-prod",
        NODE_ENV: "production",
        ENABLE_PERF_METRICS: "true",
        DISABLE_RATE_LIMIT: "true",
        UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || "16",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    apiProc.stdout.on("data", (d) => process.stdout.write(`[api] ${d}`));
    apiProc.stderr.on("data", (d) => process.stderr.write(`[api-err] ${d}`));

    await waitForHttp(`${BASE_URL}/health`, 25000);
    console.log("API health OK. Beginning load test suite...");

    const selectedPhases = buildSelectedPhases();

    const allResults = [];
    for (const phase of selectedPhases) {
      const r = await runPhase(phase);
      allResults.push(r);
      await setDashboardPhase("cooldown", 0);
      await sleep(3000);
    }

    const summaryFile = path.join(RESULTS_DIR, `${suiteTag}-suite-summary.json`);
    fs.writeFileSync(
      summaryFile,
      JSON.stringify(
        {
          suite: suiteTag,
          target: BASE_URL,
          seedUsers,
          workers: useCluster ? customWorkers : 1,
          timestamp: new Date().toISOString(),
          results: allResults,
        },
        null,
        2,
      ),
    );
    console.log(`\nSaved suite summary to ${summaryFile}`);
  } finally {
    if (!keepDashboard) {
      cleanup();
    } else {
      console.log(`\nKeeping dashboard & server alive at http://127.0.0.1:${DASHBOARD_PORT} (--keep-dashboard)`);
      if (mongodProc && !mongodProc.killed && !apiProc?.killed) {
        // leave running for inspection; user/caller manages stop
      }
    }
  }
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
