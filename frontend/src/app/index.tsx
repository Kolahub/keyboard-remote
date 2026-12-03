import * as SecureStore from "expo-secure-store";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import PairScanner, { type Pairing } from "../components/PairScanner";
import { encryptMessage } from "../lib/crypto";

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

  // Every command is encrypted with the key from the QR code before sending
  const send = (obj: object) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === 1 && pairing) {
      ws.send(JSON.stringify(encryptMessage(pairing.k, obj)));
    }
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

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: "#111" }}>
      <Text className="text-white text-base mb-3">
        {connected
          ? "🟢 Mac connected"
          : relayUp
          ? "🟡 Relay reached, waiting for Mac..."
          : "🔴 Can't reach relay"}
      </Text>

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