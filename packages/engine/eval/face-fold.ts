// Ticket F9 acceptance artifact generator: run the int8bq offline
// dequantization fold end-to-end and write eval/results/face-int8fold.json.
// Numbers kept here (ticket acceptance): fold determinism + SHA256, weight
// cross-check against the float master, derived-asset detection vs the float
// main asset on synthetic fixtures, and the runtime auto-swap verdict for the
// pinned onnxruntime. Rerun: node eval/face-fold.ts

import { writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import { foldBlockQuantizedOnnx, FOLD_ALGORITHM } from "../src/face/int8fold.ts";
import { parseFields, parseTensor, parseIntNode } from "../src/face/onnx.ts";
import { resolveFaceModels } from "../src/face/models.ts";
import { FaceSession, type FaceDetectResult, type FaceBox } from "../src/face/yunet.ts";

const MASTER = await resolveFaceModels();
const SOURCE = new Uint8Array(readFileSync(MASTER.files.int8bq));
const FLOAT_MASTER = new Uint8Array(readFileSync(MASTER.files.fixed640));

// ── fold + determinism ───────────────────────────────────────────────────────
const t0 = performance.now();
const first = foldBlockQuantizedOnnx(new Uint8Array(SOURCE));
const foldMs = performance.now() - t0;
const second = foldBlockQuantizedOnnx(new Uint8Array(SOURCE));
const derivedSha256 = createHash("sha256").update(first.model).digest("hex");
const deterministic = Buffer.compare(Buffer.from(first.model), Buffer.from(second.model)) === 0;

// ── weight cross-check vs float master ───────────────────────────────────────
const initOf = (buf: Uint8Array) => {
  const graph = parseFields(buf).find((f) => f.field === 7)!.bytes!;
  const map = new Map<string, { dims: number[]; data: Float32Array }>();
  for (const f of parseFields(graph)) {
    if (f.field !== 5) continue;
    const t = parseTensor(f.bytes!);
    if (t.dataType === 1 && t.raw !== null) {
      map.set(t.name, { dims: t.dims, data: new Float32Array(t.raw.buffer, t.raw.byteOffset, t.raw.byteLength / 4) });
    }
  }
  return map;
};
const floatInits = initOf(new Uint8Array(FLOAT_MASTER));
const foldedInits = initOf(first.model);
let worstRelL2 = 0;
let worstTensor = "";
let relSum = 0;
let compared = 0;
for (const f of first.folded) {
  const base = f.output.replace("_dequantized", "");
  const ref = floatInits.get(base)!;
  const got = foldedInits.get(f.output)!;
  let num = 0;
  let den = 0;
  for (let i = 0; i < ref.data.length; i += 1) {
    const d = got.data[i]! - ref.data[i]!;
    num += d * d;
    den += ref.data[i]! * ref.data[i]!;
  }
  const rel = den > 0 ? Math.sqrt(num / den) : 0;
  compared += 1;
  relSum += rel;
  if (rel > worstRelL2) {
    worstRelL2 = rel;
    worstTensor = base;
  }
}

// ── synthetic fixtures (procedural face patterns, no real person imagery) ────
function drawFaceAt(
  ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>,
  cx: number,
  cy: number,
  fw: number,
  fh: number,
): void {
  const g = ctx.createRadialGradient(cx - fw * 0.3, cy - fh * 0.3, fw * 0.2, cx, cy, fw * 1.3);
  g.addColorStop(0, "#f2c9a0");
  g.addColorStop(1, "#d9a878");
  ctx.fillStyle = "#2b2b2b";
  ctx.beginPath();
  ctx.ellipse(cx, cy - fh * 0.35, fw * 1.18, fh * 1.05, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(cx, cy, fw, fh, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#2b2b2b";
  ctx.beginPath();
  ctx.ellipse(cx, cy - fh * 0.62, fw * 1.02, fh * 0.42, 0, Math.PI, 0);
  ctx.fill();
  for (const sx of [-1, 1]) {
    const ex = cx + sx * fw * 0.32;
    const ey = cy - fh * 0.12;
    ctx.fillStyle = "#f5f5f0";
    ctx.beginPath();
    ctx.ellipse(ex, ey, fw * 0.16, fh * 0.09, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#4a6b4a";
    ctx.beginPath();
    ctx.arc(ex, ey, fw * 0.085, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#111111";
    ctx.beginPath();
    ctx.arc(ex, ey, fw * 0.04, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = "#a05252";
  ctx.lineWidth = Math.max(2, fw * 0.04);
  ctx.beginPath();
  ctx.moveTo(cx - fw * 0.24, cy + fh * 0.4);
  ctx.quadraticCurveTo(cx, cy + fh * 0.5, cx + fw * 0.24, cy + fh * 0.4);
  ctx.stroke();
}

function faceCanvas(size: number, faces: { cx: number; cy: number; fw: number; fh: number }[]): Uint8Array {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#e8e8e8";
  ctx.fillRect(0, 0, size, size);
  for (const f of faces) drawFaceAt(ctx, f.cx, f.cy, f.fw, f.fh);
  return new Uint8Array(canvas.toBuffer("image/png"));
}

function blankCanvas(w: number, h: number): Uint8Array {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  return new Uint8Array(canvas.toBuffer("image/png"));
}

function noiseCanvas(w: number, h: number): Uint8Array {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(w, h);
  let seed = 12345;
  for (let i = 0; i < img.data.length; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    img.data[i] = (seed >> 16) & 0xff;
  }
  ctx.putImageData(img, 0, 0);
  return new Uint8Array(canvas.toBuffer("image/png"));
}

function iou(a: FaceBox, b: FaceBox): number {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const union = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return union > 0 ? inter / union : 0;
}

const best = (r: FaceDetectResult): FaceBox => r.faces.reduce((a, b) => (b.score > a.score ? b : a));

// ── runtime verdict on the pinned onnxruntime ────────────────────────────────
const ortPkg = JSON.parse(readFileSync(new URL("../node_modules/onnxruntime-node/package.json", import.meta.url), "utf8")) as { version: string };
const ort = await import("onnxruntime-node");
let nativeVerdict = "";
try {
  const s = await ort.InferenceSession.create(MASTER.files.int8bq);
  try {
    const meta = s.inputMetadata[0];
    const shape: number[] = meta !== undefined && meta.isTensor && meta.shape.length === 4
      ? meta.shape.map((d) => {
          const n = Number(d);
          return Number.isInteger(n) && n > 0 ? n : 640;
        })
      : [1, 3, 640, 640];
    const garbage = new Float32Array(shape.reduce((a, b) => a * b, 1));
    await s.run({ input: new ort.Tensor("float32", garbage, shape) });
    nativeVerdict = "native-runs";
  } catch (runErr) {
    nativeVerdict = `create-ok-run-fails: ${String((runErr as Error).message).slice(0, 160)}`;
  }
  await s.release();
} catch (createErr) {
  nativeVerdict = `create-fails: ${String((createErr as Error).message).slice(0, 160)}`;
}

const folded = await FaceSession.create({ variant: "int8bq" });
const floatS = await FaceSession.create({ variant: "fixed640" });

const fixtures: { name: string; image: Uint8Array }[] = [
  { name: "single-face-480", image: faceCanvas(480, [{ cx: 240, cy: 250, fw: 95, fh: 120 }]) },
  {
    name: "pair-800",
    image: faceCanvas(800, [
      { cx: 200, cy: 200, fw: 70, fh: 90 },
      { cx: 600, cy: 200, fw: 70, fh: 90 },
    ]),
  },
  { name: "blank-480", image: blankCanvas(480, 480) },
  { name: "noise-480", image: noiseCanvas(480, 480) },
];

const comparisons = [];
for (const fx of fixtures) {
  const f = await folded.detect(fx.image);
  const m = await floatS.detect(fx.image);
  const fb = f.faces.length > 0 ? best(f) : null;
  const mb = m.faces.length > 0 ? best(m) : null;
  comparisons.push({
    fixture: fx.name,
    foldedFaces: f.faces.length,
    floatFaces: m.faces.length,
    foldedBest: fb ? { score: +fb.score.toFixed(4), box: [fb.x0, fb.y0, fb.x1, fb.y1] } : null,
    floatBest: mb ? { score: +mb.score.toFixed(4), box: [mb.x0, mb.y0, mb.x1, mb.y1] } : null,
    boxIoU: fb && mb ? +iou(fb, mb).toFixed(4) : null,
    scoreDelta: fb && mb ? +Math.abs(fb.score - mb.score).toFixed(4) : null,
    foldedInferMs: +f.timings.inferMs.toFixed(1),
    floatInferMs: +m.timings.inferMs.toFixed(1),
  });
}

const artifact = {
  schemaVersion: "face-int8fold-v1",
  ticket: "F9",
  ruling: "A6 「要让它真能跑」 (int8bq must actually run)",
  generatedAt: new Date().toISOString().slice(0, 10),
  algorithm: FOLD_ALGORITHM,
  assets: {
    source: {
      file: "face_detection_yunet_2023mar_int8bq.onnx",
      bytes: SOURCE.length,
      sha256: MASTER.folded!.pin.sourceSha256,
    },
    derived: {
      file: MASTER.folded!.pin.repoPath,
      bytes: first.model.length,
      sha256: derivedSha256,
      pinnedSha256: MASTER.folded!.pin.sha256,
      pinMatchesDerived: derivedSha256 === MASTER.folded!.pin.sha256,
      derivedFrom: MASTER.folded!.pin.sourceSha256 === createHash("sha256").update(SOURCE).digest("hex"),
    },
    floatMain: { file: "face_detection_yunet_2023mar.onnx", bytes: FLOAT_MASTER.length },
  },
  fold: {
    foldMs: +foldMs.toFixed(1),
    foldedDqNodes: first.folded.length,
    deterministic,
    blockSizes: [...new Set(first.folded.map((f) => f.blockSize))].sort((a, b) => a - b),
    axes: [...new Set(first.folded.map((f) => f.axis))].sort(),
    elementsFolded: first.folded.reduce((a, f) => a + f.dims.reduce((x, y) => x * y, 1), 0),
  },
  weightCrossCheck: {
    compared,
    meanRelL2: +(relSum / compared).toFixed(6),
    worstRelL2: +worstRelL2.toFixed(6),
    worstTensor,
  },
  runtime: {
    onnxruntimeVersion: ortPkg.version,
    int8bqNativeVerdict: nativeVerdict,
    resolvedVia: folded.modelResolvedVia,
    foldNote: folded.modelFoldNote,
    foldReason: folded.modelFoldReason,
  },
  detectionComparison: comparisons,
};

writeFileSync(new URL("./results/face-int8fold.json", import.meta.url), JSON.stringify(artifact, null, 2) + "\n");
console.log(JSON.stringify({
  derivedSha256,
  deterministic,
  compared,
  meanRelL2: artifact.weightCrossCheck.meanRelL2,
  worstRelL2: artifact.weightCrossCheck.worstRelL2,
  nativeVerdict,
  resolvedVia: folded.modelResolvedVia,
  comparisons: comparisons.map((c) => `${c.fixture}: folded=${c.foldedFaces} float=${c.floatFaces} iou=${c.boxIoU} dScore=${c.scoreDelta}`),
}, null, 1));
await folded.dispose();
await floatS.dispose();
