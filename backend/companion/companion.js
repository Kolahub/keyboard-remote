const WebSocket = require("ws");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const qrcode = require("qrcode-terminal");

const RELAY_URL = process.env.RELAY_URL || "ws://localhost:8787";

// Address the PHONE should use to reach the relay (changes when we deploy online)
function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === "IPv4" && !i.internal) return i.address;
    }
  }
  return "localhost";
}
const PHONE_RELAY_URL = process.env.PHONE_RELAY_URL || `ws://${lanIp()}:8787`;

// Pairing details are saved so they survive restarts. Run with --reset for new ones.
const CONFIG_PATH = path.join(os.homedir(), ".keyboard-remote.json");
function loadPairing() {
  if (!process.argv.includes("--reset") && fs.existsSync(CONFIG_PATH)) {
    try { return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")); } catch {}
  }
  const pairing = {
    session: crypto.randomBytes(16).toString("hex"),
    key: crypto.randomBytes(32).toString("base64"),
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(pairing), { mode: 0o600 });
  return pairing;
}
const { session: SESSION, key: KEY } = loadPairing();

const KEY_CODES = {
  return: 36, tab: 48, space: 49, delete: 51, escape: 53, forwarddelete: 117,
  left: 123, right: 124, down: 125, up: 126,
  home: 115, end: 119, pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97,
  f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
};
const MODS = {
  command: "command down", option: "option down",
  shift: "shift down", control: "control down",
};

// Runs AppleScript. User text is passed as an argument, never pasted into the script.
function osa(scriptLines, args = []) {
  const flags = scriptLines.flatMap((l) => ["-e", l]);
  execFile("osascript", [...flags, ...args], (err) => {
    if (err) console.error("osascript error:", err.message);
  });
}

function typeText(text) {
  osa([
    "on run argv",
    'tell application "System Events" to keystroke (item 1 of argv)',
    "end run",
  ], [text]);
}

function pressKey(key, modifiers = []) {
  const using = (Array.isArray(modifiers) ? modifiers : [])
    .filter((m) => MODS[m]).map((m) => MODS[m]);
  const clause = using.length ? ` using {${using.join(", ")}}` : "";

  if (key in KEY_CODES) {
    osa([`tell application "System Events" to key code ${KEY_CODES[key]}${clause}`]);
  } else if (key.length === 1) {
    osa([
      "on run argv",
      `tell application "System Events" to keystroke (item 1 of argv)${clause}`,
      "end run",
    ], [key]);
  }
}

const ws = new WebSocket(RELAY_URL);

ws.on("open", () => {
  ws.send(JSON.stringify({ type: "join", session: SESSION, role: "mac" }));
  console.log("Connected to relay. Scan this code with the app:\n");
  qrcode.generate(JSON.stringify({ r: PHONE_RELAY_URL, s: SESSION, k: KEY }), { small: true });
  console.log("\nWaiting for phone...");
});

ws.on("message", (raw) => {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }

  if (msg.type === "peer_connected") console.log("Phone connected");
  if (msg.type === "text" && typeof msg.value === "string") typeText(msg.value);
  if (msg.type === "key" && typeof msg.key === "string") pressKey(msg.key, msg.modifiers);
});