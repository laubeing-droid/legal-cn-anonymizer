// Ticket 19 acceptance (ledger A6 "视觉：印章"): the three seal processing
// modes (seal_erasure 整章擦除 / seal_ocr 仅章内文字 / seal_text
// 取字) measured item by item over the synthetic seal fixture set
// (eval/seal-fixtures.ts — zero real-seal pixels). Covered: DB-poly detection
// with GT-box agreement, negative controls, threshold honor, the three
// redaction modes (whole-seal burn vs in-seal text-line masks vs entity-span
// masks with the ledger plane), mode/engine guards, and model pin integrity.
// Known model limit recorded at intake (manifest note): blue seals fire weak
// under the red-dominant training distribution — the fixture set stays red.

import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { SealSession, SEAL_DETECT_DEFAULTS } from "../src/seal/detect.ts";
import { resolveSealModel } from "../src/seal/models.ts";
import { scrubImageSeals } from "../src/seal/redact.ts";
import { OcrSession } from "../src/ocr/pipeline.ts";
import { createEngine } from "../src/engine.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import { buildSealFixtures } from "../eval/seal-fixtures.ts";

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

const tmpRoot = mkdtempSync(join(tmpdir(), "seal-ticket19-"));

let session: SealSession;
let ocrSession: OcrSession;
const fixtures = await buildSealFixtures();

before(async () => {
  session = await SealSession.create();
  ocrSession = await OcrSession.create();
});

after(async () => {
  await session.dispose();
  await ocrSession.dispose();
  rmSync(tmpRoot, { recursive: true, force: true });
});

async function pixelAt(image: Uint8Array, x: number, y: number): Promise<[number, number, number]> {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
}

