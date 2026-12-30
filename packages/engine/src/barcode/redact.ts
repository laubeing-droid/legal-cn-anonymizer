// Barcode redaction compose (ticket 20, ledger A7 "视觉：二维码/条码"; the
// qr_code category slot): the detected symbol hulls feed the ticket-9 pixel
// masker —
// each symbol's bbox (corner hull, outward-rounded, plus the default 2px
// safety margin against the reader's measured position slop — a single
// surviving scanline still decodes a 1D code) is burned solid so the symbol
// can no longer decode. The kill is verified by an actual decode attempt on
// the masked output in the acceptance suite, never assumed.
//
// Pixel-plane declaration: burned into pixels, no restore channel (same
// type-level irreversibility as the face/signature/seal/image compose). The
// barcode switch stays caller-side (ledger: qr_code 默认关) — no implicit pass.
//
// Payload privacy: the receipt carries format + geometry only. The decoded
// payload never enters the receipt — it is the PII surface itself (a QR can
// encode an ID number) and the receipt travels with the sanitized
// deliverable (engine receipt rule: never the original surface). Callers see
// the payload only through detectBarcodes, in-process.
//
// Fail-closed: unreadable image → named barcode_image_unreadable; a
// container the masker cannot encode (anything but JPG/PNG, ticket-9 口径)
// with symbols on it → named image_unsupported_format from the writeback —
// never a silent skip of a found symbol. No symbols found → byte-identical
// passthrough (no re-encode).

import { createHash } from "node:crypto";
import { scrubImageBuffer } from "../writeback/image.ts";
import {
  BARCODE_DETECT_DEFAULTS,
  detectBarcodes,
  type BarcodeBbox,
  type BarcodeDetectOptions,
} from "./detect.ts";

export interface BarcodeRedactOptions {
  /** Mask color "#RRGGBB" (ticket-9 口径). Default black. */
  color?: string;
  /** Pixels burned beyond the symbol hull on every side. Default 2 —
   *  measured slop: zxing's position can under-report a linear symbol's
   *  extent by ~1-2px, and ONE surviving scanline still decodes a full 1D
   *  payload (empirically caught on Code128, ticket-20 suite). */
  margin?: number;
  /** JPEG output quality (0-100, ticket-9 口径 85); PNG has no such knob. */
  jpegQuality?: number;
  /** Detection stage options (recall knobs, symbology filter). */
  detect?: Partial<BarcodeDetectOptions>;
}

/** Default burn margin beyond the reported symbol hull (see the empirical
 *  note on BarcodeRedactOptions.margin). */
export const BARCODE_REDACT_DEFAULT_MARGIN = 2;

export interface BarcodeRedactSpan {
  kind: "symbol";
  format: string;
  bbox: BarcodeBbox;
  rotation: number;
  isInverted: boolean;
  /** Pixel-plane declaration: burned into pixels, no restore channel. */
  reversible: false;
  // No payload field — the decoded text never enters the receipt.
}

export interface BarcodeRedactReceipt {
  schemaVersion: "barcode-redaction-receipt-v1";
  detect: {
    width: number;
    height: number;
    tryHarder: boolean;
    tryRotate: boolean;
    tryInvert: boolean;
    /** Symbology filter actually applied (null = all formats). */
    formats: BarcodeDetectOptions["formats"] | null;
  };
  counts: {
    symbolsDetected: number;
    symbolsMasked: number;
    pixelsMasked: number;
  };
  spans: BarcodeRedactSpan[];
  /** SHA256 of the masked image output (input SHA256 when nothing found —
   *  the bytes pass through untouched, no re-encode). */
  outputSha256: string;
}

export interface BarcodeRedactResult {
  image: Uint8Array;
  receipt: BarcodeRedactReceipt;
}

/** Full barcode chain for one image: detect → burn each symbol hull. */
export async function scrubImageBarcodes(
  input: Uint8Array,
  options: BarcodeRedactOptions = {},
): Promise<BarcodeRedactResult> {
  const detect = { ...BARCODE_DETECT_DEFAULTS, ...options.detect };
  const result = await detectBarcodes(input, detect);

  const spans: BarcodeRedactSpan[] = result.symbols.map((symbol) => ({
    kind: "symbol",
    format: symbol.format,
    bbox: symbol.bbox,
    rotation: symbol.rotation,
    isInverted: symbol.isInverted,
    reversible: false,
  }));

  if (spans.length === 0) {
    return {
      image: input,
      receipt: {
        schemaVersion: "barcode-redaction-receipt-v1",
        detect: {
          width: result.width,
          height: result.height,
          tryHarder: detect.tryHarder,
          tryRotate: detect.tryRotate,
          tryInvert: detect.tryInvert,
          formats: detect.formats ?? null,
        },
        counts: { symbolsDetected: 0, symbolsMasked: 0, pixelsMasked: 0 },
        spans,
        outputSha256: createHash("sha256").update(input).digest("hex"),
      },
    };
  }

  const margin = options.margin ?? BARCODE_REDACT_DEFAULT_MARGIN;
  const writeback = await scrubImageBuffer(
    input,
    result.symbols.map((symbol) => ({
      x: symbol.bbox.x0 - margin,
      y: symbol.bbox.y0 - margin,
      width: symbol.bbox.x1 - symbol.bbox.x0 + 2 * margin,
      height: symbol.bbox.y1 - symbol.bbox.y0 + 2 * margin,
      shape: "rect" as const,
    })),
    { color: options.color, ...(options.jpegQuality !== undefined ? { jpegQuality: options.jpegQuality } : {}) },
  );

  return {
    image: writeback.image,
    receipt: {
      schemaVersion: "barcode-redaction-receipt-v1",
      detect: {
        width: result.width,
        height: result.height,
        tryHarder: detect.tryHarder,
        tryRotate: detect.tryRotate,
        tryInvert: detect.tryInvert,
        formats: detect.formats ?? null,
      },
      counts: {
        symbolsDetected: result.symbols.length,
        symbolsMasked: spans.length,
        pixelsMasked: writeback.writeback.maskedPixels,
      },
      spans,
      outputSha256: createHash("sha256").update(writeback.image).digest("hex"),
    },
  };
}
