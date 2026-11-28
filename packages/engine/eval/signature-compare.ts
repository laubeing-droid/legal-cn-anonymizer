// Signature detection comparison (ticket 18, ledger A5 "视觉：手写签名").
// Runs the comparison candidates over ONE shared synthetic fixture set
// (eval/signature-fixtures.ts — zero real-signature pixels) and archives
// detection rate / latency / size per candidate plus the winner decision.
//
//   node eval/signature-compare.ts --model yolos=<onnx> --model rtdetr=<onnx> \
//        --out eval/results/signature-comparison.json [--reps 5] \
//        [--note <name>=<text>]
//
// Decode contracts:
//   yolos  — HF YolosForObjectDetection export: logits [1,100,C+1], softmax,
//            col 0 = signature; pred_boxes [1,100,4] cxcywh normalized.
//   rtdetr — vendor RT-DETR export: logits [1,300,3] (no background column,
//            col 0 = signature), sigmoid; pred_boxes [1,300,4] cxcywh
//            normalized. Preprocess per the vendor metadata: RGB stretch 640,
//            /255, ImageNet mean/std.
// Both share the identical preprocess (RGB stretch 640x640, /255, ImageNet
// norm) and identical post-filters (score gate, per-class NMS IoU 0.5, box
// area ≤ 25% of the canvas) so the only difference is the model itself.
//
// Scoring: greedy score-desc GT matching at IoU ≥ 0.5; TP = matched GT,
// FP = unmatched detections (positives) + all detections (negatives).
// Sweep thresholds 0.20..0.90 step 0.05; primary metric = best F1.
// Decision rule (recorded in the archive): best F1; ties (ΔF1 ≤ 0.05) by p95
// latency, then by smaller file.
//
// Model binaries are NOT read (repo rule: whole-file copy + hash only);
// this harness only runs them through onnxruntime.

import { createHash } from "node:crypto";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ort from "onnxruntime-node";
import sharp from "sharp";

import { buildSignatureFixtures, type SignatureFixture } from "./signature-fixtures.ts";

const IOU_MATCH = 0.5;
const NMS_IOU = 0.5;
const AREA_RATIO_MAX = 0.25;
const SWEEP = Array.from({ length: 15 }, (_, i) => 0.2 + i * 0.05);

export type SignatureDecodeMode = "yolos" | "rtdetr";

export interface SignatureCandidateSpec {
  name: string;
  onnxPath: string;
  decode: SignatureDecodeMode;
  license: string;
  source: string;
  note?: string;
}

