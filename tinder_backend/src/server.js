require("dotenv").config();

const http = require("http");
const mongoose = require("mongoose");
const { Server } = require("socket.io");
const createApp = require("./createApp");
const { initSocket } = require("./socket");
const { setIO } = require("./socket/ioInstance");
const { attachServerTelemetry } = require("./utils/telemetry");
const { attachPromServerRefs } = require("./utils/prometheusMetrics");

const port = process.env.PORT || 3000;
const app = createApp();
const server = http.createServer(app);
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

const allowedOrigin = process.env.FRONTEND_URL
  ? process.env.FRONTEND_URL.split(",").map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean)
  : "http://localhost:5173";

const io = new Server(server, {
  cors: {
    origin: allowedOrigin,
    credentials: true,
  },
  transports: ["websocket", "polling"],
  pingTimeout: 20000,
  pingInterval: 25000,
});

initSocket(io);
setIO(io);
attachServerTelemetry({ server, io });
attachPromServerRefs({ server, io });

const host = process.env.HOST || "0.0.0.0";
const backlog = parseInt(process.env.TCP_BACKLOG || "4096", 10);

server.on("error", (err) => {
  if (err && (err.code === "EADDRINUSE" || err.code === "EACCES")) {
    console.error(`Port ${port} is unavailable (${err.code} — likely Grafana or another service is using it). Stop that service or set a different PORT.`);
    process.exit(1);
  }
  console.error("Server error:", err);
  process.exit(1);
});

server.listen(port, host, backlog, () => {
  console.log(`DevTinder API running on http://localhost:${port}`);
});

let shuttingDown = false;
const shutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down gracefully...`);
  io.close();
  server.close(async () => {
    try {
      await mongoose.disconnect();
    } catch {
      /* ignore disconnect errors during shutdown */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
