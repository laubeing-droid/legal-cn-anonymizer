// Ticket F9 acceptance: the int8bq YuNet asset becomes executable via the TS
// offline dequantization fold (owner ruling A6). Covered here: fold
// determinism, derived-model structure, numeric cross-check against the float
// master weights (ground truth for the blocked-quant index mapping), the
// derived asset's detection on synthetic face fixtures vs the float main
// asset, the runtime native-first auto-swap (face_model_variant_folded
// annotation), derived-asset pin integrity (recompute/mismatch/stale fail
// closed), and fail-closed parsing on garbage input.

import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import {
  foldBlockQuantizedOnnx,
  ensureFoldedModel,
  FOLD_ALGORITHM,
} from "../src/face/int8fold.ts";
import {
  parseFields,
  parseTensor,
  parseIntNode,
  OnnxProtoError,
} from "../src/face/onnx.ts";
import { resolveFaceModels } from "../src/face/models.ts";
import { FaceSession, type FaceDetectResult } from "../src/face/yunet.ts";
import { scrubImageFaces } from "../src/face/redact.ts";

const MASTER = await resolveFaceModels();
const SOURCE = readFileSync(MASTER.files.int8bq);
const FLOAT_MASTER = readFileSync(MASTER.files.fixed640);
const FOLDED_PIN = MASTER.folded!.pin;

// One synthetic drawn-face pattern (same procedural pattern family as
// face-detect.test.ts — no real person imagery; YuNet fires ≥0.8 on it).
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

function bestFace(r: FaceDetectResult): FaceDetectResult["faces"][number] {
  return r.faces.reduce((a, b) => (b.score > a.score ? b : a));
}

function iou(a: FaceDetectResult["faces"][number], b: FaceDetectResult["faces"][number]): number {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const union = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return union > 0 ? inter / union : 0;
}

// copy of the master face assets without the derived file (recompute path)
function tmpModels(): string {
  const dir = join(mkdtempSync(join(tmpdir(), "f9-fold-")), "models");
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(MASTER.dir, "manifest.json"), join(dir, "manifest.json"));
  for (const name of [
    "face_detection_yunet_2026may.onnx",
    "face_detection_yunet_2023mar.onnx",
    "face_detection_yunet_2023mar_int8bq.onnx",
    "face_detection_yunet_2023mar_int8bq_folded.onnx",
  ]) {
    const src = join(MASTER.dir, name);
    copyFileSync(src, join(dir, name));
  }
  return dir;
}

const tmpRoot = mkdtempSync(join(tmpdir(), "f9-root-"));

let foldedSession: FaceSession; // auto-swapped int8bq session (runtime policy)
let floatSession: FaceSession; // float main asset comparator (fixed640)

before(async () => {
  foldedSession = await FaceSession.create({ variant: "int8bq" });
  floatSession = await FaceSession.create({ variant: "fixed640" });
});

