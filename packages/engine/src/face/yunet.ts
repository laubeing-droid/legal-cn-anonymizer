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
// The int8bq slot is pinned for provenance; it is not executable under
// onnxruntime's CPU EP (block-quantized DequantizeLinear: 1.23.2 rejects at
// session creation, 1.31.1 resolves the graph but the kernel fails at run
// time). Runtime policy (ticket F9, owner ruling A6): prefer native — attempt
// the int8bq session and confirm it with a canary run — and when the CPU EP
// cannot execute, auto-swap to the pinned float derivation produced by the
// TS offline dequantization fold (int8fold.ts), annotated face_model_variant_folded.

import sharp from "sharp";
import type * as OrtTypes from "onnxruntime-node";
import { loadOrt } from "../ner/inference.ts";
import {
  resolveFaceModels,
  FaceModelUnavailableError,
  type FaceModelSource,
  type FaceModelVariant,
} from "./models.ts";
import { ensureFoldedModel } from "./int8fold.ts";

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
  /** How the ONNX session for `variant` was obtained (ticket F9): the native
   *  asset, or the auto-swapped folded derivation. */
  resolvedVia: "native" | "folded";
  /** Named annotation present exactly when resolvedVia = "folded". */
  foldNote: "face_model_variant_folded" | null;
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

/** One throwaway inference to prove the session actually executes (the CPU EP
 *  rejects blocked DequantizeLinear kernels at run time, not create time).
 *  The 2023mar int8bq export is a static 640×640 graph; dynamic dims reported
 *  by the session are substituted with the same fixed size. */
async function canaryRun(
  session: OrtTypes.InferenceSession,
  ort: typeof OrtTypes,
): Promise<void> {
  const meta = session.inputMetadata[0];
  const reported = meta !== undefined && meta.isTensor ? meta.shape : [];
  const shape: number[] = reported.length === 4
    ? reported.map((d) => {
        const n = Number(d);
        return Number.isInteger(n) && n > 0 ? n : FIXED640;
      })
    : [1, 3, FIXED640, FIXED640];
  const size = shape.reduce((a, b) => a * b, 1);
  const input = new ort.Tensor("float32", new Float32Array(size), shape);
  await session.run({ [session.inputNames[0]!]: input });
}

export class FaceSession {
  private readonly source: FaceModelSource;
  private readonly variant: FaceModelVariant;
  private readonly session: OrtTypes.InferenceSession;
  private readonly resolvedVia: "native" | "folded";
  private readonly foldReason: string | null;

  private constructor(
    source: FaceModelSource,
    variant: FaceModelVariant,
    session: OrtTypes.InferenceSession,
    resolvedVia: "native" | "folded",
    foldReason: string | null,
  ) {
    this.source = source;
    this.variant = variant;
    this.session = session;
    this.resolvedVia = resolvedVia;
    this.foldReason = foldReason;
  }

  static async create(
    options: { modelsDir?: string; variant?: FaceModelVariant } = {},
  ): Promise<FaceSession> {
    const variant = options.variant ?? "dynamic";
    const source = await resolveFaceModels(options);
    const ort = await loadOrt();
    const cpu = { intraOpNumThreads: 1, interOpNumThreads: 1 };
    if (variant !== "int8bq") {
      const session = await ort.InferenceSession.create(
        variant === "dynamic" ? source.files.dynamic : source.files.fixed640, cpu,
      );
      return new FaceSession(source, variant, session, "native", null);
    }
    // Native-first (ticket F9): try the block-quantized asset itself. A
    // session that merely creates is not proof — onnxruntime 1.31.1 resolves
    // the graph but its CPU EP kernel rejects blocked DequantizeLinear at run
    // time — so native counts only after a canary run passes.
    let native: OrtTypes.InferenceSession | null = null;
    let nativeFailure = "";
    try {
      native = await ort.InferenceSession.create(source.files.int8bq, cpu);
      await canaryRun(native, ort);
      return new FaceSession(source, variant, native, "native", null);
    } catch (err) {
      nativeFailure = `${err instanceof Error ? err.name : "Error"}: ${err instanceof Error ? err.message : String(err)}`;
      if (native !== null) await native.release();
    }
    if (source.folded === undefined) {
      throw new FaceModelUnavailableError(
        `face_model_fold_unpinned:no derived-asset pin for ${options.modelsDir ?? "master"} manifest (native failure: ${nativeFailure})`,
      );
    }
    const folded = ensureFoldedModel(source.dir, source.files.int8bq, source.folded.pin);
    const session = await ort.InferenceSession.create(folded.path, cpu);
    return new FaceSession(source, variant, session, "folded", nativeFailure);
  }

  get modelOrigin(): FaceModelSource["origin"] {
    return this.source.origin;
  }

  get modelVariant(): FaceModelVariant {
    return this.variant;
  }

  get modelResolvedVia(): "native" | "folded" {
    return this.resolvedVia;
  }

  /** Named annotation for the auto-swap (ticket F9 face_model_variant_folded);
   *  carries the native failure reason for honest receipts. */
  get modelFoldNote(): "face_model_variant_folded" | null {
    return this.resolvedVia === "folded" ? "face_model_variant_folded" : null;
  }

  get modelFoldReason(): string | null {
    return this.foldReason;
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
    if (this.variant === "fixed640" || this.variant === "int8bq") {
      // Letterbox: fit inside 640x640 preserving aspect, pad bottom/right.
      // int8bq is the same fixed-640 export, weight-quantized (ticket F9).
      scaleFactor = Math.min(FIXED640 / width, FIXED640 / height);
      sW = Math.min(FIXED640, Math.max(1, Math.round(width * scaleFactor)));
      sH = Math.min(FIXED640, Math.max(1, Math.round(height * scaleFactor)));
    } else {
      // Native resolution, scaled down only past the long-side cap.
      scaleFactor = Math.min(1, opts.maxSide / Math.max(width, height));
      sW = Math.max(1, Math.round(width * scaleFactor));
      sH = Math.max(1, Math.round(height * scaleFactor));
    }
    // Fixed-slot exports (2023mar / int8bq) declare a static 640×640 input:
    // the letterboxed image is padded bottom/right all the way to the full
    // fixed size. padTo only rounds up to /32 multiples, which leaves
    // non-square images short of 640 in one dimension and rejected by the
    // static input shape; padding stays 0 and does not shift coordinates.
    const padW = this.variant === "dynamic" ? padTo(sW) : FIXED640;
    const padH = this.variant === "dynamic" ? padTo(sH) : FIXED640;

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
      resolvedVia: this.resolvedVia,
      foldNote: this.modelFoldNote,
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
