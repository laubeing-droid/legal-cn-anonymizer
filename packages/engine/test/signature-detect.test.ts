// Ticket 18 acceptance: signature detection actually measured (ledger A5
// "视觉：手写签名"), synthetic fixtures only (zero real-signature pixels —
// the same shared set the ticket-18 comparison ran, eval/signature-fixtures.ts).
// Covered: detection with GT-box agreement on positives (baseline / name
// overlap / two-spot page), negative controls (text / seal-only / blank /
// noise → zero), score-threshold honor, the redaction compose (ticket-9 pixel
// masker + signature-redaction-receipt-v1), and model pin integrity
// (missing/tampered → named rejection). The comparison itself (rtdetr vs
// YOLOS-tiny, 检出率/延迟/体积) is archived in
// eval/results/signature-comparison.json.

import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { SignatureSession, SIGNATURE_DETECT_DEFAULTS } from "../src/signature/detect.ts";
import { resolveSignatureModel } from "../src/signature/models.ts";
import { scrubImageSignatures } from "../src/signature/redact.ts";
import { buildSignatureFixtures } from "../eval/signature-fixtures.ts";

function iou(
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number },
): number {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const union = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return union > 0 ? inter / union : 0;
}

const tmpRoot = mkdtempSync(join(tmpdir(), "signature-ticket18-"));

let session: SignatureSession;
const fixtures = buildSignatureFixtures();

before(async () => {
  session = await SignatureSession.create();
});

