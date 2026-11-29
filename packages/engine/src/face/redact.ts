// Face redaction compose (ticket 17, ledger A4; 字段宇宙 §8 "生物识别（指纹/
// 人脸图像）→ 遮"): YuNet-detect the faces → burn each face box with the
// ticket-9 pixel masker. The face itself is the biometric surface — the
// painted boxes are irreversible at type level (same declaration as the
// image writeback and the OCR pixel plane), recorded per face with geometry.
//
// The face switch stays caller-side (ledger: face 默认关) — this compose runs
// only when the caller enables face redaction; there is no implicit pass.

import { createHash } from "node:crypto";
import { scrubImageBuffer, type ImageMaskShape } from "../writeback/image.ts";
import { FACE_DETECT_DEFAULTS, type FaceDetectOptions, type FaceSession } from "./yunet.ts";

export interface FaceRedactOptions {
  /** Mask color "#RRGGBB" (ticket-9 口径). Default black. */
  color?: string;
  /** Mask shape over the detected box (ticket-9 shapes). Default rect —
   *  full box coverage; ellipse is opt-in. */
  shape?: ImageMaskShape;
  /** Detection stage options (thresholds, max side). */
  detect?: Partial<FaceDetectOptions>;
}

export interface FaceRedactSpan {
  box: { x0: number; y0: number; x1: number; y1: number };
  score: number;
  landmarks: { x: number; y: number }[];
  /** Pixel-plane declaration: burned into pixels, no restore channel. */
  reversible: false;
}

export interface FaceRedactReceipt {
  schemaVersion: "face-redaction-receipt-v1";
  variant: FaceSession["modelVariant"];
  modelOrigin: FaceSession["modelOrigin"];
  /** How the ONNX session was obtained (ticket F9): native asset or the
   *  auto-swapped folded derivation. */
  modelResolvedVia: FaceSession["modelResolvedVia"];
  /** Named annotation present exactly when modelResolvedVia = "folded". */
  modelFoldNote: FaceSession["modelFoldNote"];
  detect: {
    width: number;
    height: number;
    scaleFactor: number;
    scoreThreshold: number;
    nmsThreshold: number;
  };
  counts: {
    facesDetected: number;
    facesMasked: number;
    pixelsMasked: number;
  };
  spans: FaceRedactSpan[];
  /** SHA256 of the masked image output (input SHA256 when nothing masked —
   *  the bytes pass through untouched, no re-encode). */
  outputSha256: string;
}

export interface FaceRedactResult {
  image: Uint8Array;
  receipt: FaceRedactReceipt;
}

/** Full face chain for one image: YuNet detect → pixel masks. */
export async function scrubImageFaces(
  session: FaceSession,
  input: Uint8Array,
  options: FaceRedactOptions = {},
): Promise<FaceRedactResult> {
  const detect = { ...FACE_DETECT_DEFAULTS, ...options.detect };
  const result = await session.detect(input, detect);
  const inputSha256 = createHash("sha256").update(input).digest("hex");

  const spans: FaceRedactSpan[] = result.faces.map((face) => ({
    box: { x0: face.x0, y0: face.y0, x1: face.x1, y1: face.y1 },
    score: face.score,
    landmarks: face.landmarks,
    reversible: false,
  }));

  if (spans.length === 0) {
    return {
      image: input,
      receipt: {
        schemaVersion: "face-redaction-receipt-v1",
        variant: session.modelVariant,
        modelResolvedVia: session.modelResolvedVia,
        modelFoldNote: session.modelFoldNote,
        modelOrigin: session.modelOrigin,
        detect: {
          width: result.width,
          height: result.height,
          scaleFactor: result.scaleFactor,
          scoreThreshold: detect.scoreThreshold,
          nmsThreshold: detect.nmsThreshold,
        },
        counts: { facesDetected: 0, facesMasked: 0, pixelsMasked: 0 },
        spans,
        outputSha256: inputSha256,
      },
    };
  }

  const writeback = await scrubImageBuffer(
    input,
    result.faces.map((face) => ({
      x: face.x0,
      y: face.y0,
      width: face.x1 - face.x0,
      height: face.y1 - face.y0,
      shape: options.shape ?? "rect",
    })),
    { color: options.color },
  );

  return {
    image: writeback.image,
    receipt: {
      schemaVersion: "face-redaction-receipt-v1",
      variant: session.modelVariant,
      modelResolvedVia: session.modelResolvedVia,
      modelFoldNote: session.modelFoldNote,
      modelOrigin: session.modelOrigin,
      detect: {
        width: result.width,
        height: result.height,
        scaleFactor: result.scaleFactor,
        scoreThreshold: detect.scoreThreshold,
        nmsThreshold: detect.nmsThreshold,
      },
      counts: {
        facesDetected: result.faces.length,
        facesMasked: spans.length,
        pixelsMasked: writeback.writeback.maskedPixels,
      },
      spans,
      outputSha256: createHash("sha256").update(writeback.image).digest("hex"),
    },
  };
}