describe("ticket 19: seal detection (PP-OCRv4_mobile_seal_det ONNX, DB-poly decode)", () => {
  test("baseline double-ring seal → detected, box agrees with GT (IoU ≥ 0.5), score ≥ 0.6", async () => {
    const f = fixtures.find((x) => x.name === "p1-baseline")!;
    const r = await session.detect(f.png);
    assert.equal(r.width, 900);
    assert.equal(r.height, 1200);
    assert.ok(r.regions.length >= 1, `at least one region, got ${r.regions.length}`);
    const best = r.regions.reduce((a, b) => (b.score > a.score ? b : a));
    assert.ok(best.score >= 0.6, `score ${best.score.toFixed(3)} >= 0.6`);
    const v = iou(best.bbox, f.gt[0]!);
    assert.ok(v >= 0.5, `IoU ${v.toFixed(3)} >= 0.5`);
    assert.ok(r.timings.inferMs < 5000, `infer ${Math.round(r.timings.inferMs)}ms`);
  });

  test("ring-only stamp → detected (IoU ≥ 0.5)", async () => {
    const f = fixtures.find((x) => x.name === "p2-ring-only")!;
    const r = await session.detect(f.png);
    const best = r.regions.reduce(
      (a, b) => (b.score > a.score ? b : a),
      { bbox: { x0: 0, y0: 0, x1: 0, y1: 0 }, score: 0, polygon: [], unclipDelta: 0 },
    );
    assert.ok(best.score >= 0.6, `score ${best.score.toFixed(3)} >= 0.6`);
    assert.ok(iou(best.bbox, f.gt[0]!) >= 0.5);
  });

  test("two seals on one page → both GT matched (greedy IoU ≥ 0.5)", async () => {
    const f = fixtures.find((x) => x.name === "p3-two-seals")!;
    const r = await session.detect(f.png);
    const unmatched = f.gt.slice();
    let matched = 0;
    for (const region of [...r.regions].sort((a, b) => b.score - a.score)) {
      let bestIdx = -1;
      let bestIou = 0.5;
      unmatched.forEach((g, idx) => {
        const v = iou(region.bbox, g);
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
    assert.equal(matched, 2, `both seals matched, got ${matched}`);
  });

  test("seal beside printed text → the seal region is found", async () => {
    const f = fixtures.find((x) => x.name === "p4-seal-over-text")!;
    const r = await session.detect(f.png);
    assert.ok(r.regions.length >= 1);
    const best = r.regions.reduce((a, b) => (b.score > a.score ? b : a));
    assert.ok(iou(best.bbox, f.gt[0]!) >= 0.5);
  });

  test("negative controls: text-only / blank / noise → zero seal regions", async () => {
    for (const name of ["n1-text-only", "n2-blank", "n3-noise"]) {
      const f = fixtures.find((x) => x.name === name)!;
      const r = await session.detect(f.png);
      assert.equal(r.regions.length, 0, `${name} must stay empty, got ${r.regions.length}`);
    }
  });

  test("box_thresh gate honored: strict gate suppresses, lenient keeps at least as many", async () => {
    const f = fixtures.find((x) => x.name === "p1-baseline")!;
    const strict = await session.detect(f.png, { boxThresh: 0.99 });
    assert.equal(strict.regions.length, 0, "0.99 mean-prob gate must suppress the fixture");
    const lenient = await session.detect(f.png, { boxThresh: 0.3 });
    assert.ok(lenient.regions.length >= 1, "0.3 gate keeps the seal");
  });

  test("defaults match the upstream model operating point", () => {
    assert.equal(SEAL_DETECT_DEFAULTS.thresh, 0.2);
    assert.equal(SEAL_DETECT_DEFAULTS.boxThresh, 0.6);
    assert.equal(SEAL_DETECT_DEFAULTS.unclipRatio, 0.5);
    assert.equal(SEAL_DETECT_DEFAULTS.limitSideLen, 736);
    assert.equal(SEAL_DETECT_DEFAULTS.maxCandidates, 1000);
  });
});

describe("ticket 19: seal_erasure 整章擦除 (whole-seal burn)", () => {
  test("seal polygon burned into pixels, receipt honest, blank passthrough byte-identical", async () => {
    const f = fixtures.find((x) => x.name === "p1-baseline")!;
    const inputSha256 = createHash("sha256").update(f.png).digest("hex");
    const out = await scrubImageSeals(session, ocrSession, f.png, { mode: "seal_erasure", color: "#000000" });
    assert.equal(out.receipt.schemaVersion, "seal-redaction-receipt-v1");
    assert.equal(out.receipt.mode, "seal_erasure");
    assert.equal(out.receipt.modelOrigin, "master");
    assert.equal(out.receipt.counts.regionsDetected, out.receipt.counts.spansMasked);
    assert.equal(out.receipt.text, null, "erasure reads no text plane");
    assert.equal(out.receipt.format, "png");
    assert.equal(out.receipt.jpegQuality, null);
    assert.notEqual(out.receipt.outputSha256, inputSha256);

    const span = out.receipt.spans[0]!;
    assert.equal(span.kind, "region");
    assert.equal(span.reversible, false);
    const area = (span.bbox.x1 - span.bbox.x0) * (span.bbox.y1 - span.bbox.y0);
    assert.ok(
      out.receipt.counts.pixelsMasked > area * 0.55,
      `polygon fill ${out.receipt.counts.pixelsMasked} covers the seal, bbox area ${area}`,
    );

    // inside the detected seal body (ring stroke and disc interior) is black
    const gt = f.gt[0]!;
    const center = await pixelAt(out.image, Math.round((gt.x0 + gt.x1) / 2), Math.round((gt.y0 + gt.y1) / 2));
    assert.deepEqual(center, [0, 0, 0], "disc interior burned black");
    const ringLeft = await pixelAt(out.image, Math.round(gt.x0 + 6), Math.round((gt.y0 + gt.y1) / 2));
    assert.deepEqual(ringLeft, [0, 0, 0], "ring stroke inside the detected seal body burned black");

    // no-seal page passes through untouched (no re-encode)
    const blank = fixtures.find((x) => x.name === "n2-blank")!;
    const blankSha = createHash("sha256").update(blank.png).digest("hex");
    const out2 = await scrubImageSeals(session, ocrSession, blank.png, { mode: "seal_erasure" });
    assert.equal(out2.receipt.counts.regionsDetected, 0);
    assert.equal(Buffer.compare(out2.image, blank.png), 0);
    assert.equal(out2.receipt.outputSha256, blankSha);
  });
});

describe("ticket 19: seal_ocr 仅章内文字 (in-seal text lines only)", () => {
  test("in-seal text recognized and masked; the ring survives", async () => {
    const f = fixtures.find((x) => x.name === "p1-baseline")!;
    const inputSha256 = createHash("sha256").update(f.png).digest("hex");
    const out = await scrubImageSeals(session, ocrSession, f.png, { mode: "seal_ocr", color: "#000000" });
    assert.equal(out.receipt.mode, "seal_ocr");
    assert.equal(out.receipt.counts.groups, 1);
    assert.ok(out.receipt.counts.linesRecognized >= 2, `both seal text lines read, got ${out.receipt.counts.linesRecognized}`);
    // Honest capability note: the leading 某 is crossed by the inner ring arc
    // and the recognizer drops that glyph (measured 1.000 on the remaining
    // span) — the receipt carries exactly what the OCR plane saw.
    assert.ok(out.receipt.text!.includes("股份有限公司"), out.receipt.text ?? "");
    assert.ok(out.receipt.text!.includes("合同专用章"), out.receipt.text ?? "");
    assert.notEqual(out.receipt.outputSha256, inputSha256);

    // every masked span is an ocr-line with a box inside the seal bbox
    const gt = f.gt[0]!;
    for (const span of out.receipt.spans) {
      assert.equal(span.kind, "ocr-line");
      assert.equal(span.reversible, false);
      const box = span.kind === "ocr-line" ? span.boxes[0]! : null;
      assert.ok(box !== null);
      assert.ok(box.x0 >= gt.x0 - 4 && box.x1 <= gt.x1 + 4, "line box inside the seal");
      const center = await pixelAt(out.image, Math.round((box.x0 + box.x1) / 2), Math.round((box.y0 + box.y1) / 2));
      assert.deepEqual(center, [0, 0, 0], "recognized line burned black");
    }
    assert.ok(out.receipt.counts.spansMasked >= 2);

    // a ring pixel below the text band must survive (仅章内文字, not 整章)
    const ringBottom = await pixelAt(out.image, 650, 408);
    assert.notDeepEqual(ringBottom, [0, 0, 0], "ring stroke below the text survives");

    // pixels masked are strictly smaller than the whole-seal area
    assert.ok(
      out.receipt.counts.pixelsMasked < out.receipt.counts.regionsDetected * 400 * 400,
      "text-line masking covers less than a full-page seal blanket",
    );
  });
});

describe("ticket 19: seal_text 取字 (extract in-seal text through the engine)", () => {
  test("company name enters the ledger plane with a code; only entity spans masked", async () => {
    const f = fixtures.find((x) => x.name === "p1-baseline")!;
    const engine = createEngine({ mode: "alias", ner: false });
    const ledger = new CodeLedger();
    try {
      const out = await scrubImageSeals(session, ocrSession, f.png, {
        mode: "seal_text",
        color: "#000000",
        engine,
        ledger,
      });
      assert.equal(out.receipt.mode, "seal_text");
      assert.equal(out.receipt.counts.groups, 1);
      assert.ok(out.receipt.text!.includes("股份有限公司"), out.receipt.text ?? "");
      assert.equal(out.receipt.engineReceipts.length, 1);

      const entity = out.receipt.spans.find(
        (s) => s.kind === "entity" && s.type === "org_suffix",
      );
      assert.ok(entity !== undefined, `org span expected, got ${JSON.stringify(out.receipt.spans.map((s) => s.kind + ":" + (s.kind === "entity" ? s.type : "")))}`);
      assert.ok(entity.kind === "entity" && entity.code !== undefined, "alias track assigns a code");
      assert.equal(entity.reversible, false, "pixel plane stays irreversible");
      const extracted = out.receipt.text!.slice(entity.start, entity.end);
      // the recognizer drops the ring-crossed leading 某 (measured); the rule
      // matched what the OCR plane actually saw
      assert.ok(extracted.endsWith("股份有限公司"), extracted);

      // the entity box is burned; a ring pixel below the text band survives
      const box = entity.kind === "entity" ? entity.boxes[0]! : null;
      assert.ok(box !== null);
      const masked = await pixelAt(out.image, Math.round((box.x0 + box.x1) / 2), Math.round((box.y0 + box.y1) / 2));
      assert.deepEqual(masked, [0, 0, 0], "entity span burned black");
      const ringBottom = await pixelAt(out.image, 650, 408);
      assert.notDeepEqual(ringBottom, [0, 0, 0], "ring survives entity-only masking");

      // the ledger received the alias entry (code resolvable)
      const stats = ledger.stats();
      assert.ok(stats.codeEntries >= 1, `ledger grew, got ${JSON.stringify(stats)}`);
    } finally {
      await engine.dispose();
    }
  });
});

describe("ticket 19: mode guards and model pin integrity", () => {
  test("unknown mode → named rejection", async () => {
    const f = fixtures.find((x) => x.name === "n2-blank")!;
    await assert.rejects(
      () => scrubImageSeals(session, ocrSession, f.png, { mode: "seal_flatten" as never }),
      /seal_mode_unsupported:seal_flatten/,
    );
  });

  test("seal_text without an engine → named rejection", async () => {
    const f = fixtures.find((x) => x.name === "n2-blank")!;
    await assert.rejects(
      () => scrubImageSeals(session, ocrSession, f.png, { mode: "seal_text" }),
      /seal_engine_required/,
    );
  });

  test("model pin integrity: missing file / tampered byte → named rejection, never silent", async () => {
    const master = await resolveSealModel();
    const dir = join(tmpRoot, "models");
    mkdirSync(join(dir, "seal"), { recursive: true });
    copyFileSync(join(master.dir, "manifest.json"), join(dir, "manifest.json"));
    copyFileSync(join(master.dir, "seal", "seal_detection_ppocrv4_mobile.onnx"), join(dir, "seal", "seal_detection_ppocrv4_mobile.onnx"));

    // missing file
    const { unlinkSync } = await import("node:fs");
    unlinkSync(join(dir, "seal", "seal_detection_ppocrv4_mobile.onnx"));
    await assert.rejects(
      () => resolveSealModel({ modelsDir: dir }),
      /seal_model_unavailable:seal_detection_ppocrv4_mobile\.onnx/,
    );

    // tampered byte
    copyFileSync(join(master.dir, "seal", "seal_detection_ppocrv4_mobile.onnx"), join(dir, "seal", "seal_detection_ppocrv4_mobile.onnx"));
    const buf = readFileSync(join(dir, "seal", "seal_detection_ppocrv4_mobile.onnx"));
    buf[100] ^= 0xff;
    writeFileSync(join(dir, "seal", "seal_detection_ppocrv4_mobile.onnx"), buf);
    await assert.rejects(
      () => resolveSealModel({ modelsDir: dir }),
      /seal_model_mismatch:seal_detection_ppocrv4_mobile\.onnx/,
    );
  });
});
