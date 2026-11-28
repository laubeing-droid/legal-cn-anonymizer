// YuNet face detection over the OpenCV Zoo ONNX (ticket 17, ledger A4 "视觉：
// 人脸"; upstream = opencv_zoo models/face_detection_yunet, directory LICENSE
// MIT / repo Apache-2.0, official-channel copy — the vendor-packaged
// face_yunet.onnx is byte-identical to face_detection_yunet_2023mar.onnx,
// SHA256 cross-checked at intake). No vendor code.
//
// Inference contract pinned from the OpenCV FaceDetectorYN reference
// implementation (modules/objdetect/src/face_detect.cpp, Apache-2.0) and
// re-verified empirically in this repo against the in-repo model:
//   input  = raw BGR 0..255 float32 planes (blobFromImage defaults: scale 1.0,
//            mean 0, no channel swap), image padded bottom/right to /32
//            multiples (padWithDivisor, BORDER_CONSTANT 0);
//   output = cls_{8,16,32} / obj_{8,16,32} / bbox_{8,16,32} / kps_{8,16,32};
//   score  = sqrt(clamp(cls)·clamp(obj))  (clamped to [0,1]);
//   box    = cx=(c+bx)·stride, w=exp(bw)·stride → top-left (x1,y1,w,h);
//   kps    = landmark n = ((kps[2n]+c)·stride, (kps[2n+1]+r)·stride);
//   NMS    = greedy score-desc on (x,y,w,h) IoU > nms_threshold, top_k cap.
// Coordinates are native-image pixels (padding is bottom/right only), mapped
// back through the scale factor when the max-side cap or the fixed-640
// letterbox applies.
//
// The int8bq slot is pinned for provenance but not executable under
// onnxruntime's CPU EP (block-quantized DequantizeLinear, block_size=64;
// verified on 1.23.2 and 1.31.1) — selecting it fails closed with a named
// error instead of failing silently.

import sharp from "sharp";
import type * as OrtTypes from "onnxruntime-node";
import { loadOrt } from "../ner/inference.ts";
import {
  resolveFaceModels,
  FaceModelUnavailableError,
  type FaceModelSource,
  type FaceModelVariant,
} from "./models.ts";

export { FaceModelUnavailableError };
export type { FaceModelVariant };

export interface FaceLandmark {
  x: number;
  y: number;
}

/** Detected face: top-left box in original-image pixels + 5 landmarks
 *  (right eye, left eye, nose tip, right mouth corner, left mouth corner). */
export interface FaceBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  score: number;
  landmarks: FaceLandmark[];
}

export interface FaceDetectOptions {
  /** Detection score gate (OpenCV FaceDetectorYN default 0.6). */
  scoreThreshold: number;
  /** NMS IoU suppression threshold (OpenCV default 0.3). */
  nmsThreshold: number;
  /** NMS keep cap (OpenCV default 5000). */
  topK: number;
  /** Long-side cap before inference (dynamic slot; the model runs scaled
   *  down and coordinates map back). Default 1280 — same empirical cap as
   *  the OCR det stage. */
  maxSide: number;
}

export const FACE_DETECT_DEFAULTS: FaceDetectOptions = {
  scoreThreshold: 0.6,
  nmsThreshold: 0.3,
  topK: 5000,
  maxSide: 1280,
};

export interface FaceDetectResult {
  width: number;
  height: number;
  /** model pixels = original pixels × scaleFactor (1 = native). */
  scaleFactor: number;
  variant: FaceModelVariant;
  faces: FaceBox[];
  timings: { decodeMs: number; inferMs: number };
}

/** Fixed-640 letterbox target (the 2023mar export declares a static
 *  640x640 input; the image is scaled to fit, padded bottom/right). */
const FIXED640 = 640;
/** FaceDetectorYN padWithDivisor divisor. */
const DIVISOR = 32;
const STRIDES = [8, 16, 32] as const;

function padTo(v: number): number {
  return Math.ceil(v / DIVISOR) * DIVISOR;
}

interface Grid {
  data: Float32Array;
  rows: number;
  cols: number;
  stride: number;
}