after(async () => {
  await foldedSession.dispose();
  await floatSession.dispose();
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe("ticket F9: int8bq offline dequantization fold", () => {
  test("fold is deterministic and structurally clean", () => {
    const first = foldBlockQuantizedOnnx(new Uint8Array(SOURCE));
    const second = foldBlockQuantizedOnnx(new Uint8Array(SOURCE));
    assert.equal(Buffer.compare(Buffer.from(first.model), Buffer.from(second.model)), 0, "same bytes");
    assert.equal(first.folded.length, 64, "all blocked DQ nodes folded");
    const blockSizes = [...new Set(first.folded.map((f) => f.blockSize))].sort((a, b) => a - b);
    assert.deepEqual(blockSizes, [9, 16, 27, 32, 64]);

    const graphOf = (buf: Uint8Array) => {
      const graph = parseFields(buf).find((f) => f.field === 7)!.bytes!;
      const fields = parseFields(graph);
      const nodes = fields.filter((f) => f.field === 1).map((f) => parseIntNode(f.bytes!));
      const blocked = nodes.filter((n) => n.opType === "DequantizeLinear" && (n.intAttrs.block_size ?? 0) >= 1);
      const inits = fields.filter((f) => f.field === 5).map((f) => parseTensor(f.bytes!));
      const inputs = fields.filter((f) => f.field === 11).map((f) => parseFields(f.bytes!).find((x) => x.field === 1)!.bytes!);
      const outputs = fields.filter((f) => f.field === 12).map((f) => parseFields(f.bytes!).find((x) => x.field === 1)!.bytes!);
      const text = new TextDecoder();
      return { fields, nodes, blocked, inits, inputs: inputs.map((b) => text.decode(b)), outputs: outputs.map((b) => text.decode(b)) };
    };
    const srcGraph = graphOf(new Uint8Array(SOURCE));
    const outGraph = graphOf(first.model);
    assert.equal(outGraph.blocked.length, 0, "no blocked DequantizeLinear remains");
    assert.equal(outGraph.nodes.length, srcGraph.nodes.length - first.folded.length, "only the DQ nodes removed");
    assert.deepEqual(outGraph.inputs, srcGraph.inputs, "graph inputs unchanged");
    assert.deepEqual(outGraph.outputs, srcGraph.outputs, "graph outputs unchanged");
    assert.equal(
      outGraph.inits.length,
      srcGraph.inits.length - 3 * first.folded.length + first.folded.length,
      "each fold consumes x/scale/zero-point initializers and appends one float initializer",
    );
    for (const f of first.folded) {
      const t = outGraph.inits.find((x) => x.name === f.output);
      assert.ok(t !== undefined && t.dataType === 1, `folded float init ${f.output} present`);
    }
    // model-level fields preserved (producer/opset/ir_version)
    const srcModel = parseFields(new Uint8Array(SOURCE)).filter((f) => f.field !== 7);
    const outModel = parseFields(first.model).filter((f) => f.field !== 7);
    assert.deepEqual(outModel, srcModel, "non-graph model fields byte-preserved");
  });

  test("folded weights match the float master within int8 quantization error", () => {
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
    const result = foldBlockQuantizedOnnx(new Uint8Array(SOURCE));
    const foldedInits = initOf(result.model);
    let compared = 0;
    let worst = 0;
    let worstName = "";
    for (const f of result.folded) {
      const base = f.output.replace("_dequantized", "");
      const ref = floatInits.get(base);
      const got = foldedInits.get(f.output);
      assert.ok(ref !== undefined && got !== undefined, `float master has ${base}`);
      assert.equal(got!.data.length, ref!.data.length);
      let num = 0;
      let den = 0;
      for (let i = 0; i < ref!.data.length; i += 1) {
        const d = got!.data[i]! - ref!.data[i]!;
        assert.ok(Number.isFinite(got!.data[i]!), `finite folded value at ${f.output}[${i}]`);
        num += d * d;
        den += ref!.data[i]! * ref!.data[i]!;
      }
      const rel = den > 0 ? Math.sqrt(num / den) : 0;
      compared += 1;
      if (rel > worst) {
        worst = rel;
        worstName = base;
      }
    }
    assert.equal(compared, 64, "every folded tensor cross-checked");
    assert.ok(worst < 0.02, `worst relL2 ${worst.toFixed(6)} (${worstName}) < 0.02`);
  });

  test("runtime auto-swap: native-first attempt, CPU EP canary fails, folded asset serves (face_model_variant_folded)", () => {
    // onnxruntime is pinned at 1.31.1 (package.json optionalDependencies):
    // the CPU EP resolves the blocked graph at create time and rejects it at
    // run time, so the int8bq session deterministically auto-swaps here.
    assert.equal(foldedSession.modelVariant, "int8bq");
    assert.equal(foldedSession.modelResolvedVia, "folded");
    assert.equal(foldedSession.modelFoldNote, "face_model_variant_folded");
    assert.match(foldedSession.modelFoldReason ?? "", /DequantizeLinear|block_size/i);
    // native path stays default for executable assets
    assert.equal(floatSession.modelResolvedVia, "native");
    assert.equal(floatSession.modelFoldNote, null);
  });

  test("derived asset detects on synthetic fixtures, matching the float main asset", async () => {
    const single = faceCanvas(480, [{ cx: 240, cy: 250, fw: 95, fh: 120 }]);
    const f = await foldedSession.detect(single);
    const m = await floatSession.detect(single);
    assert.equal(f.variant, "int8bq");
    assert.equal(f.resolvedVia, "folded");
    assert.equal(f.foldNote, "face_model_variant_folded");
    assert.ok(f.faces.length >= 1, `folded detects (${f.faces.length})`);
    assert.ok(m.faces.length >= 1, "float detects");
    const fb = bestFace(f);
    const mb = bestFace(m);
    assert.ok(fb.score >= 0.7, `folded score ${fb.score}`);
    assert.ok(iou(fb, mb) >= 0.85, `box agreement IoU ${iou(fb, mb).toFixed(3)}`);
    assert.ok(Math.abs(fb.score - mb.score) < 0.1, `score delta ${Math.abs(fb.score - mb.score).toFixed(4)} < 0.1`);

    const pair = faceCanvas(800, [
      { cx: 200, cy: 200, fw: 70, fh: 90 },
      { cx: 600, cy: 200, fw: 70, fh: 90 },
    ]);
    const fp = await foldedSession.detect(pair);
    const mp = await floatSession.detect(pair);
    assert.ok(fp.faces.length >= 2, `folded finds both (${fp.faces.length})`);
    assert.ok(mp.faces.length >= 2, "float finds both");

    const blank = blankCanvas(480, 480);
    const fb0 = await foldedSession.detect(blank);
    const mb0 = await floatSession.detect(blank);
    assert.equal(fb0.faces.length, 0, "folded: blank stays zero");
    assert.equal(mb0.faces.length, 0, "float: blank stays zero");
  });

  test("compose receipt carries the folded annotation honestly", async () => {
    const png = faceCanvas(480, [{ cx: 240, cy: 250, fw: 95, fh: 120 }]);
    const out = await scrubImageFaces(foldedSession, png, {});
    assert.equal(out.receipt.variant, "int8bq");
    assert.equal(out.receipt.modelResolvedVia, "folded");
    assert.equal(out.receipt.modelFoldNote, "face_model_variant_folded");
    assert.ok(out.receipt.counts.facesMasked >= 1);
  });

  test("derived asset pin: missing → deterministic recompute; tampered → named rejection; stale fold → named rejection", async () => {
    const dir = tmpModels();
    unlinkSync(join(dir, FOLDED_PIN.repoPath));
    const source = await resolveFaceModels({ modelsDir: dir });
    assert.equal(source.folded!.path, null, "derived file absent at resolution");
    const made = ensureFoldedModel(dir, source.files.int8bq, source.folded!.pin);
    assert.equal(made.recomputed, true, "recomputed from the pinned source");
    assert.equal(made.sha256, FOLDED_PIN.sha256, "recomputation matches the pin");
    const again = ensureFoldedModel(dir, source.files.int8bq, source.folded!.pin);
    assert.equal(again.recomputed, false, "existing file verified, not recomputed");

    // tampered derived byte → named rejection at resolution
    const buf = readFileSync(join(dir, FOLDED_PIN.repoPath));
    buf[100] ^= 0xff;
    writeFileSync(join(dir, FOLDED_PIN.repoPath), buf);
    await assert.rejects(
      () => resolveFaceModels({ modelsDir: dir }),
      (err: Error) => {
        assert.equal(err.name, "FaceModelUnavailableError");
        assert.match(err.message, new RegExp(`face_model_fold_mismatch:${FOLDED_PIN.repoPath.replace(/\./g, "\\.")}`));
        return true;
      },
    );
  });

  test("bidirectional bind: derived record naming different source bytes fails closed", async () => {
    const dir = tmpModels();
    const manifestPath = join(dir, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const pin = manifest.face.files.find((f: { repo_path: string }) => f.repo_path === FOLDED_PIN.repoPath);
    pin.source_sha256 = "00".repeat(32);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await assert.rejects(
      () => resolveFaceModels({ modelsDir: dir }),
      (err: Error) => {
        assert.equal(err.name, "FaceModelUnavailableError");
        assert.match(err.message, new RegExp(`face_model_fold_source_mismatch:${FOLDED_PIN.repoPath.replace(/\./g, "\\.")}`));
        return true;
      },
    );
  });

  test("stale fold algorithm version fails closed before any recompute", () => {
    assert.throws(
      () =>
        ensureFoldedModel(MASTER.dir, MASTER.files.int8bq, {
          repoPath: FOLDED_PIN.repoPath,
          sha256: FOLDED_PIN.sha256,
          sourceSha256: FOLDED_PIN.sourceSha256,
          fold: "dequantize-block-fold-v0",
        }),
      (err: Error) => {
        assert.equal(err.name, "FoldError");
        assert.match(err.message, /face_model_fold_stale/);
        return true;
      },
    );
  });

  test("garbage input fails closed with a named proto error", () => {
    const garbage = new Uint8Array(4096);
    let seed = 12345;
    for (let i = 0; i < garbage.length; i += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      garbage[i] = (seed >> 16) & 0xff;
    }
    assert.throws(
      () => foldBlockQuantizedOnnx(garbage),
      (err: Error) => err.name === "OnnxProtoError" || err.name === "FoldError",
    );
    assert.throws(() => foldBlockQuantizedOnnx(new Uint8Array(0)), OnnxProtoError);
  });

  test("fold algorithm version is the pinned contract", () => {
    assert.equal(FOLD_ALGORITHM, "dequantize-block-fold-v1");
  });
});
