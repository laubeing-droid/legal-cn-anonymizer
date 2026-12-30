import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Resolve the exact payload installed by npm. No CDN or fetch(file://) fallback.
export function localWasm(kind: "reader" | "writer", expected: string): ArrayBuffer {
  const path = new URL(import.meta.resolve(`zxing-wasm/${kind}/zxing_${kind}.wasm`));
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== expected) {
    throw new Error("barcode_wasm_integrity_failed");
  }
  return Uint8Array.from(bytes).buffer;
}
