const client = require("prom-client");
const mongoose = require("mongoose");

const register = new client.Registry();
client.collectDefaultMetrics({ register, prefix: "devtinder_" });

const httpRequestsTotal = new client.Counter({
  name: "devtinder_http_requests_total",
  help: "Total HTTP requests processed by DevTinder API",
  labelNames: ["method", "route", "status_code"],
  registers: [register],
});

const httpRequestDurationSeconds = new client.Histogram({
  name: "devtinder_http_request_duration_seconds",
  help: "HTTP request duration in seconds",
  labelNames: ["method", "route", "status_code"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

const httpInFlight = new client.Gauge({
  name: "devtinder_http_in_flight_requests",
  help: "Current in-flight HTTP requests",
  registers: [register],
});

const httpTcpConnections = new client.Gauge({
  name: "devtinder_http_tcp_connections",
  help: "Active HTTP TCP connections",
  registers: [register],
});

const wsConnectionsActive = new client.Gauge({
  name: "devtinder_websocket_connections_active",
  help: "Active Socket.IO WebSocket connections",
  registers: [register],
});

const wsEventsTotal = new client.Counter({
  name: "devtinder_websocket_events_total",
  help: "Total WebSocket events received",
  labelNames: ["event"],
  registers: [register],
});

const mongoConnected = new client.Gauge({
  name: "devtinder_mongodb_connected",
  help: "MongoDB connection state (1=connected, 0=disconnected)",
  registers: [register],
});

const mongoConnsCurrent = new client.Gauge({
  name: "devtinder_mongodb_connections_current",
  help: "Current MongoDB connections",
  registers: [register],
});

const mongoConnsAvailable = new client.Gauge({
  name: "devtinder_mongodb_connections_available",
  help: "Available MongoDB connections",
  registers: [register],
});

const mongoActiveClients = new client.Gauge({
  name: "devtinder_mongodb_active_clients",
  help: "Active MongoDB clients",
  registers: [register],
});

const mongoMemResidentMb = new client.Gauge({
  name: "devtinder_mongodb_memory_resident_mb",
  help: "MongoDB resident memory in MB",
  registers: [register],
});

const mongoOpcounters = new client.Gauge({
  name: "devtinder_mongodb_opcounters",
  help: "MongoDB opcounters by operation type",
  labelNames: ["op"],
  registers: [register],
});

let serverRef = null;
let ioRef = null;

const attachPromServerRefs = ({ server, io }) => {
  serverRef = server || null;
  ioRef = io || null;
};

const recordPromWsEvent = (event = "message") => {
  wsEventsTotal.inc({ event });
};

const promMiddleware = (req, res, next) => {
  if (req.path === "/metrics" || req.path === "/internal/metrics") {
    return next();
  }

  const endTimer = httpRequestDurationSeconds.startTimer();
  httpInFlight.inc();

  res.on("finish", () => {
    httpInFlight.dec();
    const route = req.route?.path || req.path || "/";
    const labels = {
      method: req.method,
      route,
      status_code: String(res.statusCode),
    };
    httpRequestsTotal.inc(labels);
    endTimer(labels);
  });

  return next();
};

const refreshDynamicGauges = async () => {
  if (serverRef && typeof serverRef.getConnections === "function") {
    await new Promise((resolve) => {
      serverRef.getConnections((err, count) => {
        if (!err) httpTcpConnections.set(count);
        resolve();
      });
    });
  }

  wsConnectionsActive.set(ioRef?.engine?.clientsCount || 0);

  const isConn = mongoose.connection.readyState === 1;
  mongoConnected.set(isConn ? 1 : 0);

  if (isConn && mongoose.connection.db) {
    try {
      const status = await mongoose.connection.db.admin().serverStatus();
      mongoConnsCurrent.set(status.connections?.current || 0);
      mongoConnsAvailable.set(status.connections?.available || 0);
      mongoActiveClients.set(status.globalLock?.activeClients?.total || 0);
      mongoMemResidentMb.set(status.mem?.resident || 0);
      if (status.opcounters) {
        for (const [op, val] of Object.entries(status.opcounters)) {
          if (typeof val === "number") mongoOpcounters.set({ op }, val);
        }
      }
    } catch {
      /* ignore serverStatus errors on restricted Atlas tiers */
    }
  }
};

const metricsHandler = async (_req, res) => {
  await refreshDynamicGauges();
  res.set("Content-Type", register.contentType);
  res.end(await register.metrics());
};

module.exports = {
  promMiddleware,
  metricsHandler,
  attachPromServerRefs,
  recordPromWsEvent,
  register,
};
