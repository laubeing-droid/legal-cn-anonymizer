// Barcode/QR detection (ticket 20, ledger A7 "视觉：二维码/条码"): zxing-wasm
// 3.1.8 — the npm name pinned by the ticket (`zxing-cpp` does not exist on
// npm; verified at install) — the WASM binding of the Apache-2.0 zxing-cpp
// library (JS wrapper MIT). Pure-library module: no model asset, no session,
// no download; the wasm instantiates in-process on first call.
//
// Recall-first defaults (tryHarder/tryRotate/tryInvert all on): a missed
// symbol is a leaked payload, so the redaction path favors recall over scan
// time — every knob only widens the search, never narrows it.
//
// Payload privacy: the decoded text is returned here for caller-side
// decisions (review-loop display, category routing) but never enters the
// redaction receipt — the payload is itself a PII surface (a QR can encode
// an ID number) and receipts travel with the sanitized deliverable (engine
// receipt rule: never the original surface).
//
// The barcode switch stays caller-side (ledger: qr_code 默认关) — this module
// never runs implicitly; no pass-through gate.

import sharp from "sharp";
import { localWasm } from "./local-wasm.ts";
import { prepareZXingModule, readBarcodes, ZXING_WASM_SHA256 } from "zxing-wasm/reader";
import type { ReadInputBarcodeFormat } from "zxing-wasm/reader";

// Give the reader its verified npm payload directly. Its default loader may
// try fetch(file://...) or a CDN when run inside an embedding host.
let prepared = false;
function prepareLocalReader(): void {
  if (prepared) return;
  prepareZXingModule({ overrides: { wasmBinary: localWasm("reader", ZXING_WASM_SHA256) } });
  prepared = true;
}

export interface BarcodePoint {
  x: number;
  y: number;
}

/** The symbol's four corners in image pixels (zxing position, unchanged). */
export interface BarcodePosition {
  topLeft: BarcodePoint;
  topRight: BarcodePoint;
  bottomLeft: BarcodePoint;
  bottomRight: BarcodePoint;
}

/** Axis-aligned hull over the four corners, rounded outward so a mask over
 *  the bbox always covers the whole symbol. */
export interface BarcodeBbox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface BarcodeSymbol {
  /** zxing symbology name ("QRCode", "Code128", "DataMatrix", ...). */
  format: string;
  /** Decoded payload rendered as text. PII surface — never logged, never
   *  receipted (see header). */
  text: string;
  bbox: BarcodeBbox;
  position: BarcodePosition;
  /** Rotation of the symbol in degrees as reported by the reader. */
  rotation: number;
  /** Symbol read with reversed reflectance (white-on-black print). */
  isInverted: boolean;
}

export interface BarcodeDetectOptions {
  /** Restrict the searched symbologies (zxing format names, e.g. "QRCode",
   *  "Code128"). Default: all readable formats. */
  formats?: readonly ReadInputBarcodeFormat[];
  tryHarder: boolean;
  tryRotate: boolean;
  tryInvert: boolean;
}

export const BARCODE_DETECT_DEFAULTS: BarcodeDetectOptions = {
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
};

export interface BarcodeDetectResult {
  width: number;
  height: number;
  symbols: BarcodeSymbol[];
  timings: { decodeMs: number };
}

function hullOf(position: BarcodePosition): BarcodeBbox {
  const xs = [position.topLeft.x, position.topRight.x, position.bottomRight.x, position.bottomLeft.x];
  const ys = [position.topLeft.y, position.topRight.y, position.bottomRight.y, position.bottomLeft.y];
  return {
    x0: Math.floor(Math.min(...xs)),
    y0: Math.floor(Math.min(...ys)),
    x1: Math.ceil(Math.max(...xs)),
    y1: Math.ceil(Math.max(...ys)),
  };
}

/** Detect QR / 1D / 2D barcodes in one image (raw file bytes; the reader
 *  decodes PNG/JPEG/GIF/TIFF/WebP containers itself). */
export async function detectBarcodes(
  input: Uint8Array,
  options: Partial<BarcodeDetectOptions> = {},
): Promise<BarcodeDetectResult> {
  const opts = { ...BARCODE_DETECT_DEFAULTS, ...options };
  const decodeStart = performance.now();
  let width = 0;
  let height = 0;
  try {
    const meta = await sharp(input).metadata();
    width = meta.width ?? 0;
    height = meta.height ?? 0;
  } catch {
    throw new Error("barcode_image_unreadable");
  }
  if (width === 0 || height === 0) {
    throw new Error("barcode_image_unreadable");
  }

  prepareLocalReader();
  const found = await readBarcodes(input, {
    ...(opts.formats !== undefined ? { formats: [...opts.formats] } : {}),
    tryHarder: opts.tryHarder,
    tryRotate: opts.tryRotate,
    tryInvert: opts.tryInvert,
  });

  const symbols: BarcodeSymbol[] = found.map((r) => {
    const position: BarcodePosition = {
      topLeft: { x: r.position.topLeft.x, y: r.position.topLeft.y },
      topRight: { x: r.position.topRight.x, y: r.position.topRight.y },
      bottomLeft: { x: r.position.bottomLeft.x, y: r.position.bottomLeft.y },
      bottomRight: { x: r.position.bottomRight.x, y: r.position.bottomRight.y },
    };
    return {
      format: r.format,
      text: r.text,
      bbox: hullOf(position),
      position,
      rotation: r.rotation,
      isInverted: r.isInverted,
    };
  });

  return {
    width,
    height,
    symbols,
    timings: { decodeMs: performance.now() - decodeStart },
  };
}
