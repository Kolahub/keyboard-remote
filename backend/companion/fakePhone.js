const WebSocket = require("ws");
const ws = new WebSocket("ws://localhost:8080");

ws.on("open", () => {
  ws.send(JSON.stringify({ type: "join", session: "test123", role: "phone" }));
  const send = (obj, ms) => setTimeout(() => ws.send(JSON.stringify(obj)), ms);

  send({ type: "text", value: "Hello from my phone!" }, 5000);
  send({ type: "key", key: "return" }, 5500);
  send({ type: "text", value: "Second line." }, 6000);
  send({ type: "key", key: "a", modifiers: ["command"] }, 6500); // select all
  setTimeout(() => process.exit(), 7500);
});