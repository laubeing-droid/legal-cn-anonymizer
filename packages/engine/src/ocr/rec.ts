// CTC recognition over the PP-OCRv6 rec ONNX (ticket 16, the recognition half
// of the DB 检测+CRNN 识别 pair). The charset is the PaddleOCR upstream
// ppocrv6_dict.txt (18708 entries) hash-locked in models/manifest.json; the
// CTC layout is pinned empirically in this repo: classes 18710 = blank (index
// 0) + dict + space (last). Preprocessing: crop → resize height 48 width
// proportional → normalize (x/255 - 0.5) / 0.5 → batch with right zero-pad
// (post-normalization zeros, PaddleOCR padding 口径).
//
// Per-step top-2 decoding also records each emitted char's runner-up candidate
// — the "candidates" half of the correction evidence chain
// (ocr_correction{candidates,evidence,geometry}).

import { readFileSync } from "node:fs";
import sharp from "sharp";
import type * as OrtTypes from "onnxruntime-node";
import { loadOrt } from "../ner/inference.ts";

export const REC_HEIGHT = 48;
const REC_BATCH = 8;

export interface Charset {
  /** char for CTC class index (index 0 = blank, last = space). */
  byIndex: string[];
}

export function loadCharset(dictPath: string): Charset {
  const raw = readFileSync(dictPath, "utf8");
  const chars = raw
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.length > 0);
  // PaddleOCR CTCLabelDecode layout: ['blank', ...dict, ' ']
  return { byIndex: ["", ...chars, " "] };
}

export interface RecAlternative {
  char: string;
  prob: number;
}

export interface RecResult {
  text: string;
  /** Mean probability of the emitted (non-blank) steps. */
  score: number;
  /** For each emitted char: runner-up candidates at its emitting step. */
  alternatives: RecAlternative[][];
}

interface Step {
  best: number;
  bestProb: number;
  second: number;
  secondProb: number;
}

export async function runRec(
  session: OrtTypes.InferenceSession,
  crops: Uint8Array[],
  charset: Charset,
): Promise<RecResult[]> {
  const results: RecResult[] = [];
  for (let start = 0; start < crops.length; start += REC_BATCH) {
    const slice = crops.slice(start, start + REC_BATCH);
    results.push(...(await runRecBatch(session, slice, charset)));
  }
  return results;
}

async function runRecBatch(
  session: OrtTypes.InferenceSession,
  crops: Uint8Array[],
  charset: Charset,
): Promise<RecResult[]> {
  const metas = await Promise.all(
    crops.map(async (crop) => {
      const meta = await sharp(crop).metadata();
      if (meta.width === undefined || meta.height === undefined) {
        throw new Error("ocr_image_unreadable");
      }
      return meta;
    }),
  );
  const widths = crops.map((_, i) => {
    const m = metas[i]!;
    return Math.max(8, Math.min(4096, Math.round((REC_HEIGHT * m.width!) / m.height!)));
  });
  const maxWidth = Math.max(...widths);
  const inputs = new Float32Array(3 * REC_HEIGHT * maxWidth * crops.length);
  for (let b = 0; b < crops.length; b += 1) {
    const crop = crops[b]!;
    const tw = widths[b]!;
    const resized = await sharp(crop)
      .ensureAlpha()
      .resize(tw, REC_HEIGHT, { fit: "fill" })
      .raw()
      .toBuffer();
    for (let y = 0; y < REC_HEIGHT; y += 1) {
      for (let x = 0; x < tw; x += 1) {
        const i = (y * tw + x) * 4;
        for (let c = 0; c < 3; c += 1) {
          inputs[
            b * 3 * REC_HEIGHT * maxWidth +
              c * REC_HEIGHT * maxWidth +
              y * maxWidth +
              x
          ] = (resized[i + c]! / 255 - 0.5) / 0.5;
        }
      }
    }
    // Right-pad region stays post-normalization zero (PaddleOCR padding 口径).
  }
  const ort = await loadOrt();
  const out = await session.run({
    x: new ort.Tensor("float32", inputs, [crops.length, 3, REC_HEIGHT, maxWidth]),
  });
  const logits = out[session.outputNames[0]!]!;
  const [, timeSteps, classes] = logits.dims as [number, number, number];
  const data = logits.data as Float32Array;
  const results: RecResult[] = [];
  for (let b = 0; b < crops.length; b += 1) {
    const steps: Step[] = [];
    for (let t = 0; t < timeSteps; t += 1) {
      const base = (b * timeSteps + t) * classes;
      let best = 0;
      let bestProb = -1;
      let second = -1;
      let secondProb = -1;
      for (let c = 0; c < classes; c += 1) {
        const p = data[base + c]!;
        if (p > bestProb) {
          second = best;
          secondProb = bestProb;
          best = c;
          bestProb = p;
        } else if (p > secondProb) {
          second = c;
          secondProb = p;
        }
      }
      steps.push({ best, bestProb, second, secondProb });
    }
    // CTC collapse: remove blanks and consecutive duplicates.
    const chars: string[] = [];
    const probs: number[] = [];
    const alternatives: RecAlternative[][] = [];
    let last = -1;
    for (const step of steps) {
      if (step.best === 0 || step.best === last) {
        last = step.best;
        continue;
      }
      last = step.best;
      chars.push(charset.byIndex[step.best] ?? "");
      probs.push(step.bestProb);
      const alts: RecAlternative[] = [];
      if (step.second > 0 && step.second !== step.best) {
        alts.push({ char: charset.byIndex[step.second] ?? "", prob: step.secondProb });
      }
      alternatives.push(alts);
    }
    const score =
      probs.length > 0
        ? probs.reduce((a, b) => a + b, 0) / probs.length
        : 0;
    results.push({ text: chars.join(""), score, alternatives });
  }
  return results;
}
