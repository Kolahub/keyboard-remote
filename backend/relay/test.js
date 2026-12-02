const WebSocket = require("ws");
const url = "ws://localhost:8080";
const mac = new WebSocket(url);
const phone = new WebSocket(url);

mac.on("open", () => mac.send(JSON.stringify({ type: "join", session: "test123", role: "mac" })));
mac.on("message", (d) => console.log("MAC got:", d.toString()));

phone.on("open", () => {
  phone.send(JSON.stringify({ type: "join", session: "test123", role: "phone" }));
  setTimeout(() => phone.send(JSON.stringify({ type: "text", value: "hello" })), 500);
});

setTimeout(() => process.exit(), 2000);