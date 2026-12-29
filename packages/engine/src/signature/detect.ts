// Handwritten-signature detection over the comparison-winner YOLOS-tiny ONNX
// (ticket 18, ledger A5 "视觉：手写签名"; upstream = HF
// mdefrance/yolos-tiny-signature-detection @ b788cf7, Apache-2.0, base
// hustvl/yolos-tiny). No vendor code.
//
// Inference contract (manifest "signature" note, verified in the ticket-18
// comparison run and in this repo's tests):
//   input  = RGB source stretched to 640x640 (fit fill, aspect NOT kept),
//            /255, ImageNet mean/std, CHW float32;
//   output = logits [1,100,2] (softmax, col 0 = signature, col 1 = no-object)
//            + pred_boxes [1,100,4] cxcywh normalized;
//   box    = xyxy in original pixels via the stretch mapping;
//   gates  = score threshold (0.5 = comparison operating plateau), per-class
//            NMS IoU 0.5, box area ≤ 25% of the canvas (whole-page
//            trans-print guard, parity with the comparison harness).
// Fixed 640x640 input — any source size is mapped by the stretch transform.

import sharp from "sharp";
import type * as OrtTypes from "onnxruntime-node";
import { loadOrt } from "../ner/inference.ts";
import {
  resolveSignatureModel,
  SignatureModelUnavailableError,
  type SignatureModelSource,
} from "./models.ts";

export { SignatureModelUnavailableError };

/** Detected handwritten signature: box in original-image pixels. */
export interface SignatureBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  score: number;
}

export interface SignatureDetectOptions {
  /** Detection score gate (comparison operating point; manifest note). */
  scoreThreshold: number;
  /** NMS IoU suppression threshold (comparison parity value). */
  nmsThreshold: number;
  /** Max box area as a fraction of the canvas (trans-print guard). */
  areaRatioMax: number;
}

export const SIGNATURE_DETECT_DEFAULTS: SignatureDetectOptions = {
  scoreThreshold: 0.5,
  nmsThreshold: 0.5,
  areaRatioMax: 0.25,
};

const INPUT_SIZE = 640;

export interface SignatureDetectResult {
  width: number;
  height: number;
  signatures: SignatureBox[];
  timings: { decodeMs: number; inferMs: number };
}

export class SignatureSession {
  private readonly source: SignatureModelSource;
  private readonly session: OrtTypes.InferenceSession;

  private constructor(source: SignatureModelSource, session: OrtTypes.InferenceSession) {
    this.source = source;
    this.session = session;
  }

  static async create(options: { modelsDir?: string } = {}): Promise<SignatureSession> {
    const source = await resolveSignatureModel(options);
    const ort = await loadOrt();
    const session = await ort.InferenceSession.create(source.files.model, { intraOpNumThreads: 1, interOpNumThreads: 1 });
    return new SignatureSession(source, session);
  }

  get modelOrigin(): SignatureModelSource["origin"] {
    return this.source.origin;
  }

  /** Detect handwritten signatures in one image. Boxes in original pixels. */
  async detect(
    input: Uint8Array,
    options: Partial<SignatureDetectOptions> = {},
  ): Promise<SignatureDetectResult> {
    const opts = { ...SIGNATURE_DETECT_DEFAULTS, ...options };
    const decodeStart = performance.now();
    const meta = await sharp(input).metadata();
    const width = meta.width;
    const height = meta.height;
    if (width === undefined || height === undefined) {
      throw new Error("signature_image_unreadable");
    }
    if (meta.depth !== undefined && meta.depth !== "uchar") {
      throw new Error(`signature_image_unsupported_depth:${String(meta.depth)}`);
    }

    const { data, info } = await sharp(input)
      .removeAlpha()
      .toColourspace("srgb")
      .resize(INPUT_SIZE, INPUT_SIZE, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) {
      throw new Error("signature_image_unsupported_channels");
    }
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    const plane = INPUT_SIZE * INPUT_SIZE;
    const chw = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i += 1) {
      const r = data[i * 3]! / 255;
      const g = data[i * 3 + 1]! / 255;
      const b = data[i * 3 + 2]! / 255;
      chw[i] = (r - mean[0]!) / std[0]!;
      chw[plane + i] = (g - mean[1]!) / std[1]!;
      chw[2 * plane + i] = (b - mean[2]!) / std[2]!;
    }
    const decodeMs = performance.now() - decodeStart;