function gridOf(
  out: Record<string, OrtTypes.Tensor>,
  name: string,
  stride: number,
  padW: number,
  padH: number,
): Grid {
  const tensor = out[name];
  if (tensor === undefined) {
    throw new Error(`face_model_bad_output:${name}`);
  }
  const rowsCols = (tensor.dims[1] as number) ?? 0;
  const cols = Math.floor(padW / stride);
  const rows = Math.floor(padH / stride);
  if (rowsCols !== rows * cols) {
    throw new Error(`face_model_bad_output:${name}`);
  }
  return { data: tensor.data as Float32Array, rows, cols, stride };
}

export class FaceSession {
  private readonly source: FaceModelSource;
  private readonly variant: FaceModelVariant;
  private readonly session: OrtTypes.InferenceSession;

  private constructor(
    source: FaceModelSource,
    variant: FaceModelVariant,
    session: OrtTypes.InferenceSession,
  ) {
    this.source = source;
    this.variant = variant;
    this.session = session;
  }

  static async create(
    options: { modelsDir?: string; variant?: FaceModelVariant } = {},
  ): Promise<FaceSession> {
    const variant = options.variant ?? "dynamic";
    const source = await resolveFaceModels(options);
    if (variant === "int8bq") {
      // Named fail-closed: the block-quantized export runs under OpenCV DNN
      // but onnxruntime's CPU EP rejects DequantizeLinear with block_size
      // (verified on 1.23.2 and 1.31.1). The asset stays pinned for
      // provenance; it never runs half-working.
      throw new FaceModelUnavailableError(
        "face_model_variant_unsupported:int8bq block-quantized DequantizeLinear (block_size=64) not executable under onnxruntime CPU EP (verified 1.23.2/1.31.1)",
      );
    }
    const ort = await loadOrt();
    const session = await ort.InferenceSession.create(
      variant === "dynamic" ? source.files.dynamic : source.files.fixed640,
    );
    return new FaceSession(source, variant, session);
  }

  get modelOrigin(): FaceModelSource["origin"] {
    return this.source.origin;
  }

  get modelVariant(): FaceModelVariant {
    return this.variant;
  }

  /** Detect faces in one image. Returns boxes/landmarks in original pixels. */
  async detect(
    input: Uint8Array,
    options: Partial<FaceDetectOptions> = {},
  ): Promise<FaceDetectResult> {
    const opts = { ...FACE_DETECT_DEFAULTS, ...options };
    const decodeStart = performance.now();
    const meta = await sharp(input).metadata();
    const width = meta.width;
    const height = meta.height;
    if (width === undefined || height === undefined) {
      throw new Error("face_image_unreadable");
    }
    if (meta.depth !== undefined && meta.depth !== "uchar") {
      throw new Error(`face_image_unsupported_depth:${String(meta.depth)}`);
    }

    let sW: number; // model-space size
    let sH: number;
    let scaleFactor: number; // model = original × scaleFactor
    if (this.variant === "fixed640") {
      // Letterbox: fit inside 640x640 preserving aspect, pad bottom/right.
      scaleFactor = Math.min(FIXED640 / width, FIXED640 / height);
      sW = Math.min(FIXED640, Math.max(1, Math.round(width * scaleFactor)));
      sH = Math.min(FIXED640, Math.max(1, Math.round(height * scaleFactor)));
    } else {
      // Native resolution, scaled down only past the long-side cap.
      scaleFactor = Math.min(1, opts.maxSide / Math.max(width, height));
      sW = Math.max(1, Math.round(width * scaleFactor));
      sH = Math.max(1, Math.round(height * scaleFactor));
    }
    const padW = padTo(sW);
    const padH = padTo(sH);

    const pipeline = sharp(input).removeAlpha().toColourspace("srgb");
    const resized =
      sW === width && sH === height
        ? pipeline
        : pipeline.resize(sW, sH, { fit: "fill" });
    const { data, info } = await resized.raw().toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) {
      throw new Error("face_image_unsupported_channels");
    }
    // CHW BGR planes, raw 0..255 floats; padding stays 0 (BORDER_CONSTANT 0).
    const chw = new Float32Array(3 * padW * padH);
    const plane = padW * padH;
    for (let y = 0; y < sH; y += 1) {
      const rowIn = y * info.width * 3;
      const rowOut = y * padW;
      for (let x = 0; x < sW; x += 1) {
        const i = rowIn + x * 3;
        chw[rowOut + x] = data[i + 2]!; // B
        chw[plane + rowOut + x] = data[i + 1]!; // G
        chw[2 * plane + rowOut + x] = data[i]!; // R
      }
    }
    const decodeMs = performance.now() - decodeStart;

