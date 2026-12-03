const http = require("http");
const fs = require("fs");
const path = require("path");

const DASHBOARD_PORT = parseInt(process.env.DASHBOARD_PORT || "4100", 10);
const TARGET_METRICS_URL = process.env.TARGET_METRICS_URL || "http://127.0.0.1:3000/internal/metrics";
const RESULTS_DIR = path.join(__dirname, "..", "results");

if (!fs.existsSync(RESULTS_DIR)) {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
}

const clients = new Set();
const history = [];
const MAX_HISTORY = 240; // ~2 minutes at 500ms
let currentPhase = { name: "idle", startedAt: null, targetVUs: 0 };
let latestSnapshot = null;

const fetchTargetMetrics = async () => {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 800);
    const res = await fetch(TARGET_METRICS_URL, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) {
      throw new Error(
        res.status === 404
          ? "Metrics disabled on target API (set ENABLE_PERF_METRICS=true or run in non-production mode)"
          : `HTTP ${res.status}`,
      );
    }
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      throw new Error(
        `Wrong service at ${TARGET_METRICS_URL} (received ${contentType || "non-JSON"}; Grafana or another app may be bound to this port)`,
      );
    }
    const data = await res.json();
    return { online: true, phase: currentPhase, ...data };
  } catch (err) {
    return {
      online: false,
      phase: currentPhase,
      ts: Date.now(),
      error: err.message,
      traffic: { rps: 0, inFlightHttp: 0, httpConnections: 0, wsConnections: 0, errorRate: 0, totalRequests: 0, totalErrors: 0, statusBuckets: {} },
      latency: { p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 },
      system: { processCpuPercent: 0, rssMb: 0, heapUsedMb: 0, eventLoopP95Ms: 0, cpuCores: 0 },
      mongo: { connected: false },
      endpoints: [],
      recentErrors: [],
      alerts: [{ level: "critical", msg: `Target API unreachable at ${TARGET_METRICS_URL}` }],
    };
  }
};

setInterval(async () => {
  const snap = await fetchTargetMetrics();
  latestSnapshot = snap;
  if (snap.online) {
    history.push(snap);
    if (history.length > MAX_HISTORY) history.shift();
  }
  const payload = `data: ${JSON.stringify(snap)}\n\n`;
  for (const res of clients) {
    res.write(payload);
  }
}, 500);

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });

const listResults = () => {
  if (!fs.existsSync(RESULTS_DIR)) return [];
  return fs
    .readdirSync(RESULTS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, f), "utf8"));
        return { file: f, ...raw };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${DASHBOARD_PORT}`);

  if (url.pathname === "/" || url.pathname === "/index.html") {
    const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(html);
  }

  if (url.pathname === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    res.write(`data: ${JSON.stringify({ type: "init", history, latest: latestSnapshot, phase: currentPhase })}\n\n`);
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return undefined;
  }

  if (url.pathname === "/api/history") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ phase: currentPhase, history, latest: latestSnapshot }));
  }

  if (url.pathname === "/api/phase" && req.method === "POST") {
    try {
      const body = await readBody(req);
      currentPhase = {
        name: body.name || "idle",
        startedAt: body.startedAt || Date.now(),
        targetVUs: body.targetVUs || 0,
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, phase: currentPhase }));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  }

  if (url.pathname === "/api/results") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ results: listResults() }));
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(DASHBOARD_PORT, "127.0.0.1", () => {
  console.log(`Live Performance Dashboard running at http://127.0.0.1:${DASHBOARD_PORT}`);
});
