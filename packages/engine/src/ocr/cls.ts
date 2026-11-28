// Angle classifier over the PP-OCR cls ONNX (ticket 16): decides whether a
// detected text-line crop needs a 180° flip before recognition. Preprocessing
// pinned empirically: resize the crop to height 48 (width scaled, clamped to
// 192, right-padded white), normalize (x/255 - 0.5) / 0.5; output [N,2] with
// index 1 = 180°. Flip decision at the PP-OCR default threshold 0.9.

import sharp from "sharp";
import type * as OrtTypes from "onnxruntime-node";
import { loadOrt } from "../ner/inference.ts";

export const CLS_HEIGHT = 48;
export const CLS_WIDTH = 192;
export const CLS_FLIP_THRESHOLD = 0.9;

export interface ClsResult {
  /** true = the crop is upside down; the caller rotates it 180° and re-runs. */
  flip: boolean;
  /** Probability of the 180° class. */
  score: number;
}

export async function runCls(
  session: OrtTypes.InferenceSession,
  input: Uint8Array,
): Promise<ClsResult> {
  const meta = await sharp(input).metadata();
  const w = meta.width;
  const h = meta.height;
  if (w === undefined || h === undefined) throw new Error("ocr_image_unreadable");
  const tw = Math.max(1, Math.min(CLS_WIDTH, Math.round((w * CLS_HEIGHT) / h)));
  const resized = await sharp(input)
    .ensureAlpha()
    .resize(tw, CLS_HEIGHT, { fit: "fill" })
    .raw()
    .toBuffer();
  const chw = new Float32Array(3 * CLS_HEIGHT * CLS_WIDTH);
  // Right-pad with white (255 → +1 after normalization), PP-OCR cls 口径.
  chw.fill(1);
  for (let y = 0; y < CLS_HEIGHT; y += 1) {
    for (let x = 0; x < tw; x += 1) {
      const i = (y * tw + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        chw[c * CLS_HEIGHT * CLS_WIDTH + y * CLS_WIDTH + x] =
          (resized[i + c]! / 255 - 0.5) / 0.5;
      }
    }
  }
  const ort = await loadOrt();
  const out = await session.run({ x: new ort.Tensor("float32", chw, [1, 3, CLS_HEIGHT, CLS_WIDTH]) });
  const probs = out[session.outputNames[0]!]!.data as Float32Array;
  return { flip: probs[1]! > CLS_FLIP_THRESHOLD, score: probs[1]! };
}

/** 180° pixel rotation (used when the classifier says flip). */
export async function rotate180(input: Uint8Array): Promise<Uint8Array> {
  return sharp(input).rotate(180).png().toBuffer();
}
