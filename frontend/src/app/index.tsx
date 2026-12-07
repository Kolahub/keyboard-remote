import * as SecureStore from "expo-secure-store";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import PairScanner, { type Pairing } from "../components/PairScanner";
import { decryptMessage, encryptMessage } from "../lib/crypto";

const STORE_KEY = "pairing";
const ADDR_KEY = "macaddr";

type ModName = "command" | "control" | "option" | "shift" | "fn";
type ModState = "off" | "once" | "locked";

const FN_CHAR: Record<string, string> = {
  "1": "f1", "2": "f2", "3": "f3", "4": "f4", "5": "f5",
  "6": "f6", "7": "f7", "8": "f8", "9": "f9", "0": "f10",
  "-": "f11", "=": "f12",
};
const FN_NAMED: Record<string, string> = {
  left: "home", right: "end", up: "pageup", down: "pagedown",
  delete: "forwarddelete",
};

const cx = (...classes: (string | undefined | false | null)[]) =>
  classes.filter(Boolean).join(" ");

const KEY = "flex-1 bg-[#2b2b2b] rounded-lg py-[14px] items-center";
const ONCE = "bg-blue-600";
const LOCKED = "bg-green-600";

type ModButtonProps = { label: string; modState: ModState; onPress: () => void };
function ModButton({ label, modState, onPress }: ModButtonProps) {
  const active = modState === "once" ? ONCE : modState === "locked" ? LOCKED : undefined;
  return (
    <Pressable onPress={onPress} className={cx(KEY, active)}>
      <Text className="text-white text-[15px] font-semibold">{label}</Text>
    </Pressable>
  );
}

