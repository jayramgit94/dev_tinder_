const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const MON_DIR = __dirname;
const PROM_PORT = parseInt(process.env.PROMETHEUS_PORT || "9090", 10);
const GRAFANA_PORT = parseInt(process.env.GRAFANA_PORT || "3100", 10);

const findBinary = (baseDir, exeName) => {
  if (!fs.existsSync(baseDir)) return null;
  const stack = [baseDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name.toLowerCase() === exeName.toLowerCase()) return full;
    }
  }
  return null;
};

const promBin =
  process.env.PROMETHEUS_BIN ||
  findBinary(path.join(process.env.LOCALAPPDATA || "", "Prometheus"), "prometheus.exe");

const grafanaBin =
  process.env.GRAFANA_BIN ||
  findBinary("C:\\Program Files\\GrafanaLabs", "grafana-server.exe") ||
  findBinary(path.join(process.env.LOCALAPPDATA || "", "Grafana"), "grafana-server.exe");

if (!promBin) {
  console.error("Prometheus binary not found in %LOCALAPPDATA%\\Prometheus");
  process.exit(1);
}

const runtimeDir = path.join(os.tmpdir(), "devtinder-monitoring");
const promDataDir = path.join(runtimeDir, "prom-data");
const grafanaDataDir = path.join(runtimeDir, "grafana-data");
const grafanaProvDir = path.join(runtimeDir, "grafana-provisioning");
const grafanaDsDir = path.join(grafanaProvDir, "datasources");
const grafanaDashDir = path.join(grafanaProvDir, "dashboards");

[promDataDir, grafanaDataDir, grafanaDsDir, grafanaDashDir].forEach((d) =>
  fs.mkdirSync(d, { recursive: true }),
);

fs.copyFileSync(
  path.join(MON_DIR, "grafana", "provisioning", "datasources", "prometheus.yml"),
  path.join(grafanaDsDir, "prometheus.yml"),
);
fs.copyFileSync(
  path.join(MON_DIR, "grafana", "provisioning", "dashboards", "devtinder-dashboard.json"),
  path.join(grafanaDashDir, "devtinder-dashboard.json"),
);
fs.writeFileSync(
  path.join(grafanaDashDir, "dashboards.yml"),
  `apiVersion: 1
providers:
  - name: "DevTinder Dashboards"
    orgId: 1
    folder: "DevTinder"
    type: file
    disableDeletion: false
    updateIntervalSeconds: 5
    allowUiUpdates: true
    options:
      path: "${grafanaDashDir.replace(/\\/g, "/")}"
`,
);

console.log(`Starting Prometheus at http://127.0.0.1:${PROM_PORT} ...`);
const promProc = spawn(
  promBin,
  [
    `--config.file=${path.join(MON_DIR, "prometheus.yml")}`,
    `--storage.tsdb.path=${promDataDir}`,
    `--web.listen-address=127.0.0.1:${PROM_PORT}`,
    "--web.enable-remote-write-receiver",
  ],
  { stdio: "inherit" },
);

let grafanaProc = null;
if (grafanaBin) {
  const grafanaHome = path.resolve(path.dirname(grafanaBin), "..");
  console.log(`Starting Grafana OSS at http://127.0.0.1:${GRAFANA_PORT} ...`);
  grafanaProc = spawn(
    grafanaBin,
    ["--homepath", grafanaHome],
    {
      env: {
        ...process.env,
        GF_SERVER_HTTP_ADDR: "127.0.0.1",
        GF_SERVER_HTTP_PORT: String(GRAFANA_PORT),
        GF_PATHS_DATA: grafanaDataDir,
        GF_PATHS_LOGS: path.join(runtimeDir, "grafana-logs"),
        GF_PATHS_PROVISIONING: grafanaProvDir,
        GF_AUTH_ANONYMOUS_ENABLED: "true",
        GF_AUTH_ANONYMOUS_ORG_ROLE: "Admin",
        GF_SECURITY_ADMIN_USER: "admin",
        GF_SECURITY_ADMIN_PASSWORD: "admin",
      },
      stdio: "inherit",
    },
  );
} else {
  console.warn("Grafana binary not found; Prometheus UI is running at http://127.0.0.1:" + PROM_PORT);
}

const shutdown = () => {
  if (promProc && !promProc.killed) promProc.kill();
  if (grafanaProc && !grafanaProc.killed) grafanaProc.kill();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
