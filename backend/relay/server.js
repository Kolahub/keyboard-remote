const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8787;
const MAX_PAYLOAD = 4 * 1024; // bytes per message
const MAX_SESSIONS = 5000;
const MAX_TOMBSTONES = 5000;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // revocation notices live 30 days
const MAX_CONN_PER_IP = 20;
const MSGS_PER_SEC = 50;
const SESSION_RE = /^[a-f0-9]{32}$/;

const server = http.createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200);
    return res.end("ok");
  }
  res.writeHead(426);
  res.end("Upgrade Required");
});

const wss = new WebSocketServer({ server, maxPayload: MAX_PAYLOAD });
const sessions = new Map(); // sessionId -> { mac, phone }
const tombstones = new Map(); // old sessionId -> { text, expires }; the text is an encrypted notice
const ipCounts = new Map();

const send = (ws, obj) => ws && ws.readyState === 1 && ws.send(JSON.stringify(obj));
const other = (role) => (role === "mac" ? "phone" : "mac");
const clientIp = (req) => {
  const xff = req.headers["x-forwarded-for"];
  return xff ? xff.split(",").pop().trim() : req.socket.remoteAddress;
};

wss.on("connection", (ws, req) => {
  const ip = clientIp(req);
  const n = (ipCounts.get(ip) || 0) + 1;
  if (n > MAX_CONN_PER_IP) return ws.close(1013, "busy");
  ipCounts.set(ip, n);

  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  ws.on("error", () => {});

  const joinTimer = setTimeout(() => {
    if (!ws.session) ws.close(1008, "join timeout");
  }, 10000);

  let windowStart = Date.now();
  let count = 0;

  ws.on("message", (raw) => {
    const now = Date.now();
    if (now - windowStart > 1000) { windowStart = now; count = 0; }
    if (++count > MSGS_PER_SEC) return; // drop floods

    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    // First message must be a valid join
    if (!ws.session) {
      if (msg.type !== "join" || !SESSION_RE.test(msg.session || "") ||
          !["mac", "phone"].includes(msg.role)) {
        return ws.close(1008, "bad join");
      }
      if (!sessions.has(msg.session) && sessions.size >= MAX_SESSIONS) {
        return ws.close(1013, "busy");
      }
      clearTimeout(joinTimer);

      const s = sessions.get(msg.session) || {};
      const old = s[msg.role];
      s[msg.role] = ws;
      ws.session = msg.session;
      ws.role = msg.role;
      sessions.set(msg.session, s);
      if (old && old !== ws) old.close(1000, "replaced");

      send(ws, { type: "joined" });

      // A phone joining a session that was revoked gets the (encrypted) notice right away
      if (msg.role === "phone") {
        const t = tombstones.get(msg.session);
        if (t && t.expires > Date.now()) ws.send(t.text);
      }

      const peer = s[other(msg.role)];
      if (peer) {
        send(peer, { type: "peer_connected" });
        send(ws, { type: "peer_connected" });
      }
      return;
    }

    if (msg.type === "ping") return send(ws, { type: "pong" });

    // The Mac leaves a revocation notice for a session it has abandoned
    if (msg.type === "tombstone") {
      if (ws.role !== "mac") return;
      const b = msg.blob;
      if (!SESSION_RE.test(msg.session || "")) return;
      if (!b || b.type !== "enc" || typeof b.n !== "string" || typeof b.c !== "string") return;
      if (b.n.length > 100 || b.c.length > 1000) return;
      if (!tombstones.has(msg.session) && tombstones.size >= MAX_TOMBSTONES) return;

      const text = JSON.stringify({ type: "enc", n: b.n, c: b.c });
      tombstones.set(msg.session, { text, expires: Date.now() + TOMBSTONE_TTL_MS });

      // If the old phone is connected to that session right now, tell it immediately
      const phone = sessions.get(msg.session)?.phone;
      if (phone && phone.readyState === 1) phone.send(text);
      return;
    }

    // After joining: forward only encrypted messages, untouched
    if (msg.type !== "enc") return;
    const peer = sessions.get(ws.session)?.[other(ws.role)];
    if (peer && peer.readyState === 1) peer.send(raw.toString());
  });

  ws.on("close", () => {
    clearTimeout(joinTimer);
    const left = (ipCounts.get(ip) || 1) - 1;
    if (left <= 0) ipCounts.delete(ip);
    else ipCounts.set(ip, left);

    const s = sessions.get(ws.session);
    if (!s || s[ws.role] !== ws) return; // already replaced by a newer connection
    delete s[ws.role];
    send(s[other(ws.role)], { type: "peer_disconnected" });
    if (!s.mac && !s.phone) sessions.delete(ws.session);
  });
});

// Heartbeat every 5 seconds: drop connections that stopped answering, and forget old notices
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
  const now = Date.now();
  for (const [id, t] of tombstones) if (t.expires <= now) tombstones.delete(id);
}, 5000);

server.listen(PORT, () => console.log("Relay listening on", PORT));