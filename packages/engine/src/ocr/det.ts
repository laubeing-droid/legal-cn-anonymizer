// DB text detection over the PP-OCRv6 det ONNX (ticket 16, 台账 A8; the
// detection half of the zero-trust vendor's DB 检测+CRNN 识别 pair, mechanism
// transcribed from the public Apache PP-OCR pipeline — no vendor code).
//
// Preprocessing constants are pinned empirically in this repo against the
// in-repo model: RGB normalize (mean 0.485/0.456/0.406, std 0.229/0.224/0.225),
// resize so the short side reaches 736 (limit_type=min) capped at max side
// 1280, pad to /32 multiples. Postprocess = the DB form: binarize the prob map
// at 0.3, connected components (8-conn union-find), per-component axis-aligned
// box with mean-prob score (box_thresh 0.5), unclip expansion
// (offset = unclip_ratio * area / perimeter), map back to original pixels.
//
// Rotated text lines: V1 keeps the axis-aligned component box (legal scans are
// predominantly horizontal); the receipt is honest that geometry is
// axis-aligned. A de-skew/rotated-box pass is a later perceptual-wave item.

import sharp from "sharp";
import type * as OrtTypes from "onnxruntime-node";
import { loadOrt } from "../ner/inference.ts";

export interface PixelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface DetBox extends PixelBox {
  /** Mean prob inside the box (box score, DBPostProcess.box_score_fast 口径). */
  score: number;
}

export interface DetOptions {
  minSideLen: number;
  maxSideLen: number;
  /** Prob-map binarization threshold. */
  thresh: number;
  /** Component mean-prob gate. */
  boxThresh: number;
  unclipRatio: number;
  maxCandidates: number;
}

export const DET_DEFAULTS: DetOptions = {
  minSideLen: 736,
  maxSideLen: 1280,
  thresh: 0.3,
  boxThresh: 0.5,
  unclipRatio: 1.5,
  maxCandidates: 1000,
};

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];

export interface DetResult {
  boxes: DetBox[];
  width: number;
  height: number;
}

function nextMul32(v: number): number {
  return v % 32 === 0 ? v : 32 * (Math.floor(v / 32) + 1);
}

export async function runDet(
  session: OrtTypes.InferenceSession,
  input: Uint8Array,
  options: Partial<DetOptions> = {},
): Promise<DetResult> {
  const opts = { ...DET_DEFAULTS, ...options };
  const meta = await sharp(input).metadata();
  const width = meta.width;
  const height = meta.height;
  if (width === undefined || height === undefined) {
    throw new Error("ocr_image_unreadable");
  }
  // limit_type=min: scale up so the short side reaches minSideLen, then cap
  // the long side at maxSideLen (empirical time/quality balance for scans).
  let scale = opts.minSideLen / Math.min(width, height);
  if (scale * Math.max(width, height) > opts.maxSideLen) {
    scale = opts.maxSideLen / Math.max(width, height);
  }
  const rw = Math.max(32, nextMul32(Math.round(width * scale)));
  const rh = Math.max(32, nextMul32(Math.round(height * scale)));

  const resized = await sharp(input)
    .ensureAlpha()
    .resize(rw, rh, { fit: "fill" })
    .raw()
    .toBuffer();
  const chw = new Float32Array(3 * rw * rh);
  for (let y = 0; y < rh; y += 1) {
    for (let x = 0; x < rw; x += 1) {
      const i = (y * rw + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        chw[c * rw * rh + y * rw + x] =
          (resized[i + c]! / 255 - DET_MEAN[c]!) / DET_STD[c]!;
      }
    }
  }
  const ort = await loadOrt();
  const out = await session.run({ x: new ort.Tensor("float32", chw, [1, 3, rh, rw]) });
  const outputName = session.outputNames[0]!;
  const prob = out[outputName]!;
  const [, , pmH, pmW] = prob.dims as [number, number, number, number];
  const data = prob.data as Float32Array;

  // DB postprocess: threshold + 8-connected components (union-find).
  const n = pmH * pmW;
  const bin = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) bin[i] = data[i]! > opts.thresh ? 1 : 0;
  const parent = new Int32Array(n).fill(-1);
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]!]!;
      a = parent[a]!;
    }
    return a;
  };
  for (let y = 0; y < pmH; y += 1) {
    const rowBase = y * pmW;
    for (let x = 0; x < pmW; x += 1) {
      const i = rowBase + x;
      if (!bin[i]) continue;
      if (parent[i] === -1) parent[i] = i;
      const minX = Math.max(0, x - 1);
      const maxX = Math.min(pmW - 1, x + 1);
      const minY = Math.max(0, y - 1);
      const maxY = Math.min(pmH - 1, y + 1);
      for (let ny = minY; ny <= maxY; ny += 1) {
        for (let nx = minX; nx <= maxX; nx += 1) {
          if (ny === y && nx === x) continue;
          const j = ny * pmW + nx;
          if (!bin[j]) continue;
          if (parent[j] === -1) parent[j] = j;
          const ri = find(i);
          const rj = find(j);
          if (ri !== rj) parent[rj] = ri;
        }
      }
    }
  }

  interface Component {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    n: number;
    sum: number;
  }
  const comps = new Map<number, Component>();
  for (let y = 0; y < pmH; y += 1) {
    for (let x = 0; x < pmW; x += 1) {
      const i = y * pmW + x;
      if (!bin[i]) continue;
      const root = find(i);
      let c = comps.get(root);
      if (c === undefined) {
        c = { minX: x, maxX: x, minY: y, maxY: y, n: 0, sum: 0 };
        comps.set(root, c);
      }
      if (x < c.minX) c.minX = x;
      if (x > c.maxX) c.maxX = x;
      if (y < c.minY) c.minY = y;
      if (y > c.maxY) c.maxY = y;
      c.n += 1;
      c.sum += data[i]!;
    }
  }

  const sx = width / rw;
  const sy = height / rh;
  const boxes: DetBox[] = [];
  const candidates: Array<{ box: DetBox; area: number }> = [];
  for (const c of comps.values()) {
    const w = c.maxX - c.minX + 1;
    const h = c.maxY - c.minY + 1;
    if (w < 3 || h < 3) continue;
    const score = c.sum / c.n;
    if (score < opts.boxThresh) continue;
    // unclip: offset = unclip_ratio * area / perimeter (rect form).
    const d = Math.max(2, (opts.unclipRatio * w * h) / (2 * (w + h)));
    const x0 = Math.max(0, Math.round((c.minX - d) * sx));
    const y0 = Math.max(0, Math.round((c.minY - d) * sy));
    const x1 = Math.min(width, Math.round((c.maxX + 1 + d) * sx));
    const y1 = Math.min(height, Math.round((c.maxY + 1 + d) * sy));
    if (x1 - x0 < 3 || y1 - y0 < 3) continue;
    candidates.push({ box: { x0, y0, x1, y1, score }, area: (x1 - x0) * (y1 - y0) });
  }
  candidates.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
  for (const c of candidates) {
    if (boxes.length >= opts.maxCandidates) break;
    boxes.push(c.box);
  }
  return { boxes, width, height };
}
