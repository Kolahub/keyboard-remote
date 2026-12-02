import * as SecureStore from "expo-secure-store";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import PairScanner, { type Pairing } from "../components/PairScanner";

const STORE_KEY = "pairing";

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

export default function Index() {
  const wsRef = useRef<WebSocket | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [relayUp, setRelayUp] = useState(false);
  const [connected, setConnected] = useState(false);
  const [mods, setMods] = useState<Record<ModName, ModState>>({
    command: "off", control: "off", option: "off", shift: "off", fn: "off",
  });

  // Load saved pairing on startup
  useEffect(() => {
    SecureStore.getItemAsync(STORE_KEY)
      .then((v) => { if (v) setPairing(JSON.parse(v)); })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  // Connect to the relay whenever we have a pairing; reconnect if it drops
  useEffect(() => {
    if (!pairing) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      const ws = new WebSocket(pairing.r);
      wsRef.current = ws;
      ws.onopen = () =>
        ws.send(JSON.stringify({ type: "join", session: pairing.s, role: "phone" }));
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === "joined") setRelayUp(true);
          if (msg.type === "peer_connected") setConnected(true);
          if (msg.type === "peer_disconnected") setConnected(false);
        } catch {}
      };
      ws.onclose = () => {
        setRelayUp(false);
        setConnected(false);
        if (!closed) timer = setTimeout(connect, 1500);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [pairing]);

  const onPaired = (p: Pairing) => {
    setPairing(p);
    SecureStore.setItemAsync(STORE_KEY, JSON.stringify(p)).catch(() => {});
  };

  const unpair = () => {
    SecureStore.deleteItemAsync(STORE_KEY).catch(() => {});
    setPairing(null);
  };

  const send = (obj: object) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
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

  const ModButton = ({ name, label }: { name: ModName; label: string }) => (
    <Pressable
      onPress={() => cycleMod(name)}
      style={[styles.key, mods[name] === "once" && styles.once, mods[name] === "locked" && styles.locked]}
    >
      <Text style={styles.keyText}>{label}</Text>
    </Pressable>
  );

  const NamedButton = ({ name, label }: { name: string; label: string }) => (
    <Pressable onPress={() => pressNamed(name)} style={styles.key}>
      <Text style={styles.keyText}>{label}</Text>
    </Pressable>
  );

  return (
    <SafeAreaView style={styles.screen}>
      <Text style={styles.status}>
        {connected
          ? "🟢 Mac connected"
          : relayUp
          ? "🟡 Relay reached, waiting for Mac..."
          : "🔴 Can't reach relay"}
      </Text>

      <TextInput
        style={styles.input}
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

      <Text style={styles.hint}>
        Tap a modifier once = next key only. Twice = stays on. Three times = off.
      </Text>

      <View style={styles.row}>
        <ModButton name="control" label="Ctrl" />
        <ModButton name="option" label="Opt" />
        <ModButton name="command" label="Cmd" />
        <ModButton name="shift" label="Shift" />
        <ModButton name="fn" label="Fn" />
      </View>
      <View style={styles.row}>
        <NamedButton name="escape" label="Esc" />
        <NamedButton name="tab" label="Tab" />
        <NamedButton name="left" label="←" />
        <NamedButton name="down" label="↓" />
        <NamedButton name="up" label="↑" />
        <NamedButton name="right" label="→" />
        <NamedButton name="return" label="↵" />
      </View>

      <Pressable onPress={unpair}>
        <Text style={styles.link}>Unpair this Mac</Text>
      </Pressable>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#111", padding: 16 },
  status: { color: "#fff", fontSize: 16, marginBottom: 12 },
  input: {
    backgroundColor: "#222", color: "#fff", borderRadius: 10,
    padding: 14, fontSize: 18, marginBottom: 12,
  },
  hint: { color: "#888", fontSize: 12, marginBottom: 16 },
  row: { flexDirection: "row", gap: 8, marginBottom: 8 },
  key: {
    flex: 1, backgroundColor: "#2b2b2b", borderRadius: 8,
    paddingVertical: 14, alignItems: "center",
  },
  once: { backgroundColor: "#2563eb" },
  locked: { backgroundColor: "#16a34a" },
  keyText: { color: "#fff", fontSize: 15, fontWeight: "600" },
  link: { color: "#888", fontSize: 13, marginTop: 24, textAlign: "center" },
});