    const inferStart = performance.now();
    const ort = await loadOrt();
    const out = await this.session.run({
      [this.session.inputNames[0]!]: new ort.Tensor("float32", chw, [1, 3, INPUT_SIZE, INPUT_SIZE]),
    });
    const inferMs = performance.now() - inferStart;

    const logitsName = this.session.outputNames[0]!;
    const boxesName = this.session.outputNames[1]!;
    const logits = out[logitsName]!.data as Float32Array;
    const boxes = out[boxesName]!.data as Float32Array;
    if (out[logitsName]!.dims[1] !== 100 || out[logitsName]!.dims[2] !== 2) {
      throw new Error(`signature_model_bad_output:${logitsName}`);
    }
    const signatures = decodeOutputs(logits, boxes, width, height, opts);
    return { width, height, signatures, timings: { decodeMs, inferMs } };
  }

  async dispose(): Promise<void> {
    await this.session.release();
  }
}

function decodeOutputs(
  logits: Float32Array,
  boxes: Float32Array,
  width: number,
  height: number,
  opts: SignatureDetectOptions,
): SignatureBox[] {
  const queries = 100;
  const cols = logits.length / queries; // 2: signature, no-object
  interface Candidate {
    box: [number, number, number, number];
    score: number;
  }
  const candidates: Candidate[] = [];
  for (let i = 0; i < queries; i += 1) {
    // softmax over the class columns; col 0 = signature
    let max = -Infinity;
    for (let c = 0; c < cols; c += 1) max = Math.max(max, logits[i * cols + c]!);
    let sum = 0;
    let sig = 0;
    for (let c = 0; c < cols; c += 1) {
      const e = Math.exp(logits[i * cols + c]! - max);
      sum += e;
      if (c === 0) sig = e;
    }
    const score = sig / sum;
    if (score < opts.scoreThreshold) continue;
    const cx = boxes[i * 4]!;
    const cy = boxes[i * 4 + 1]!;
    const w = boxes[i * 4 + 2]!;
    const h = boxes[i * 4 + 3]!;
    const x0 = (cx - w / 2) * width;
    const y0 = (cy - h / 2) * height;
    const x1 = (cx + w / 2) * width;
    const y1 = (cy + h / 2) * height;
    if (x1 <= x0 || y1 <= y0) continue;
    if (((x1 - x0) * (y1 - y0)) / (width * height) > opts.areaRatioMax) continue;
    candidates.push({ box: [x0, y0, x1, y1], score });
  }

  candidates.sort((a, b) => b.score - a.score);
  const kept: Candidate[] = [];
  for (const cand of candidates) {
    let suppressed = false;
    for (const k of kept) {
      const ix = Math.max(0, Math.min(cand.box[2], k.box[2]) - Math.max(cand.box[0], k.box[0]));
      const iy = Math.max(0, Math.min(cand.box[3], k.box[3]) - Math.max(cand.box[1], k.box[1]));
      const inter = ix * iy;
      const union =
        (cand.box[2] - cand.box[0]) * (cand.box[3] - cand.box[1]) +
        (k.box[2] - k.box[0]) * (k.box[3] - k.box[1]) -
        inter;
      if (union > 0 && inter / union > opts.nmsThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push(cand);
  }

  // Boxes decoded with strictly positive extents (guarded above).
  return kept.map((cand) => ({
    x0: Math.round(cand.box[0]),
    y0: Math.round(cand.box[1]),
    x1: Math.round(cand.box[2]),
    y1: Math.round(cand.box[3]),
    score: cand.score,
  }));
}
