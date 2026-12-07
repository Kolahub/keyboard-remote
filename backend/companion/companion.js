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

const nacl = require("tweetnacl");
const KEY_BYTES = new Uint8Array(Buffer.from(KEY, "base64"));
const MAX_AGE_MS = 5 * 60 * 1000;
let lastTs = 0;

function decrypt(msg) {
  try {
    const nonce = new Uint8Array(Buffer.from(msg.n, "base64"));
    const box = new Uint8Array(Buffer.from(msg.c, "base64"));
    if (nonce.length !== nacl.secretbox.nonceLength) return null;
    const plain = nacl.secretbox.open(box, nonce, KEY_BYTES);
    if (!plain) return null; // wrong key or tampered with
    return JSON.parse(Buffer.from(plain).toString("utf8"));
  } catch {
    return null;
  }
}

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

let printedQr = false;

function connect() {
  const ws = new WebSocket(RELAY_URL);
  let watchdog;
  const arm = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      console.log("No signal from relay, reconnecting...");
      ws.terminate();
    }, 25000);
  };

  ws.on("open", () => {
    arm();
    ws.send(JSON.stringify({ type: "join", session: SESSION, role: "mac" }));
    console.log("Connected to relay.");
    if (!printedQr) {
      printedQr = true;
      console.log("Scan this code with the app:\n");
      qrcode.generate(JSON.stringify({ r: PHONE_RELAY_URL, s: SESSION, k: KEY }), { small: true });
    }
    console.log("\nWaiting for phone...");
  });

  ws.on("ping", arm); // the relay pings every 10 seconds

  ws.on("message", (raw) => {
    arm();
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === "peer_connected") { console.log("Phone connected"); return; }
    if (msg.type === "peer_disconnected") { console.log("Phone disconnected"); return; }
    if (msg.type !== "enc") return;

    const data = decrypt(msg);
    if (!data) return console.log("Dropped a message that failed to decrypt");

    const now = Date.now();
    if (typeof data.ts !== "number" || data.ts <= lastTs || Math.abs(now - data.ts) > MAX_AGE_MS) {
      return console.log("Dropped a replayed or stale message");
    }
    lastTs = data.ts;

    if (data.type === "text" && typeof data.value === "string") typeText(data.value);
    if (data.type === "key" && typeof data.key === "string") pressKey(data.key, data.modifiers);
  });

  ws.on("close", () => {
    clearTimeout(watchdog);
    console.log("Disconnected from relay, retrying in 2 seconds...");
    setTimeout(connect, 2000);
  });
  ws.on("error", (err) => console.log("Relay error:", err.code || err.message));
}

connect();