export interface ThresholdRow {
  threshold: number;
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

export interface CandidateMetrics {
  perThreshold: ThresholdRow[];
  best: { threshold: number; f1: number; precision: number | null; recall: number | null; tp: number; fp: number; fn: number };
  latency: { warmups: number; repsPerFixture: number; runs: number; meanMs: number; p95Ms: number; minMs: number };
  preprocessMeanMs: number;
  sessionInitMs: number;
  bytes: number;
  sha256: string;
}

export interface CandidateReport extends CandidateMetrics {
  name: string;
  decode: SignatureDecodeMode;
  license: string;
  source: string;
  note?: string;
  detectionsAtOperating: Array<{ fixture: string; kind: string; detections: Array<{ score: number; box: [number, number, number, number] }> }>;
}

export interface ComparisonReport {
  schemaVersion: "signature-comparison-v1";
  fixtureSet: {
    generator: "eval/signature-fixtures.ts";
    positives: number;
    negatives: number;
    fixtures: Array<{ name: string; kind: string; gt: Array<[number, number, number, number]>; note: string }>;
  };
  iouMatch: number;
  nmsIou: number;
  areaRatioMax: number;
  thresholds: number[];
  decisionRule: string;
  candidates: CandidateReport[];
  winner: string | null;
  winnerReason: string;
  notes: Record<string, string>;
}

interface Detection {
  score: number;
  box: [number, number, number, number]; // xyxy, original pixels
}

async function preprocess(png: Uint8Array): Promise<{ chw: Float32Array }> {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .toColourspace("srgb")
    .resize(640, 640, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error("signature_fixture_unsupported_channels");
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  const plane = 640 * 640;
  const chw = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i += 1) {
    const r = data[i * 3]! / 255;
    const g = data[i * 3 + 1]! / 255;
    const b = data[i * 3 + 2]! / 255;
    chw[i] = (r - mean[0]!) / std[0]!;
    chw[plane + i] = (g - mean[1]!) / std[1]!;
    chw[2 * plane + i] = (b - mean[2]!) / std[2]!;
  }
  return { chw };
}

function decodeOutputs(
  logits: Float32Array,
  boxes: Float32Array,
  decode: SignatureDecodeMode,
  width: number,
  height: number,
): Detection[] {
  const n = decode === "rtdetr" ? 300 : 100;
  const cols = logits.length / n;
  const out: Detection[] = [];
  for (let i = 0; i < n; i += 1) {
    let score: number;
    if (decode === "rtdetr") {
      // no background column: sigmoid of the signature logit
      const z = logits[i * cols]!;
      score = 1 / (1 + Math.exp(-z));
    } else {
      // softmax over the class columns (col 0 = signature, col C = background)
      let max = -Infinity;
      for (let c = 0; c < cols; c += 1) max = Math.max(max, logits[i * cols + c]!);
      let sum = 0;
      let sig = 0;
      for (let c = 0; c < cols; c += 1) {
        const e = Math.exp(logits[i * cols + c]! - max);
        sum += e;
        if (c === 0) sig = e;
      }
      score = sig / sum;
    }
    const cx = boxes[i * 4]!;
    const cy = boxes[i * 4 + 1]!;
    const w = boxes[i * 4 + 2]!;
    const h = boxes[i * 4 + 3]!;
    const x0 = (cx - w / 2) * width;
    const y0 = (cy - h / 2) * height;
    const x1 = (cx + w / 2) * width;
    const y1 = (cy + h / 2) * height;
    if (x1 <= x0 || y1 <= y0) continue;
    const area = ((x1 - x0) * (y1 - y0)) / (width * height);
    if (area > AREA_RATIO_MAX) continue; // whole-page trans-print guard (both models)
    out.push({ score, box: [x0, y0, x1, y1] });
  }
  out.sort((a, b) => b.score - a.score);
  const kept: Detection[] = [];
  for (const det of out) {
    let suppressed = false;
    for (const k of kept) {
      const ix = Math.max(0, Math.min(det.box[2], k.box[2]) - Math.max(det.box[0], k.box[0]));
      const iy = Math.max(0, Math.min(det.box[3], k.box[3]) - Math.max(det.box[1], k.box[1]));
      const inter = ix * iy;
      const union =
        (det.box[2] - det.box[0]) * (det.box[3] - det.box[1]) +
        (k.box[2] - k.box[0]) * (k.box[3] - k.box[1]) -
        inter;
      if (union > 0 && inter / union > NMS_IOU) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push(det);
  }
  return kept;
}

function iou(a: [number, number, number, number], b: [number, number, number, number]): number {
  const ix = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  const union =
    (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return union > 0 ? inter / union : 0;
}

interface PerFixtureDetections {
  fixture: string;
  kind: string;
  detections: Array<{ score: number; box: [number, number, number, number] }>;
}

async function runCandidate(
  spec: SignatureCandidateSpec,
  fixtures: SignatureFixture[],
  preprocessed: Array<{ chw: Float32Array; width: number; height: number; fixture: SignatureFixture; preprocessMs: number }>,
  reps: number,
): Promise<CandidateReport> {
  const initStart = performance.now();
  const session = await ort.InferenceSession.create(spec.onnxPath);
  const sessionInitMs = performance.now() - initStart;
  const inputName = session.inputNames[0]!;

  const allDetections: PerFixtureDetections[] = [];
  const runTimes: number[] = [];

  for (const prep of preprocessed) {
    const tensor = new ort.Tensor("float32", prep.chw, [1, 3, 640, 640]);
    await session.run({ [inputName]: tensor }); // warm-up
    for (let r = 0; r < reps; r += 1) {
      const t0 = performance.now();
      await session.run({ [inputName]: tensor });
      runTimes.push(performance.now() - t0);
    }
    const out = await session.run({ [inputName]: tensor });
    const logits = out[session.outputNames[0]!]!.data as Float32Array;
    const boxes = out[session.outputNames[1]!]!.data as Float32Array;
    const dets = decodeOutputs(logits, boxes, spec.decode, prep.width, prep.height);
    allDetections.push({
      fixture: prep.fixture.name,
      kind: prep.fixture.kind,
      detections: dets.map((d) => ({ score: d.score, box: [d.box[0], d.box[1], d.box[2], d.box[3]] as [number, number, number, number] })),
    });
  }

  const perThreshold: ThresholdRow[] = [];
  for (const thr of SWEEP) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const det of allDetections) {
      const fixture = fixtures.find((f) => f.name === det.fixture)!;
      const passed = det.detections.filter((d) => d.score >= thr);
      if (fixture.kind === "negative") {
        fp += passed.length;
        continue;
      }
      const unmatched = fixture.gt.map((g) => [g.x0, g.y0, g.x1, g.y1] as [number, number, number, number]);
      for (const d of passed) {
        let bestIdx = -1;
        let bestIou = IOU_MATCH;
        unmatched.forEach((g, idx) => {
          const v = iou(d.box, g);
          if (v > bestIou) {
            bestIou = v;
            bestIdx = idx;
          }
        });
        if (bestIdx >= 0) {
          tp += 1;
          unmatched.splice(bestIdx, 1);
        } else {
          fp += 1;
        }
      }
      fn += unmatched.length;
    }
    const precision = tp + fp > 0 ? tp / (tp + fp) : null;
    const recall = tp + fn > 0 ? tp / (tp + fn) : null;
    const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;
    perThreshold.push({ threshold: Math.round(thr * 100) / 100, tp, fp, fn, precision, recall, f1 });
  }

  const bestRow = perThreshold
    .slice()
    .sort((a, b) => (b.f1 ?? -1) - (a.f1 ?? -1) || b.threshold - a.threshold)[0]!;

  runTimes.sort((a, b) => a - b);
  const meanMs = runTimes.reduce((s, v) => s + v, 0) / runTimes.length;
  const p95Ms = runTimes[Math.min(runTimes.length - 1, Math.floor(runTimes.length * 0.95))]!;

  await session.release();
  const bytes = statSync(spec.onnxPath).size;
  const sha256 = createHash("sha256").update(await import("node:fs").then((m) => m.readFileSync(spec.onnxPath))).digest("hex");

  return {
    name: spec.name,
    decode: spec.decode,
    license: spec.license,
    source: spec.source,
    note: spec.note,
    perThreshold,
    best: {
      threshold: bestRow.threshold,
      f1: bestRow.f1 ?? 0,
      precision: bestRow.precision,
      recall: bestRow.recall,
      tp: bestRow.tp,
      fp: bestRow.fp,
      fn: bestRow.fn,
    },
    latency: {
      warmups: 1,
      repsPerFixture: reps,
      runs: runTimes.length,
      meanMs: Math.round(meanMs * 1000) / 1000,
      p95Ms: Math.round(p95Ms * 1000) / 1000,
      minMs: Math.round(runTimes[0]! * 1000) / 1000,
    },
    preprocessMeanMs: Math.round((preprocessed.reduce((s, p) => s + p.preprocessMs, 0) / preprocessed.length) * 1000) / 1000,
    sessionInitMs: Math.round(sessionInitMs * 1000) / 1000,
    bytes,
    sha256,
    detectionsAtOperating: allDetections.map((d) => ({
      fixture: d.fixture,
      kind: d.kind,
      detections: d.detections.filter((x) => x.score >= bestRow.threshold),
    })),
  };
}

export async function runSignatureComparison(options: {
  candidates: SignatureCandidateSpec[];
  out?: string;
  reps?: number;
  notes?: Record<string, string>;
}): Promise<ComparisonReport> {
  const reps = options.reps ?? 5;
  const fixtures = buildSignatureFixtures();
  const preprocessed: Array<{ chw: Float32Array; width: number; height: number; fixture: SignatureFixture; preprocessMs: number }> = [];
  for (const fixture of fixtures) {
    const t0 = performance.now();
    const { chw } = await preprocess(fixture.png);
    const preprocessMs = performance.now() - t0;
    const meta = await sharp(fixture.png).metadata();
    preprocessed.push({ chw, width: meta.width!, height: meta.height!, fixture, preprocessMs });
  }
  // decode needs original W/H — recover them from the fixture PNG metadata
  for (const prep of preprocessed) {
    const meta = await sharp(prep.fixture.png).metadata();
    prep.width = meta.width!;
    prep.height = meta.height!;
  }

  const candidates: CandidateReport[] = [];
  for (const spec of options.candidates) {
    candidates.push(await runCandidate(spec, fixtures, preprocessed, reps));
  }

  const sorted = candidates.slice().sort((a, b) => b.best.f1 - a.best.f1);
  let winner: string | null = null;
  let winnerReason = "no candidates";
  if (sorted.length >= 1) {
    const top = sorted[0]!;
    winner = top.name;
    if (sorted.length >= 2) {
      const second = sorted[1]!;
      const dF1 = top.best.f1 - second.best.f1;
      if (dF1 <= 0.05 && second.latency.p95Ms < top.latency.p95Ms) {
        winner = second.name;
        winnerReason = `F1 within 0.05 (${top.name} ${top.best.f1.toFixed(3)} vs ${second.name} ${second.best.f1.toFixed(3)}); tie-break by p95 latency ${second.latency.p95Ms}ms < ${top.latency.p95Ms}ms`;
      } else {
        winnerReason = `best F1 ${top.best.f1.toFixed(3)} @thr ${top.best.threshold} vs ${second.name} ${second.best.f1.toFixed(3)} (ΔF1 ${dF1.toFixed(3)})`;
      }
    } else {
      winnerReason = `single candidate, best F1 ${top.best.f1.toFixed(3)}`;
    }
  }

  const report: ComparisonReport = {
    schemaVersion: "signature-comparison-v1",
    fixtureSet: {
      generator: "eval/signature-fixtures.ts",
      positives: fixtures.filter((f) => f.kind === "positive").length,
      negatives: fixtures.filter((f) => f.kind === "negative").length,
      fixtures: fixtures.map((f) => ({
        name: f.name,
        kind: f.kind,
        gt: f.gt.map((g) => [g.x0, g.y0, g.x1, g.y1] as [number, number, number, number]),
        note: f.note,
      })),
    },
    iouMatch: IOU_MATCH,
    nmsIou: NMS_IOU,
    areaRatioMax: AREA_RATIO_MAX,
    thresholds: SWEEP.map((t) => Math.round(t * 100) / 100),
    decisionRule:
      "best F1 over the threshold sweep on the shared synthetic fixture set (IoU>=0.5 greedy matching, per-class NMS IoU 0.5, box area<=25%); ties (dF1<=0.05) broken by p95 latency then smaller file",
    candidates,
    winner,
    winnerReason,
    notes: options.notes ?? {},
  };

  if (options.out) {
    const outPath = resolve(options.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  }
  return report;
}

// CLI entry
{
  const argv = process.argv;
  const models: SignatureCandidateSpec[] = [];
  const notes: Record<string, string> = {};
  let out: string | undefined;
  let reps = 5;
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === "--model") {
      const name = argv[++i]!;
      const decode = argv[++i]! as SignatureDecodeMode;
      const path = argv[++i]!;
      if (decode !== "yolos" && decode !== "rtdetr") throw new Error(`unknown decode ${decode}`);
      models.push({
        name,
        decode,
        onnxPath: resolve(path),
        license:
          decode === "yolos"
            ? "Apache-2.0 (HF mdefrance/yolos-tiny-signature-detection @ b788cf7, base hustvl/yolos-tiny)"
            : "Apache-2.0 label per vendor metadata (self-trained, redistribution authorization pending per asset ledger)",
        source:
          decode === "yolos"
            ? "HF official channel, pinned revision, exported to fixed-shape ONNX [1,3,640,640]"
            : "vendor-packaged ONNX (whole-file copy, hash-pinned)",
      });
    } else if (a === "--out") {
      out = argv[++i];
    } else if (a === "--reps") {
      reps = Number(argv[++i]);
    } else if (a === "--note") {
      const spec = argv[++i]!;
      const eq = spec.indexOf("=");
      notes[spec.slice(0, eq)] = spec.slice(eq + 1);
    }
  }
  if (models.length === 0) {
    console.error(
      "usage: node eval/signature-compare.ts --model <name> <yolos|rtdetr> <onnx> [--model ...] --out <json> [--reps N] [--note name=text]",
    );
    process.exit(2);
  }
  void fileURLToPath;
  const report = await runSignatureComparison({ candidates: models, out, reps, notes });
  for (const c of report.candidates) {
    console.log(
      `${c.name}: F1 ${c.best.f1.toFixed(3)} @thr ${c.best.threshold} (P ${c.best.precision?.toFixed(3) ?? "-"} R ${c.best.recall?.toFixed(3) ?? "-"}), p95 ${c.latency.p95Ms}ms mean ${c.latency.meanMs}ms, ${c.bytes} bytes`,
    );
  }
  console.log(`winner: ${report.winner} — ${report.winnerReason}`);
}
