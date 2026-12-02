import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

export type Pairing = { r: string; s: string; k: string };

function parsePairing(data: string): Pairing | null {
  try {
    const p = JSON.parse(data);
    if (typeof p.r === "string" && p.r.startsWith("ws") &&
        typeof p.s === "string" && typeof p.k === "string") return p;
  } catch {}
  return null;
}

export default function PairScanner({ onPaired }: { onPaired: (p: Pairing) => void }) {
  const [permission, requestPermission] = useCameraPermissions();
  const handled = useRef(false);

  if (!permission) return <View style={styles.center} />;

  if (!permission.granted) {
    return (
      <View style={styles.center}>
        <Text style={styles.text}>The camera is needed to scan the pairing code on your Mac.</Text>
        <Pressable style={styles.button} onPress={requestPermission}>
          <Text style={styles.buttonText}>Allow camera</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      <CameraView
        style={styles.fill}
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={({ data }) => {
          if (handled.current) return;
          const p = parsePairing(data);
          if (p) {
            handled.current = true;
            onPaired(p);
          }
        }}
      />
      <Text style={styles.overlay}>Point at the code in your Mac's terminal</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#000" },
  center: { flex: 1, backgroundColor: "#111", alignItems: "center", justifyContent: "center", padding: 24, gap: 16 },
  text: { color: "#fff", fontSize: 16, textAlign: "center" },
  button: { backgroundColor: "#2563eb", paddingVertical: 12, paddingHorizontal: 20, borderRadius: 8 },
  buttonText: { color: "#fff", fontWeight: "600", fontSize: 16 },
  overlay: {
    position: "absolute", bottom: 60, alignSelf: "center", color: "#fff",
    backgroundColor: "rgba(0,0,0,0.6)", paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8,
  },
});