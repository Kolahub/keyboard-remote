import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef } from "react";
import { Pressable, Text, View } from "react-native";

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

  if (!permission) return <View className="flex-1 bg-[#111]" />;

  if (!permission.granted) {
    return (
      <View className="flex-1 bg-[#111] items-center justify-center p-6 gap-4">
        <Text className="text-white text-base text-center">
          The camera is needed to scan the pairing code on your Mac.
        </Text>
        <Pressable className="bg-blue-600 py-3 px-5 rounded-lg" onPress={requestPermission}>
          <Text className="text-white font-semibold text-base">Allow camera</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-black">
      <CameraView
        style={{ flex: 1 }}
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
      <Text className="absolute bottom-[60px] self-center text-white bg-black/60 py-2 px-[14px] rounded-lg">
        Point at the code in your Mac's terminal
      </Text>
    </View>
  );
}