type NamedButtonProps = { label: string; onPress: () => void };
function NamedButton({ label, onPress }: NamedButtonProps) {
  return (
    <Pressable onPress={onPress} className={KEY}>
      <Text className="text-white text-[15px] font-semibold">{label}</Text>
    </Pressable>
  );
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

export default function Index() {
  const wsRef = useRef<WebSocket | null>(null); // connection through the relay
  const localRef = useRef<WebSocket | null>(null); // direct connection to the Mac
  const addrRef = useRef<{ ips: string[]; port: number } | null>(null); // where the Mac was last seen
  const localOpenedAt = useRef(0);
  const nextLocalTry = useRef(0);
  const relayLastSeen = useRef(0);
  const lastRelayAck = useRef(0);
  const lastLocalAck = useRef(0);
  const absentSince = useRef(0);
  const sentAtRef = useRef(new Map<string, number>()); // check id -> time sent
  const notSentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [relayUp, setRelayUp] = useState(false); // we reached the server
  const [macPresent, setMacPresent] = useState(false); // the server says the Mac is there
  const [macAlive, setMacAlive] = useState(false); // the Mac answered us in the last 3 seconds
  const [direct, setDirect] = useState(false); // we are talking to the Mac directly
  const [rtt, setRtt] = useState<number | null>(null); // round trip to the Mac, in ms
  const [stuck, setStuck] = useState(false); // we have not found the Mac for a while
  const [notSent, setNotSent] = useState(false);
  const [mods, setMods] = useState<Record<ModName, ModState>>({
    command: "off", control: "off", option: "off", shift: "off", fn: "off",
  });

  const forgetAddress = () => {
    addrRef.current = null;
    SecureStore.deleteItemAsync(ADDR_KEY).catch(() => {});
  };

  // Forget the pairing on this phone and go back to the scanner
  const unpairLocal = () => {
    SecureStore.deleteItemAsync(STORE_KEY).catch(() => {});
    forgetAddress();
    try { localRef.current?.close(); } catch {}
    localRef.current = null;
    lastLocalAck.current = 0;
    lastRelayAck.current = 0;
    absentSince.current = 0;
    setMacAlive(false);
    setMacPresent(false);
    setDirect(false);
    setRtt(null);
    setStuck(false);
    setPairing(null);
  };

  // Load the saved pairing (and where the Mac was last seen) on startup
  useEffect(() => {
    SecureStore.getItemAsync(ADDR_KEY)
      .then((v) => { if (v) addrRef.current = JSON.parse(v); })
      .catch(() => {});
    SecureStore.getItemAsync(STORE_KEY)
      .then((v) => { if (v) setPairing(JSON.parse(v)); })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  // Keep the relay connection and the direct connection alive
  useEffect(() => {
    if (!pairing) return;
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let tickCount = 0;

    // Ask the Mac "are you there?" (encrypted); it answers with an ack
    function sendHello(ws: WebSocket) {
      if (ws.readyState !== 1) return;
      const id = Math.random().toString(36).slice(2);
      const sentAt = sentAtRef.current;
      sentAt.set(id, Date.now());
      if (sentAt.size > 40) sentAt.delete(sentAt.keys().next().value as string);
      ws.send(JSON.stringify(encryptMessage(pairing!.k, { type: "hello", id })));
    }

    // Try to connect directly to the Mac on the local network
    function tryLocal(ips: unknown[], port: unknown) {
      const now = Date.now();
      if (localRef.current || now < nextLocalTry.current) return;
      if (typeof port !== "number" || port < 1024 || port > 65535) return;
      nextLocalTry.current = now + 6000;

      ips
        .filter((ip): ip is string => typeof ip === "string" && IPV4.test(ip))
        .slice(0, 4)
        .forEach((ip) => {
          const lws = new WebSocket(`ws://${ip}:${port}`);
          const giveUp = setTimeout(() => {
            if (localRef.current !== lws) { try { lws.close(); } catch {} }
          }, 5000);
          lws.onopen = () => {
            clearTimeout(giveUp);
            if (closed || localRef.current) { try { lws.close(); } catch {} return; }
            localRef.current = lws;
            localOpenedAt.current = Date.now();
            sendHello(lws);
          };
          lws.onmessage = (e) => {
            try {
              const m = JSON.parse(e.data);
              if (m.type === "enc") onEncrypted(m, "local");
            } catch {}
          };
          lws.onerror = () => {};
          lws.onclose = () => {
            clearTimeout(giveUp);
            if (localRef.current === lws) { localRef.current = null; setDirect(false); }
          };
        });
    }

    // An encrypted message from the Mac, arriving over either path
    function onEncrypted(msg: any, via: "relay" | "local") {
      const data = decryptMessage(pairing!.k, msg);
      if (!data) return; // not for us (for example a notice meant for a different phone)
      if (data.type === "ack") {
        const t = sentAtRef.current.get(data.id);
        if (t === undefined) return;
        sentAtRef.current.delete(data.id);
        const now = Date.now();
        if (via === "local") {
          lastLocalAck.current = now;
          setDirect(true);
          setRtt(now - t);
        } else {
          lastRelayAck.current = now;
          if (now - lastLocalAck.current > 3000) setRtt(now - t);
        }
        setMacAlive(true);

        // Remember where the Mac is, so we can find it again even with no internet
        if (Array.isArray(data.ips) && typeof data.port === "number") {
          const ips = data.ips.filter((ip: unknown): ip is string => typeof ip === "string" && IPV4.test(ip));
          const prev = addrRef.current;
          if (!prev || prev.port !== data.port || prev.ips.join() !== ips.join()) {
            addrRef.current = { ips, port: data.port };
            SecureStore.setItemAsync(ADDR_KEY, JSON.stringify(addrRef.current)).catch(() => {});
          }
          tryLocal(ips, data.port);
        }
      } else if (data.type === "revoked") {
        unpairLocal(); // the Mac paired with a different phone
      }
    }

    // The relay connection is considered dead
    function dropRelay() {
      const ws = wsRef.current;
      if (!ws) return;
      wsRef.current = null;
      lastRelayAck.current = 0;
      setRelayUp(false);
      setMacPresent(false);
      try { ws.close(); } catch {}
      if (!closed) retryTimer = setTimeout(connect, 1000);
    }

    function connect() {
      if (closed) return;
      const ws = new WebSocket(pairing!.r);
      wsRef.current = ws;
      relayLastSeen.current = Date.now();

      ws.onopen = () => {
        relayLastSeen.current = Date.now();
        ws.send(JSON.stringify({ type: "join", session: pairing!.s, role: "phone" }));
      };
      ws.onmessage = (e) => {
        relayLastSeen.current = Date.now();
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === "joined") {
            setRelayUp(true);
          } else if (msg.type === "peer_connected") {
            setMacPresent(true);
            sendHello(ws); // the Mac just appeared: check it right now
          } else if (msg.type === "peer_disconnected") {
            setMacPresent(false);
            lastRelayAck.current = 0;
          } else if (msg.type === "enc") {
            onEncrypted(msg, "relay");
          }
        } catch {}
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        if (wsRef.current === ws) dropRelay();
      };
    }

    connect();

    // Once a second: check both connections and work out whether the Mac is reachable
    const tick = setInterval(() => {
      tickCount++;
      const now = Date.now();

      const l = localRef.current;
      if (l) {
        sendHello(l);
        // The direct link went quiet (for example the phone left that Wi-Fi): drop it
        if (now - localOpenedAt.current > 3000 && now - lastLocalAck.current > 4000) {
          localRef.current = null;
          setDirect(false);
          try { l.close(); } catch {}
        }
      } else if (addrRef.current) {
        // No direct link: keep looking for the Mac where we last saw it
        tryLocal(addrRef.current.ips, addrRef.current.port);
      }

      const r = wsRef.current;
      if (r && r.readyState === 1) {
        sendHello(r);
        if (tickCount % 5 === 0) r.send(JSON.stringify({ type: "ping" })); // server check
        if (now - relayLastSeen.current > 15000) dropRelay(); // the server stopped answering
      }

      const alive = now - lastLocalAck.current < 3000 || now - lastRelayAck.current < 3000;
      setMacAlive(alive);
      if (alive) {
        absentSince.current = 0;
        setStuck(false);
      } else {
        setRtt(null);
        if (!absentSince.current) absentSince.current = now;
        setStuck(now - absentSince.current > 20000);
      }
    }, 1000);

    return () => {
      closed = true;
      clearTimeout(retryTimer);
      clearInterval(tick);
      try { wsRef.current?.close(); } catch {}
      wsRef.current = null;
      try { localRef.current?.close(); } catch {}
      localRef.current = null;
    };
  }, [pairing]);

  const onPaired = (p: Pairing) => {
    lastLocalAck.current = 0;
    lastRelayAck.current = 0;
    nextLocalTry.current = 0;
    absentSince.current = 0;
    forgetAddress(); // a new pairing may be a different Mac
    setPairing(p);
    SecureStore.setItemAsync(STORE_KEY, JSON.stringify(p)).catch(() => {});
  };

  // The connection to use right now: direct when it is answering, otherwise the relay
  const pickPath = (): WebSocket | null => {
    const now = Date.now();
    const l = localRef.current;
    if (l && l.readyState === 1 && now - lastLocalAck.current < 3000) return l;
    const r = wsRef.current;
    if (r && r.readyState === 1 && now - lastRelayAck.current < 3000) return r;
    return null;
  };

  // Tell the Mac first (over whichever path works), so it shows a fresh QR code right away
  const unpair = () => {
    const path = pickPath();
    if (path && pairing) {
      try {
        path.send(JSON.stringify(encryptMessage(pairing.k, { type: "unpair" })));
      } catch {}
      setTimeout(unpairLocal, 400);
    } else {
      unpairLocal();
    }
  };

  const flashNotSent = () => {
    setNotSent(true);
    if (notSentTimer.current) clearTimeout(notSentTimer.current);
    notSentTimer.current = setTimeout(() => setNotSent(false), 2500);
  };

  // Keystrokes are only sent while the Mac is confirmed alive; never queued
  const send = (obj: object) => {
    const path = pickPath();
    if (!path || !pairing) {
      flashNotSent();
      return;
    }
    path.send(JSON.stringify(encryptMessage(pairing.k, obj)));
  };

  const cycleMod = (m: ModName) =>
    setMods((p) => ({
      ...p,
      [m]: p[m] === "off" ? "once" : p[m] === "once" ? "locked" : "off",
    }));

  const releaseOnce = () =>
    setMods((p) => {
      const next = { ...p };
      (Object.keys(next) as ModName[]).forEach((m) => {
        if (next[m] === "once") next[m] = "off";
      });
      return next;
    });

  const activeMods = () =>
    (["command", "control", "option", "shift"] as const).filter((m) => mods[m] !== "off");

  const pressChar = (ch: string) => {
    if (mods.fn !== "off" && FN_CHAR[ch]) {
      send({ type: "key", key: FN_CHAR[ch], modifiers: activeMods() });
    } else if (activeMods().length === 0) {
      send({ type: "text", value: ch });
    } else {
      send({ type: "key", key: ch.toLowerCase(), modifiers: activeMods() });
    }
    releaseOnce();
  };

  const pressNamed = (name: string) => {
    const key = mods.fn !== "off" ? FN_NAMED[name] ?? name : name;
    send({ type: "key", key, modifiers: activeMods() });
    releaseOnce();
  };

  if (!loaded) return null;
  if (!pairing) return <PairScanner onPaired={onPaired} />;

  const statusText = !relayUp
    ? "🔴 Connecting to the server..."
    : macPresent
    ? "🟡 Connecting to your Mac..."
    : "🟡 Your Mac is offline. Waiting for it to reconnect...";

  const statusHint = !relayUp
    ? "Check this phone's internet connection."
    : macPresent
    ? null
    : "Open the companion app and check the Mac's internet. A Wi-Fi connection can be up without internet access.";

  return (
    <SafeAreaView style={{ flex: 1, paddingHorizontal: 20, paddingTop: 20, backgroundColor: "#111" }}>
      {macAlive ? (
        <Text className="text-white text-base mb-3">
          {`🟢 Mac connected${direct ? " · direct" : ""}${rtt !== null ? ` · ${rtt} ms` : ""}`}
        </Text>
      ) : (
        <View className="mb-3">
          <View className="flex-row items-center gap-2">
            <ActivityIndicator color="#ffffff" />
            <Text className="text-white text-base flex-1">{statusText}</Text>
          </View>
          {statusHint && <Text className="text-[#888] text-xs mt-1">{statusHint}</Text>}
          {stuck && (
            <Pressable onPress={unpair} className="mt-2">
              <Text className="text-blue-400 text-xs">
                Still nothing? If this Mac was paired with another phone, tap here to unpair and
                scan its code again.
              </Text>
            </Pressable>
          )}
        </View>
      )}

      <TextInput
        className="bg-[#222] text-white rounded-[10px] p-[14px] text-lg mb-3"
        value=""
        placeholder="Tap here and type"
        placeholderTextColor="#888"
        autoCorrect={false}
        autoCapitalize="none"
        spellCheck={false}
        autoComplete="off"
        blurOnSubmit={false}
        onKeyPress={(e) => {
          const k = e.nativeEvent.key;
          if (k === "Backspace") pressNamed("delete");
          else if (k === "Enter") pressNamed("return");
          else if (k === " ") pressNamed("space");
          else pressChar(k);
        }}
      />

      {notSent && (
        <Text className="text-red-400 text-xs mb-3">
          ⚠️ Not sent. Your Mac isn't connected yet.
        </Text>
      )}

      <Text className="text-[#888] text-xs mb-4">
        Tap a modifier once = next key only. Twice = stays on. Three times = off.
      </Text>

      <View className="flex-row gap-2 mb-2">
        <ModButton label="Ctrl" modState={mods.control} onPress={() => cycleMod("control")} />
        <ModButton label="Opt" modState={mods.option} onPress={() => cycleMod("option")} />
        <ModButton label="Cmd" modState={mods.command} onPress={() => cycleMod("command")} />
        <ModButton label="Shift" modState={mods.shift} onPress={() => cycleMod("shift")} />
        <ModButton label="Fn" modState={mods.fn} onPress={() => cycleMod("fn")} />
      </View>
      <View className="flex-row gap-2 mb-2">
        <NamedButton label="Esc" onPress={() => pressNamed("escape")} />
        <NamedButton label="Tab" onPress={() => pressNamed("tab")} />
        <NamedButton label="←" onPress={() => pressNamed("left")} />
        <NamedButton label="↓" onPress={() => pressNamed("down")} />
        <NamedButton label="↑" onPress={() => pressNamed("up")} />
        <NamedButton label="→" onPress={() => pressNamed("right")} />
        <NamedButton label="↵" onPress={() => pressNamed("return")} />
      </View>

      <Pressable onPress={unpair}>
        <Text className="text-[#888] text-[13px] mt-6 text-center">Unpair this Mac</Text>
      </Pressable>
    </SafeAreaView>
  );
}