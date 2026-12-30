// Ticket 17 acceptance: synthetic-image fixtures only (canvas-drawn face
// patterns — no real person imagery), full 实测 — YuNet ONNX (OpenCV Zoo
// official channel, hash-locked in models/manifest.json "face" section) via
// onnxruntime-node: detection (box/score/5 landmarks), negative controls
// (blank/noise/text → zero), max-side cap mapping, fixed-640 letterbox
// variant, int8bq named fail-closed, model pin integrity (missing/tampered →
// named rejection), and the face redaction compose (ticket-9 pixel masker).

import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import sharp from "sharp";
import { FaceSession, type FaceDetectResult } from "../src/face/yunet.ts";
import { resolveFaceModels } from "../src/face/models.ts";
import { scrubImageFaces } from "../src/face/redact.ts";

// One synthetic drawn-face pattern (procedural: skin-gradient oval + hair +
// eyes + brows + mouth; YuNet fires on it at score ≥0.8 — pinned empirically
// in this repo against the in-repo model).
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
  ctx.fillStyle = "#2b2b2b"; // hair behind head
  ctx.beginPath();
  ctx.ellipse(cx, cy - fh * 0.35, fw * 1.18, fh * 1.05, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = g; // skin
  ctx.beginPath();
  ctx.ellipse(cx, cy, fw, fh, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#2b2b2b"; // hairline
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

function faceCanvas(size: number, bg: string, faces: { cx: number; cy: number; fw: number; fh: number }[]): Uint8Array {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = bg;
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

function textCanvas(): Uint8Array {
  const canvas = createCanvas(1100, 400);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 1100, 400);
  ctx.fillStyle = "#000000";
  ctx.font = "36px sans-serif";
  ctx.fillText("身份证号：110105199003074210", 60, 80);
  ctx.fillText("联系电话：13800138000", 60, 160);
  return new Uint8Array(canvas.toBuffer("image/png"));
}

function iou(a: FaceDetectResult["faces"][number], b: FaceDetectResult["faces"][number]): number {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const union = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return union > 0 ? inter / union : 0;
}

const tmpRoot = mkdtempSync(join(tmpdir(), "face-ticket17-"));

let session: FaceSession;

before(async () => {
  session = await FaceSession.create();
});

after(async () => {
  await session.dispose();
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe("ticket 17: YuNet face detection (OpenCV Zoo ONNX)", () => {
  test("synthetic face fixture → detected: box on the face, score ≥0.8, 5 landmarks", async () => {
    const png = faceCanvas(480, "#e8e8e8", [{ cx: 240, cy: 250, fw: 95, fh: 120 }]);
    const r = await session.detect(png);
    assert.equal(r.width, 480);
    assert.equal(r.height, 480);
    assert.equal(r.scaleFactor, 1);
    assert.equal(r.variant, "dynamic");
    assert.ok(r.faces.length >= 1, "at least one face");
    const best = r.faces.reduce((a, b) => (b.score > a.score ? b : a));
    assert.ok(best.score >= 0.8, `score ${best.score} >= 0.8`);
    // box covers the drawn face core and stays inside the canvas
    assert.ok(best.x0 <= 220 && best.x1 >= 280, `box x ${best.x0}..${best.x1} covers face`);
    assert.ok(best.y0 <= 220 && best.y1 >= 300, `box y ${best.y0}..${best.y1} covers face`);
    assert.ok(best.x0 >= 0 && best.y0 >= 0 && best.x1 <= 480 && best.y1 <= 480, "box inside canvas");
    assert.equal(best.landmarks.length, 5);
    const mx = (best.x1 - best.x0) * 0.3;
    const my = (best.y1 - best.y0) * 0.3;
    for (const lm of best.landmarks) {
      assert.ok(
        lm.x >= best.x0 - mx && lm.x <= best.x1 + mx && lm.y >= best.y0 - my && lm.y <= best.y1 + my,
        `landmark ${lm.x},${lm.y} near box`,
      );
    }
    assert.ok(r.timings.inferMs < 5000, `infer ${Math.round(r.timings.inferMs)}ms`);
  });

  test("negative controls: blank / seeded noise / text-only page → zero faces", async () => {
    assert.equal((await session.detect(blankCanvas(480, 480))).faces.length, 0);
    assert.equal((await session.detect(noiseCanvas(480, 480))).faces.length, 0);
    assert.equal((await session.detect(textCanvas())).faces.length, 0);
  });

  test("two synthetic faces → two distinct boxes (pair IoU < 0.5)", async () => {
    const png = faceCanvas(800, "#d0d0d0", [
      { cx: 200, cy: 200, fw: 70, fh: 90 },
      { cx: 600, cy: 200, fw: 70, fh: 90 },
    ]);
    const r = await session.detect(png);
    assert.ok(r.faces.length >= 2, `two faces, got ${r.faces.length}`);
    const top = [...r.faces].sort((a, b) => b.score - a.score).slice(0, 2);
    assert.ok(iou(top[0]!, top[1]!) < 0.5, `distinct boxes, IoU ${iou(top[0]!, top[1]!).toFixed(3)}`);
    for (const f of top) assert.ok(f.score >= 0.8);
  });

  test("max-side cap: 2400×1600 canvas → detection survives the downscale and maps back", async () => {
    const canvas = createCanvas(2400, 1600);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#e0e0e0";
    ctx.fillRect(0, 0, 2400, 1600);
    drawFaceAt(ctx, 1200, 800, 140, 180);
    const png = new Uint8Array(canvas.toBuffer("image/png"));
    const r = await session.detect(png);
    assert.ok(Math.abs(r.scaleFactor - 1280 / 2400) < 1e-3, `scaleFactor ${r.scaleFactor}`);
    assert.ok(r.faces.length >= 1, "face found under cap");
    const best = r.faces.reduce((a, b) => (b.score > a.score ? b : a));
    const cx = (best.x0 + best.x1) / 2;
    const cy = (best.y0 + best.y1) / 2;
    assert.ok(Math.abs(cx - 1200) < 80 && Math.abs(cy - 800) < 80, `center ${cx},${cy} near 1200,800`);
    assert.ok(best.score >= 0.7, `score ${best.score}`);
  });

  test("compose scrubImageFaces: face burned black, receipt honest, no-face pass-through byte-identical", async () => {
    const png = faceCanvas(480, "#e8e8e8", [{ cx: 240, cy: 250, fw: 95, fh: 120 }]);
    const inputSha256 = createHash("sha256").update(png).digest("hex");
    const out = await scrubImageFaces(session, png, { color: "#000000" });
    assert.equal(out.receipt.schemaVersion, "face-redaction-receipt-v1");
    assert.equal(out.receipt.variant, "dynamic");
    assert.equal(out.receipt.modelOrigin, "master");
    assert.equal(out.receipt.counts.facesDetected, out.receipt.counts.facesMasked);
    assert.ok(out.receipt.counts.facesMasked >= 1);
    assert.ok(out.receipt.counts.pixelsMasked > 0);
    assert.equal(out.receipt.spans[0]!.reversible, false);
    assert.ok(out.receipt.spans[0]!.score >= 0.8);
    assert.equal(out.receipt.spans[0]!.landmarks.length, 5);
    assert.notEqual(out.receipt.outputSha256, inputSha256);
    // face center is now black
    const { data, info } = await sharp(out.image).raw().toBuffer({ resolveWithObject: true });
    const i = (250 * info.width + 240) * info.channels;
    assert.deepEqual([data[i], data[i + 1], data[i + 2]], [0, 0, 0]);

    // no-face image passes through untouched (no re-encode)
    const blank = blankCanvas(480, 480);
    const blankSha = createHash("sha256").update(blank).digest("hex");
    const out2 = await scrubImageFaces(session, blank, {});
    assert.equal(out2.receipt.counts.facesMasked, 0);
    assert.equal(Buffer.compare(out2.image, blank), 0);
    assert.equal(out2.receipt.outputSha256, blankSha);
  });

  test("fixed640 variant: letterboxed 2023mar export still detects, coordinates map back", async () => {
    const fixed = await FaceSession.create({ variant: "fixed640" });
    try {
      const png = faceCanvas(480, "#e8e8e8", [{ cx: 240, cy: 250, fw: 95, fh: 120 }]);
      const r = await fixed.detect(png);
      assert.equal(r.variant, "fixed640");
      assert.ok(Math.abs(r.scaleFactor - 640 / 480) < 1e-3, `scaleFactor ${r.scaleFactor}`);
      assert.ok(r.faces.length >= 1);
      const best = r.faces.reduce((a, b) => (b.score > a.score ? b : a));
      assert.ok(best.score >= 0.8, `score ${best.score}`);
      assert.ok(best.x0 <= 220 && best.x1 >= 280 && best.y0 <= 220 && best.y1 >= 300, "box covers face after mapping back");
    } finally {
      await fixed.dispose();
    }
  });

  test("fixed slots letterbox non-square images to the full static 640×640 (bottom/right pad)", async () => {
    // 800×600: scale-to-fit gives 640×480 — the static export needs the
    // bottom/right padding carried to the full 640×640, not /32 rounding.
    const canvas = createCanvas(800, 600);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#e8e8e8";
    ctx.fillRect(0, 0, 800, 600);
    drawFaceAt(ctx, 400, 300, 95, 120);
    const png = new Uint8Array(canvas.toBuffer("image/png"));
    for (const variant of ["fixed640", "int8bq"] as const) {
      const session = await FaceSession.create({ variant });
      try {
        const r = await session.detect(png);
        assert.equal(r.variant, variant);
        assert.ok(Math.abs(r.scaleFactor - 0.8) < 1e-3, `${variant} scaleFactor ${r.scaleFactor}`);
        assert.ok(r.faces.length >= 1, `${variant} detects on non-square letterbox`);
        const best = r.faces.reduce((a, b) => (b.score > a.score ? b : a));
        // 0.8-gate fixtures use native-resolution canvases; this letterboxed
        // 76×96 model-space face lands lower — assert the default 0.6 gate.
        assert.ok(best.score >= 0.6, `${variant} score ${best.score}`);
        const cx = (best.x0 + best.x1) / 2;
        const cy = (best.y0 + best.y1) / 2;
        assert.ok(Math.abs(cx - 400) < 60 && Math.abs(cy - 300) < 60, `${variant} box center ${cx},${cy} near 400,300`);
      } finally {
        await session.dispose();
      }
    }
  });

  test("int8bq variant → executable via the ticket-F9 auto-swap (native-first, folded asset with named annotation)", async () => {
    // Was a named fail-closed until ticket F9 (owner ruling A6): the CPU EP
    // still cannot execute blocked DequantizeLinear, so create() now falls
    // through to the pinned folded derivation instead of rejecting.
    const session = await FaceSession.create({ variant: "int8bq" });
    try {
      const r = await session.detect(faceCanvas(480, "#e8e8e8", [{ cx: 240, cy: 250, fw: 95, fh: 120 }]));
      assert.equal(r.variant, "int8bq");
      assert.equal(r.resolvedVia, "folded");
      assert.equal(r.foldNote, "face_model_variant_folded");
      assert.ok(r.faces.length >= 1, "int8bq (folded) detects the synthetic face");
    } finally {
      await session.dispose();
    }
  });

  test("model pin integrity: missing file / tampered byte → named rejection, never silent", async () => {
    const master = await resolveFaceModels();
    const dir = join(tmpRoot, "models");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(master.dir, "manifest.json"), join(dir, "manifest.json"));
    for (const name of [
      "face_detection_yunet_2026may.onnx",
      "face_detection_yunet_2023mar.onnx",
      "face_detection_yunet_2023mar_int8bq.onnx",
    ]) {
      copyFileSync(join(master.dir, name), join(dir, name));
    }

    // missing file
    const { unlinkSync } = await import("node:fs");
    unlinkSync(join(dir, "face_detection_yunet_2023mar_int8bq.onnx"));
    await assert.rejects(
      () => resolveFaceModels({ modelsDir: dir }),
      /face_model_unavailable:face_detection_yunet_2023mar_int8bq\.onnx/,
    );

    // tampered byte
    copyFileSync(join(master.dir, "face_detection_yunet_2023mar_int8bq.onnx"), join(dir, "face_detection_yunet_2023mar_int8bq.onnx"));
    const buf = readFileSync(join(dir, "face_detection_yunet_2023mar_int8bq.onnx"));
    buf[100] ^= 0xff;
    writeFileSync(join(dir, "face_detection_yunet_2023mar_int8bq.onnx"), buf);
    await assert.rejects(
      () => resolveFaceModels({ modelsDir: dir }),
      /face_model_mismatch:face_detection_yunet_2023mar_int8bq\.onnx/,
    );
  });
});