    const inferStart = performance.now();
    const ort = await loadOrt();
    const out = await this.session.run({
      input: new ort.Tensor("float32", chw, [1, 3, padH, padW]),
    });
    const inferMs = performance.now() - inferStart;

    const faces = decodeOutputs(out, padW, padH, opts, scaleFactor, width, height);
    return {
      width,
      height,
      scaleFactor,
      variant: this.variant,
      faces,
      timings: { decodeMs, inferMs },
    };
  }

  async dispose(): Promise<void> {
    await this.session.release();
  }
}

function decodeOutputs(
  out: Record<string, OrtTypes.Tensor>,
  padW: number,
  padH: number,
  opts: FaceDetectOptions,
  scaleFactor: number,
  width: number,
  height: number,
): FaceBox[] {
  interface Candidate {
    x0: number;
    y0: number;
    w: number;
    h: number;
    score: number;
    landmarks: FaceLandmark[];
  }
  const candidates: Candidate[] = [];
  for (const stride of STRIDES) {
    const cls = gridOf(out, `cls_${stride}`, stride, padW, padH);
    const obj = gridOf(out, `obj_${stride}`, stride, padW, padH);
    const bbox = gridOf(out, `bbox_${stride}`, stride, padW, padH);
    const kps = gridOf(out, `kps_${stride}`, stride, padW, padH);
    const n = cls.rows * cls.cols;
    for (let r = 0; r < cls.rows; r += 1) {
      for (let c = 0; c < cls.cols; c += 1) {
        const idx = r * cls.cols + c;
        const clsScore = Math.min(1, Math.max(0, cls.data[idx]!));
        const objScore = Math.min(1, Math.max(0, obj.data[idx]!));
        const score = Math.sqrt(clsScore * objScore);
        if (score < opts.scoreThreshold) continue;
        const cx = (c + bbox.data[idx * 4]!) * stride;
        const cy = (r + bbox.data[idx * 4 + 1]!) * stride;
        const w = Math.exp(bbox.data[idx * 4 + 2]!) * stride;
        const h = Math.exp(bbox.data[idx * 4 + 3]!) * stride;
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue;
        const landmarks: FaceLandmark[] = [];
        for (let li = 0; li < 5; li += 1) {
          landmarks.push({
            x: (kps.data[idx * 10 + 2 * li]! + c) * stride,
            y: (kps.data[idx * 10 + 2 * li + 1]! + r) * stride,
          });
        }
        candidates.push({ x0: cx - w / 2, y0: cy - h / 2, w, h, score, landmarks });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const kept: Candidate[] = [];
  for (const cand of candidates) {
    if (kept.length >= opts.topK) break;
    let suppressed = false;
    for (const k of kept) {
      const ix = Math.max(0, Math.min(cand.x0 + cand.w, k.x0 + k.w) - Math.max(cand.x0, k.x0));
      const iy = Math.max(0, Math.min(cand.y0 + cand.h, k.y0 + k.h) - Math.max(cand.y0, k.y0));
      const inter = ix * iy;
      const union = cand.w * cand.h + k.w * k.h - inter;
      if (union > 0 && inter / union > opts.nmsThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push(cand);
  }

  // Map model-space coordinates back to original-image pixels. Boxes are
  // decoded with strictly positive w/h (guarded above), so x1>x0, y1>y0.
  const inv = 1 / scaleFactor;
  return kept.map((cand) => ({
    x0: Math.round(cand.x0 * inv),
    y0: Math.round(cand.y0 * inv),
    x1: Math.round((cand.x0 + cand.w) * inv),
    y1: Math.round((cand.y0 + cand.h) * inv),
    score: cand.score,
    landmarks: cand.landmarks.map((p) => ({ x: Math.round(p.x * inv), y: Math.round(p.y * inv) })),
  }));
}
