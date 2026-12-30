// Signature redaction compose (ticket 18, ledger A5 "视觉：手写签名"): detect
// the handwritten signatures → burn each signature box with the ticket-9
// pixel masker. The signature is a handwriting biometric surface — the
// painted boxes are irreversible at type level (same declaration as the face
// redaction and the image writeback), recorded per signature with geometry.
//
// The signature switch stays caller-side (no implicit pass) — this compose
// runs only when the caller enables signature redaction.

import { createHash } from "node:crypto";
import { scrubImageBuffer, type ImageMaskShape } from "../writeback/image.ts";
import {
  SIGNATURE_DETECT_DEFAULTS,
  type SignatureDetectOptions,
  type SignatureSession,
} from "./detect.ts";

export interface SignatureRedactOptions {
  /** Mask color "#RRGGBB" (ticket-9 口径). Default black. */
  color?: string;
  /** Mask shape over the detected box (ticket-9 shapes). Default rect —
   *  full box coverage; ellipse is opt-in. */
  shape?: ImageMaskShape;
  /** Detection stage options (thresholds, area guard). */
  detect?: Partial<SignatureDetectOptions>;
}

export interface SignatureRedactSpan {
  box: { x0: number; y0: number; x1: number; y1: number };
  score: number;
  /** Pixel-plane declaration: burned into pixels, no restore channel. */
  reversible: false;
}

export interface SignatureRedactReceipt {
  schemaVersion: "signature-redaction-receipt-v1";
  variant: "yolos-tiny";
  modelOrigin: SignatureSession["modelOrigin"];
  detect: {
    width: number;
    height: number;
    scoreThreshold: number;
    nmsThreshold: number;
    areaRatioMax: number;
  };
  counts: {
    signaturesDetected: number;
    signaturesMasked: number;
    pixelsMasked: number;
  };
  spans: SignatureRedactSpan[];
  /** SHA256 of the masked image output (input SHA256 when nothing masked —
   *  the bytes pass through untouched, no re-encode). */
  outputSha256: string;
}

export interface SignatureRedactResult {
  image: Uint8Array;
  receipt: SignatureRedactReceipt;
}

/** Full signature chain for one image: detect → pixel masks. */
export async function scrubImageSignatures(
  session: SignatureSession,
  input: Uint8Array,
  options: SignatureRedactOptions = {},
): Promise<SignatureRedactResult> {
  const detect = { ...SIGNATURE_DETECT_DEFAULTS, ...options.detect };
  const result = await session.detect(input, detect);
  const inputSha256 = createHash("sha256").update(input).digest("hex");

  const spans: SignatureRedactSpan[] = result.signatures.map((sig) => ({
    box: { x0: sig.x0, y0: sig.y0, x1: sig.x1, y1: sig.y1 },
    score: sig.score,
    reversible: false,
  }));

  const detectMeta = {
    width: result.width,
    height: result.height,
    scoreThreshold: detect.scoreThreshold,
    nmsThreshold: detect.nmsThreshold,
    areaRatioMax: detect.areaRatioMax,
  };

  if (spans.length === 0) {
    return {
      image: input,
      receipt: {
        schemaVersion: "signature-redaction-receipt-v1",
        variant: "yolos-tiny",
        modelOrigin: session.modelOrigin,
        detect: detectMeta,
        counts: { signaturesDetected: 0, signaturesMasked: 0, pixelsMasked: 0 },
        spans,
        outputSha256: inputSha256,
      },
    };
  }

  const writeback = await scrubImageBuffer(
    input,
    result.signatures.map((sig) => ({
      x: sig.x0,
      y: sig.y0,
      width: sig.x1 - sig.x0,
      height: sig.y1 - sig.y0,
      shape: options.shape ?? "rect",
    })),
    { color: options.color },
  );

  return {
    image: writeback.image,
    receipt: {
      schemaVersion: "signature-redaction-receipt-v1",
      variant: "yolos-tiny",
      modelOrigin: session.modelOrigin,
      detect: detectMeta,
      counts: {
        signaturesDetected: result.signatures.length,
        signaturesMasked: spans.length,
        pixelsMasked: writeback.writeback.maskedPixels,
      },
      spans,
      outputSha256: createHash("sha256").update(writeback.image).digest("hex"),
    },
  };
}
