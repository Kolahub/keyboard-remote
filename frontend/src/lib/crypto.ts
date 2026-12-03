import * as Crypto from "expo-crypto";
import nacl from "tweetnacl";

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

let lastTs = 0;

export function encryptMessage(keyB64: string, payload: object) {
  const key = fromB64(keyB64);
  const nonce = Crypto.getRandomBytes(nacl.secretbox.nonceLength);

  // Strictly increasing timestamp, used by the Mac to reject replays
  const ts = Math.max(Date.now(), lastTs + 1);
  lastTs = ts;

  const plain = new TextEncoder().encode(JSON.stringify({ ...payload, ts }));
  const box = nacl.secretbox(plain, nonce, key);
  return { type: "enc", n: toB64(nonce), c: toB64(box) };
}