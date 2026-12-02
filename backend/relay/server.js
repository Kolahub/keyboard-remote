const { WebSocketServer } = require("ws");

const wss = new WebSocketServer({ port: process.env.PORT || 8787 });
const sessions = new Map(); // sessionId -> { mac, phone }

const send = (ws, obj) =>
  ws && ws.readyState === 1 && ws.send(JSON.stringify(obj));
const otherRole = (role) => (role === "mac" ? "phone" : "mac");

wss.on("connection", (ws) => {
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    // First message from each device: join a session
    if (msg.type === "join") {
      if (!msg.session || !["mac", "phone"].includes(msg.role)) return;
      ws.session = msg.session;
      ws.role = msg.role;
      const s = sessions.get(msg.session) || {};
      s[msg.role] = ws;
      sessions.set(msg.session, s);
      send(ws, { type: "joined" });

      const peer = s[otherRole(msg.role)];
      if (peer) {
        send(peer, { type: "peer_connected" });
        send(ws, { type: "peer_connected" });
      }
      return;
    }

    // Anything else: forward to the other device untouched
    const peer = sessions.get(ws.session)?.[otherRole(ws.role)];
    if (peer && peer.readyState === 1) peer.send(raw.toString());
  });

  ws.on("close", () => {
    const s = sessions.get(ws.session);
    if (!s) return;
    if (s[ws.role] === ws) delete s[ws.role];
    send(s[otherRole(ws.role)], { type: "peer_disconnected" });
    if (!s.mac && !s.phone) sessions.delete(ws.session);
  });
});

console.log("Relay listening");