after(async () => {
  await session.dispose();
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe("ticket 18: signature detection (comparison-winner YOLOS-tiny ONNX)", () => {
  test("baseline synthetic signature → detected, box agrees with GT (IoU ≥ 0.5), score ≥ 0.5", async () => {
    const f = fixtures.find((x) => x.name === "p1-baseline")!;
    const r = await session.detect(f.png);
    assert.equal(r.width, 900);
    assert.equal(r.height, 1200);
    assert.ok(r.signatures.length >= 1, `at least one signature, got ${r.signatures.length}`);
    const best = r.signatures.reduce((a, b) => (b.score > a.score ? b : a));
    assert.ok(best.score >= 0.5, `score ${best.score.toFixed(3)} >= 0.5`);
    const gt = f.gt[0]!;
    const v = iou(best, gt);
    assert.ok(v >= 0.5, `IoU ${v.toFixed(3)} >= 0.5`);
    assert.ok(r.timings.inferMs < 5000, `infer ${Math.round(r.timings.inferMs)}ms`);
  });

  test("name-overlap page → detected over the printed-name overlap (IoU ≥ 0.5)", async () => {
    const f = fixtures.find((x) => x.name === "p2-name-overlap")!;
    const r = await session.detect(f.png);
    const best = r.signatures.reduce(
      (a, b) => (b.score > a.score ? b : a),
      { x0: 0, y0: 0, x1: 0, y1: 0, score: 0 },
    );
    assert.ok(best.score >= 0.5, `score ${best.score.toFixed(3)} >= 0.5`);
    assert.ok(iou(best, f.gt[0]!) >= 0.5, "box agrees with GT under overlap");
  });

  test("two-signature page → both signing spots matched (2 GT, greedy IoU ≥ 0.5)", async () => {
    const f = fixtures.find((x) => x.name === "p9-two-signatures")!;
    const r = await session.detect(f.png);
    const unmatched = f.gt.slice();
    let matched = 0;
    for (const sig of [...r.signatures].sort((a, b) => b.score - a.score)) {
      let bestIdx = -1;
      let bestIou = 0.5;
      unmatched.forEach((g, idx) => {
        const v = iou(sig, g);
        if (v > bestIou) {
          bestIou = v;
          bestIdx = idx;
        }
      });
      if (bestIdx >= 0) {
        matched += 1;
        unmatched.splice(bestIdx, 1);
      }
    }
    assert.equal(matched, 2, `both signatures matched, got ${matched}`);
  });

  test("negative controls: text-only / seal-only / blank / noise → zero signatures", async () => {
    for (const name of ["n1-text-only", "n2-seal-only", "n3-blank", "n4-noise"]) {
      const f = fixtures.find((x) => x.name === name)!;
      const r = await session.detect(f.png);
      assert.equal(r.signatures.length, 0, `${name} must stay empty, got ${r.signatures.length}`);
    }
  });

  test("score threshold honored: 0.9 gate suppresses the borderline detections", async () => {
    const f = fixtures.find((x) => x.name === "p1-baseline")!;
    const strict = await session.detect(f.png, { scoreThreshold: 0.9 });
    for (const sig of strict.signatures) assert.ok(sig.score >= 0.9);
    const lenient = await session.detect(f.png, { scoreThreshold: 0.2 });
    assert.ok(lenient.signatures.length >= strict.signatures.length, "lower gate → at least as many");
  });

  test("compose scrubImageSignatures: signature burned black, receipt honest, empty pass-through byte-identical", async () => {
    const f = fixtures.find((x) => x.name === "p1-baseline")!;
    const inputSha256 = createHash("sha256").update(f.png).digest("hex");
    const out = await scrubImageSignatures(session, f.png, { color: "#000000" });
    assert.equal(out.receipt.schemaVersion, "signature-redaction-receipt-v1");
    assert.equal(out.receipt.variant, "yolos-tiny");
    assert.equal(out.receipt.modelOrigin, "master");
    assert.ok(out.receipt.counts.signaturesDetected >= 1);
    assert.equal(out.receipt.counts.signaturesDetected, out.receipt.counts.signaturesMasked);
    assert.ok(out.receipt.counts.pixelsMasked > 0);
    assert.equal(out.receipt.spans[0]!.reversible, false);
    assert.ok(out.receipt.spans[0]!.score >= 0.5);
    assert.notEqual(out.receipt.outputSha256, inputSha256);
    // ink center is now black
    const gt = f.gt[0]!;
    const { data, info } = await sharp(out.image).raw().toBuffer({ resolveWithObject: true });
    const cx = Math.round((gt.x0 + gt.x1) / 2);
    const cy = Math.round((gt.y0 + gt.y1) / 2);
    const i = (cy * info.width + cx) * info.channels;
    assert.deepEqual([data[i], data[i + 1], data[i + 2]], [0, 0, 0]);

    // no-signature image passes through untouched (no re-encode)
    const blank = fixtures.find((x) => x.name === "n3-blank")!;
    const blankSha = createHash("sha256").update(blank.png).digest("hex");
    const out2 = await scrubImageSignatures(session, blank.png, {});
    assert.equal(out2.receipt.counts.signaturesMasked, 0);
    assert.equal(Buffer.compare(out2.image, blank.png), 0);
    assert.equal(out2.receipt.outputSha256, blankSha);
  });

  test("model pin integrity: missing file / tampered byte → named rejection, never silent", async () => {
    const master = await resolveSignatureModel();
    // Same layout as the repo master: <tmp>/models/manifest.json + <tmp>/models/signature/<file>
    const dir = join(tmpRoot, "models");
    mkdirSync(join(dir, "signature"), { recursive: true });
    copyFileSync(join(master.dir, "manifest.json"), join(dir, "manifest.json"));
    copyFileSync(join(master.dir, "signature", "signature_detection_yolos_tiny.onnx"), join(dir, "signature", "signature_detection_yolos_tiny.onnx"));

    // missing file
    const { unlinkSync } = await import("node:fs");
    unlinkSync(join(dir, "signature", "signature_detection_yolos_tiny.onnx"));
    await assert.rejects(
      () => resolveSignatureModel({ modelsDir: dir }),
      /signature_model_unavailable:signature_detection_yolos_tiny\.onnx/,
    );

    // tampered byte
    copyFileSync(join(master.dir, "signature", "signature_detection_yolos_tiny.onnx"), join(dir, "signature", "signature_detection_yolos_tiny.onnx"));
    const buf = readFileSync(join(dir, "signature", "signature_detection_yolos_tiny.onnx"));
    buf[100] ^= 0xff;
    writeFileSync(join(dir, "signature", "signature_detection_yolos_tiny.onnx"), buf);
    await assert.rejects(
      () => resolveSignatureModel({ modelsDir: dir }),
      /signature_model_mismatch:signature_detection_yolos_tiny\.onnx/,
    );
  });

  test("defaults match the comparison operating point", () => {
    assert.equal(SIGNATURE_DETECT_DEFAULTS.scoreThreshold, 0.5);
    assert.equal(SIGNATURE_DETECT_DEFAULTS.nmsThreshold, 0.5);
    assert.equal(SIGNATURE_DETECT_DEFAULTS.areaRatioMax, 0.25);
  });
});
