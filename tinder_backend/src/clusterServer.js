const cluster = require("cluster");
const http = require("http");
const os = require("os");

const WORKERS = Math.min(parseInt(process.env.CLUSTER_WORKERS || String(os.cpus().length), 10), 8);
const METRICS_PORT = parseInt(process.env.CLUSTER_METRICS_PORT || "3099", 10);

if (cluster.isPrimary) {
  cluster.schedulingPolicy = cluster.SCHED_RR;
  const workerSnapshots = new Map();

  const forkWorker = () => {
    const worker = cluster.fork();
    worker.on("message", (msg) => {
      if (msg?.type === "telemetry") {
        workerSnapshots.set(worker.id, msg.data);
      }
    });
  };

  for (let i = 0; i < WORKERS; i += 1) {
    forkWorker();
  }

  cluster.on("exit", (worker) => {
    workerSnapshots.delete(worker.id);
    forkWorker();
  });

  if (process.env.ENABLE_PERF_METRICS === "true") {
    const aggServer = http.createServer((_req, res) => {
      const snaps = Array.from(workerSnapshots.values());
      if (!snaps.length) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ts: Date.now(), traffic: {}, latency: {}, system: {}, mongo: {}, endpoints: [], alerts: [] }));
      }

      const sum = (fn) => snaps.reduce((acc, s) => acc + (fn(s) || 0), 0);
      const max = (fn) => Math.max(...snaps.map((s) => fn(s) || 0));

      const agg = {
        ts: Date.now(),
        workers: snaps.length,
        uptimeSec: max((s) => s.uptimeSec),
        traffic: {
          totalRequests: sum((s) => s.traffic?.totalRequests),
          totalErrors: sum((s) => s.traffic?.totalErrors),
          rps: Number(sum((s) => s.traffic?.rps).toFixed(2)),
          inFlightHttp: sum((s) => s.traffic?.inFlightHttp),
          httpConnections: sum((s) => s.traffic?.httpConnections),
          wsConnections: sum((s) => s.traffic?.wsConnections),
          wsEventsCount: sum((s) => s.traffic?.wsEventsCount),
          errorRate: Number((snaps.reduce((a, s) => a + (s.traffic?.errorRate || 0), 0) / snaps.length).toFixed(2)),
        },
        latency: {
          p50Ms: Number((snaps.reduce((a, s) => a + (s.latency?.p50Ms || 0), 0) / snaps.length).toFixed(2)),
          p95Ms: max((s) => s.latency?.p95Ms),
          p99Ms: max((s) => s.latency?.p99Ms),
          maxMs: max((s) => s.latency?.maxMs),
        },
        system: {
          cpuCores: snaps[0].system?.cpuCores || os.cpus().length,
          processCpuPercent: Number(sum((s) => s.system?.processCpuPercent).toFixed(2)),
          rssMb: sum((s) => s.system?.rssMb),
          heapUsedMb: sum((s) => s.system?.heapUsedMb),
          eventLoopP95Ms: max((s) => s.system?.eventLoopP95Ms),
          eventLoopMaxMs: max((s) => s.system?.eventLoopMaxMs),
        },
        mongo: snaps[0].mongo || {},
        endpoints: snaps[0].endpoints || [],
        recentErrors: snaps.flatMap((s) => s.recentErrors || []).slice(0, 15),
        alerts: snaps.flatMap((s) => s.alerts || []).slice(0, 6),
      };

      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(agg));
    });

    aggServer.listen(METRICS_PORT, "127.0.0.1", () => {
      console.log(`Cluster telemetry aggregator listening on http://127.0.0.1:${METRICS_PORT} (${WORKERS} workers)`);
    });
  }
} else {
  const { getTelemetrySnapshot } = require("./utils/telemetry");
  require("./server");

  if (process.env.ENABLE_PERF_METRICS === "true") {
    setInterval(async () => {
      try {
        const snap = await getTelemetrySnapshot();
        if (process.send) process.send({ type: "telemetry", data: snap });
      } catch {
        /* ignore */
      }
    }, 500);
  }
}
