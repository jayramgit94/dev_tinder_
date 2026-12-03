const os = require("os");
const mongoose = require("mongoose");
const { monitorEventLoopDelay } = require("perf_hooks");

const loopMonitor = monitorEventLoopDelay({ resolution: 20 });
loopMonitor.enable();

const WINDOW_MS = 10000;
const MAX_SAMPLES = 5000;
const MAX_ERRORS = 50;

const state = {
  startedAt: Date.now(),
  totalRequests: 0,
  totalErrors: 0,
  inFlightHttp: 0,
  statusBuckets: { s2xx: 0, s3xx: 0, s4xx: 0, s429: 0, s5xx: 0 },
  samples: [],
  recentErrors: [],
  serverRef: null,
  ioRef: null,
  lastCpuUsage: process.cpuUsage(),
  lastCpuTime: process.hrtime.bigint(),
  wsEventsCount: 0,
};

const attachServerTelemetry = ({ server, io }) => {
  state.serverRef = server || null;
  state.ioRef = io || null;
};

const recordWsEvent = () => {
  state.wsEventsCount += 1;
};

const normalizeRoute = (req) => {
  const path = req.route?.path || req.path || "/";
  return `${req.method} ${path}`;
};

const metricsMiddleware = (req, res, next) => {
  if (req.path === "/internal/metrics" || req.path === "/health") {
    return next();
  }

  const startNs = process.hrtime.bigint();
  state.inFlightHttp += 1;

  res.on("finish", () => {
    state.inFlightHttp = Math.max(0, state.inFlightHttp - 1);
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    const status = res.statusCode;
    const now = Date.now();

    state.totalRequests += 1;
    if (status >= 200 && status < 300) state.statusBuckets.s2xx += 1;
    else if (status >= 300 && status < 400) state.statusBuckets.s3xx += 1;
    else if (status === 429) state.statusBuckets.s429 += 1;
    else if (status >= 400 && status < 500) state.statusBuckets.s4xx += 1;
    else if (status >= 500) state.statusBuckets.s5xx += 1;

    if (status >= 500 || status === 429) {
      state.totalErrors += 1;
      state.recentErrors.unshift({
        ts: now,
        route: normalizeRoute(req),
        status,
        durationMs: Number(durationMs.toFixed(2)),
      });
      if (state.recentErrors.length > MAX_ERRORS) state.recentErrors.length = MAX_ERRORS;
    }

    state.samples.push({
      ts: now,
      route: normalizeRoute(req),
      status,
      durationMs,
    });
    if (state.samples.length > MAX_SAMPLES) {
      state.samples.splice(0, state.samples.length - MAX_SAMPLES);
    }
  });

  return next();
};

const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
};

const getActiveSocketsCount = () =>
  new Promise((resolve) => {
    if (!state.serverRef || typeof state.serverRef.getConnections !== "function") {
      return resolve(0);
    }
    state.serverRef.getConnections((err, count) => {
      resolve(err ? 0 : count);
    });
  });

const getMongoMetrics = async () => {
  try {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
      return { connected: false };
    }
    const admin = mongoose.connection.db.admin();
    const status = await admin.serverStatus();
    return {
      connected: true,
      connectionsCurrent: status.connections?.current || 0,
      connectionsAvailable: status.connections?.available || 0,
      activeClientsTotal: status.globalLock?.activeClients?.total || 0,
      opcounters: status.opcounters || {},
      memResidentMb: status.mem?.resident || 0,
    };
  } catch {
    return {
      connected: mongoose.connection.readyState === 1,
      connectionsCurrent: null,
      connectionsAvailable: null,
    };
  }
};

