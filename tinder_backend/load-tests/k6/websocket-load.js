import ws from "k6/ws";
import http from "k6/http";
import { check } from "k6";
import { Counter, Trend } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3000";
const WS_BASE = BASE_URL.replace(/^http/, "ws");
const PASSWORD = __ENV.BENCH_PASSWORD || "BenchPass123!";
const ACCOUNT_POOL_SIZE = parseInt(__ENV.ACCOUNT_POOL_SIZE || "20", 10);
const HOLD_MS = parseInt(__ENV.HOLD_MS || "10000", 10);

const wsConnectDuration = new Trend("ws_connect_duration_ms", true);
const wsConnected = new Counter("ws_connected_total");
const wsErrors = new Counter("ws_errors_total");

const stages = __ENV.STAGES_JSON
  ? JSON.parse(__ENV.STAGES_JSON)
  : [
      { duration: "8s", target: 100 },
      { duration: "10s", target: 500 },
      { duration: "10s", target: 1000 },
      { duration: "5s", target: 0 },
    ];

export const options = {
  scenarios: {
    ws_connections: {
      executor: "ramping-vus",
      startVUs: 1,
      stages,
      gracefulRampDown: "5s",
    },
  },
};

export function setup() {
  const accounts = [];
  for (let i = 0; i < ACCOUNT_POOL_SIZE; i += 1) {
    const loginRes = http.post(
      `${BASE_URL}/login`,
      JSON.stringify({ email: `bench${i}@devtinder.local`, password: PASSWORD }),
      { headers: { "Content-Type": "application/json" } },
    );
    if (loginRes.status === 200) {
      const token = loginRes.cookies?.token?.[0]?.value || "";
      const userId = loginRes.json()?.user?._id || "";
      if (token && userId) accounts.push({ token, userId });
    }
  }
  if (!accounts.length) throw new Error("No accounts logged in for WS test");

  const inboxRes = http.get(`${BASE_URL}/inbox/conversations`, {
    headers: { Cookie: `token=${accounts[0].token}` },
  });
  const peerId = inboxRes.json()?.data?.[0]?.matchUser?._id || accounts[1]?.userId || "";
  return { accounts, peerId };
}

export default function (data) {
  const acct = data.accounts[(__VU - 1) % data.accounts.length];
  const url = `${WS_BASE}/socket.io/?EIO=4&transport=websocket`;
  const start = Date.now();

  const res = ws.connect(
    url,
    { headers: { Cookie: `token=${acct.token}` } },
    function (socket) {
      let handshakeDone = false;

      socket.on("open", () => {
        wsConnectDuration.add(Date.now() - start);
        wsConnected.add(1);
      });

      socket.on("message", (msg) => {
        if (msg.startsWith("0")) {
          // Engine.IO open -> send Socket.IO namespace connect
          socket.send("40");
        } else if (msg.startsWith("40") && !handshakeDone) {
          handshakeDone = true;
          if (data.peerId && data.peerId !== acct.userId) {
            socket.send(`42["join_chat",{"targetUserId":"${data.peerId}"}]`);
            socket.send(`42["typing",{"targetUserId":"${data.peerId}","isTyping":true}]`);
          }
        } else if (msg === "2") {
          socket.send("3");
        }
      });

      socket.on("error", () => {
        wsErrors.add(1);
      });

      socket.setTimeout(() => {
        socket.close();
      }, HOLD_MS);
    },
  );

  check(res, { "ws 101 switching protocols": (r) => r && r.status === 101 });
}