const getTelemetrySnapshot = async () => {
  const now = Date.now();
  const cutoff = now - WINDOW_MS;
  while (state.samples.length && state.samples[0].ts < cutoff) {
    state.samples.shift();
  }

  const durations = state.samples.map((s) => s.durationMs).sort((a, b) => a - b);
  const windowSec = Math.max(1, WINDOW_MS / 1000);
  const windowCount = state.samples.length;
  const windowErrors = state.samples.filter((s) => s.status >= 500 || s.status === 429).length;
  const window4xx = state.samples.filter((s) => s.status >= 400 && s.status < 500).length;

  const byRouteMap = new Map();
  for (const s of state.samples) {
    let entry = byRouteMap.get(s.route);
    if (!entry) {
      entry = { route: s.route, count: 0, errors: 0, durations: [] };
      byRouteMap.set(s.route, entry);
    }
    entry.count += 1;
    if (s.status >= 500 || s.status === 429) entry.errors += 1;
    entry.durations.push(s.durationMs);
  }

  const endpoints = Array.from(byRouteMap.values())
    .map((e) => {
      e.durations.sort((a, b) => a - b);
      return {
        route: e.route,
        rps: Number((e.count / windowSec).toFixed(2)),
        count: e.count,
        errorRate: e.count ? Number(((e.errors / e.count) * 100).toFixed(2)) : 0,
        p50Ms: percentile(e.durations, 50),
        p95Ms: percentile(e.durations, 95),
        p99Ms: percentile(e.durations, 99),
      };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  // CPU delta since last snapshot
  const nowHr = process.hrtime.bigint();
  const elapsedUs = Number(nowHr - state.lastCpuTime) / 1000;
  const cpuDiff = process.cpuUsage(state.lastCpuUsage);
  state.lastCpuUsage = process.cpuUsage();
  state.lastCpuTime = nowHr;

  const cpuCores = os.cpus().length || 1;
  const processCpuPercent =
    elapsedUs > 0
      ? Number((((cpuDiff.user + cpuDiff.system) / elapsedUs / cpuCores) * 100).toFixed(2))
      : 0;

  const mem = process.memoryUsage();
  const totalMemMb = Math.round(os.totalmem() / 1024 / 1024);
  const freeMemMb = Math.round(os.freemem() / 1024 / 1024);
  const [httpConnections, mongo] = await Promise.all([
    getActiveSocketsCount(),
    getMongoMetrics(),
  ]);

  const wsConnections = state.ioRef?.engine?.clientsCount || 0;
  const eventLoopP50Ms = Number((loopMonitor.percentile(50) / 1e6).toFixed(2));
  const eventLoopP95Ms = Number((loopMonitor.percentile(95) / 1e6).toFixed(2));
  const eventLoopMaxMs = Number((loopMonitor.max / 1e6).toFixed(2));
  loopMonitor.reset();

  const rps = Number((windowCount / windowSec).toFixed(2));
  const errorRate = windowCount ? Number(((windowErrors / windowCount) * 100).toFixed(2)) : 0;
  const p50Ms = percentile(durations, 50);
  const p95Ms = percentile(durations, 95);
  const p99Ms = percentile(durations, 99);

  const alerts = [];
  if (eventLoopP95Ms > 100) alerts.push({ level: "critical", msg: `Event loop lag high: p95=${eventLoopP95Ms}ms` });
  else if (eventLoopP95Ms > 30) alerts.push({ level: "warning", msg: `Event loop lag elevated: p95=${eventLoopP95Ms}ms` });
  if (errorRate > 5) alerts.push({ level: "critical", msg: `Error rate critical: ${errorRate}%` });
  else if (errorRate > 1) alerts.push({ level: "warning", msg: `Error rate elevated: ${errorRate}%` });
  if (p95Ms > 1000) alerts.push({ level: "critical", msg: `p95 latency > 1s (${p95Ms}ms)` });
  else if (p95Ms > 400) alerts.push({ level: "warning", msg: `p95 latency elevated (${p95Ms}ms)` });
  if (processCpuPercent > 85) alerts.push({ level: "warning", msg: `High Node CPU: ${processCpuPercent}%` });

  return {
    ts: now,
    uptimeSec: Math.round((now - state.startedAt) / 1000),
    traffic: {
      totalRequests: state.totalRequests,
      totalErrors: state.totalErrors,
      rps,
      inFlightHttp: state.inFlightHttp,
      httpConnections,
      wsConnections,
      wsEventsCount: state.wsEventsCount,
      errorRate,
      window4xx,
      statusBuckets: { ...state.statusBuckets },
    },
    latency: {
      p50Ms,
      p95Ms,
      p99Ms,
      maxMs: durations.length ? Number(durations[durations.length - 1].toFixed(2)) : 0,
    },
    system: {
      cpuCores,
      processCpuPercent,
      rssMb: Math.round(mem.rss / 1024 / 1024),
      heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
      heapTotalMb: Math.round(mem.heapTotal / 1024 / 1024),
      systemTotalMemMb: totalMemMb,
      systemUsedMemMb: totalMemMb - freeMemMb,
      eventLoopP50Ms,
      eventLoopP95Ms,
      eventLoopMaxMs,
    },
    mongo,
    endpoints,
    recentErrors: state.recentErrors.slice(0, 15),
    alerts,
  };
};

module.exports = {
  metricsMiddleware,
  attachServerTelemetry,
  getTelemetrySnapshot,
  recordWsEvent,
};
