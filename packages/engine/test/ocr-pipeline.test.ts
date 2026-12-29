// Ticket 16 acceptance: synthetic-image fixtures (text rendered to PNG with
// the in-repo NotoSansSC font), full chain 实测 — OCR (PP-OCRv6 det/cls/rec
// ONNX via onnxruntime-node) → recognition (engine detection on the OCR text)
// → correction evidence chain (candidates/evidence/geometry + three scopes)
// → checkpoint resume → pixel masks. All materials synthetic.

import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import sharp from "sharp";
import { OcrSession, ocrSpanBoxes } from "../src/ocr/pipeline.ts";
import { resolveOcrModels, OcrModelUnavailableError } from "../src/ocr/models.ts";
import {
  autoCorrect,
  autoCorrectConfusables,
  autoCorrectLexicon,
  autoCorrectRepeatDigits,
  applyManualCorrection,
  applyProjectCorrections,
  emptyCorrectionChain,
  loadCorrectionChain,
  ProjectCorrectionStore,
  saveCorrectionChain,
  stripCorrectionSurfaces,
  CORRECTION_CHAIN_FILENAME,
  PROJECT_CORRECTIONS_FILENAME,
} from "../src/ocr/correction.ts";
import {
  CHECKPOINT_FILENAME,
  OcrCheckpointError,
  OcrCheckpointStore,
  runWithCheckpoint,
} from "../src/ocr/checkpoint.ts";
import { scrubImageOcr } from "../src/ocr/redact.ts";
import { createEngine } from "../src/engine.ts";
import type { PixelBox } from "../src/ocr/det.ts";
import type { OcrImageResult } from "../src/ocr/pipeline.ts";

// Ticket F7: the font master lives under models/ (model-release channel
// asset), no longer in the package assets — the OCR fixture registers it from
// the master copy directly (whole-file use, canvas glyph rendering).
const FONT_PATH = fileURLToPath(
  new URL("../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", import.meta.url),
);
GlobalFonts.registerFromPath(FONT_PATH, "NotoSansSC");

async function renderLines(lines: readonly string[], fontSize = 36): Promise<Uint8Array> {
  const W = 1100;
  const rowH = Math.round(fontSize * 1.9);
  const H = rowH * lines.length + rowH;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#000000";
  ctx.font = `${fontSize}px NotoSansSC`;
  lines.forEach((line, i) => {
    ctx.fillText(line, 60, rowH * (i + 1));
  });
  return new Uint8Array(await canvas.encode("png"));
}

const CLEAN_LINES = [
  "身份证号：110105199003074210",
  "联系电话：13800138000",
  "银行卡号：6222020200112230",
  "当事人张三",
] as const;
const CLEAN_TEXT = CLEAN_LINES.join("\n");

const tmpRoot = mkdtempSync(join(tmpdir(), "ocr-ticket16-"));

after(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

function fakeLines(texts: readonly string[]): {
  text: string;
  lines: { text: string; box: PixelBox; alternatives: { char: string; prob: number }[][] }[];
  lineStarts: number[];
} {
  const lines = texts.map((text, i) => ({
    text,
    box: { x0: 60, y0: 40 * (i + 1), x1: 60 + text.length * 30, y1: 40 * (i + 1) + 36 },
    alternatives: [],
  }));
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.text.length + 1;
  }
  return { text: lines.map((l) => l.text).join("\n"), lines, lineStarts };
}

async function samplePixels(png: Uint8Array): Promise<sharp.RawData> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  return { data, info } as unknown as sharp.RawData;
}

describe("ticket 16: OCR pipeline (det/cls/rec ONNX)", () => {
  test("rendered fixture → lines, text, offsets, boxes end-to-end", async () => {
    const session = await OcrSession.create();
    try {
      const png = await renderLines(CLEAN_LINES);
      const result = await session.ocrImage(png);
      assert.equal(result.lines.length, 4);
      assert.equal(result.text, CLEAN_TEXT);
      // line offsets: each line follows the previous + "\n"
      let offset = 0;
      for (let i = 0; i < result.lines.length; i += 1) {
        assert.equal(result.lineStarts[i], offset);
        offset += result.lines[i]!.text.length + 1;
      }
      // recognition confidence and pixel geometry sanity
      for (const line of result.lines) {
        assert.ok(line.score >= 0.95, `line score ${line.score}`);
        assert.ok(line.box.x1 > line.box.x0 && line.box.y1 > line.box.y0);
        assert.ok(line.box.x1 <= result.width && line.box.y1 <= result.height);
        assert.equal(line.angleFlipped, false);
      }
      // reading order: top → bottom
      for (let i = 1; i < result.lines.length; i += 1) {
        assert.ok(result.lines[i]!.box.y0 >= result.lines[i - 1]!.box.y0);
      }
      // span 对齐: the phone span maps to a box inside the phone line box
      const phoneStart = CLEAN_TEXT.indexOf("13800138000");
      const boxes = ocrSpanBoxes(result, phoneStart, phoneStart + 11);
      assert.equal(boxes.length, 1);
      const phoneLine = result.lines[1]!.box;
      assert.ok(boxes[0]!.y0 >= phoneLine.y0 - 2 && boxes[0]!.y1 <= phoneLine.y1 + 2);
      assert.ok(boxes[0]!.x0 >= phoneLine.x0 && boxes[0]!.x1 <= phoneLine.x1 + 2);
      assert.ok(result.timings.detMs > 0 && result.timings.recMs > 0);
      await assert.rejects(session.ocrImage(png, { det: { maxCandidates: 3 } }),
        /ocr_candidate_limit_exceeded/);
    } finally {
      await session.dispose();
    }
  });

  test("OCR text feeds engine detection: rules + NER on the recognized text", async () => {
    const session = await OcrSession.create();
    const engine = createEngine({ mode: "partial", ner: true });
    try {
      const png = await renderLines(CLEAN_LINES);
      const result = await session.ocrImage(png);
      const detection = await engine.detectText(result.text);
      const types = detection.spans.map((s) => `${s.type}@${s.start}-${s.end}`);
      // deterministic rule hits on the recognized text (ticket-2 rules)
      assert.ok(types.includes("id_card@5-23"), types.join(","));
      assert.ok(types.includes("phone@29-40"), types.join(","));
      assert.ok(types.includes("bank_card@46-62"), types.join(","));
      // the NER lane reads the name from the OCR text
      const name = detection.spans.find((s) => s.type === "name");
      assert.ok(name !== undefined, types.join(","));
      assert.equal(result.text.slice(name.start, name.end), "张三");
    } finally {
      await engine.dispose();
      await session.dispose();
    }
  });
});

describe("ticket 16: correction evidence chain (candidates/evidence/geometry)", () => {
  test("confusable pass: checksum-gated correction + candidate-only fallback", () => {
    // ID run with letter confusables — corrected form passes mod-11 → applied.
    const input = fakeLines(["证件号：110105199O0307421O"]);
    const pass = autoCorrectConfusables(input);
    assert.equal(pass.text, "证件号：110105199003074210");
    assert.equal(pass.chain.entries.length, 1);
    const entry = pass.chain.entries[0]!;
    assert.equal(entry.applied, true);
    assert.equal(entry.evidence.kind, "checksum_pass");
    assert.ok(entry.evidence.detail.includes("id_mod11"));
    assert.equal(entry.before, "110105199O0307421O");
    assert.equal(entry.after, "110105199003074210");
    // candidates: the corrected form (multi-char candidates are chain-only)
    assert.ok(entry.candidates.includes("110105199003074210"));
    // geometry: a real pixel box on the line
    assert.ok(entry.geometry.box !== null);
    assert.ok(entry.geometry.box!.x1 > entry.geometry.box!.x0);
    assert.equal(entry.lineIndex, 0);
    // non-checksumable run: stays candidate-only (honest, no silent guessing)
    const weak = autoCorrectConfusables(fakeLines(["发票号：123O456O"]));
    assert.equal(weak.text, "发票号：123O456O");
    assert.equal(weak.chain.entries.length, 1);
    assert.equal(weak.chain.entries[0]!.applied, false);
    assert.equal(weak.chain.entries[0]!.evidence.kind, "confusable_in_digit_run");
    assert.ok(weak.chain.entries[0]!.candidates.includes("12304560"));
  });

  test("repeat_digits pass: doubled-pair collapse validated by checksum", () => {
    const input = fakeLines(["身份证号：1101051990030742100"]);
    const pass = autoCorrectRepeatDigits(input);
    assert.equal(pass.text, "身份证号：110105199003074210");
    const entry = pass.chain.entries[0]!;
    assert.equal(entry.applied, true);
    assert.equal(entry.evidence.kind, "repeat_digits");
    assert.ok(entry.evidence.detail.includes("id_mod11"));
    assert.equal(entry.before, "1101051990030742100");
    assert.equal(entry.after, "110105199003074210");
    assert.ok(entry.geometry.box !== null);
  });

  test("lexicon pass: single-substitution candidate, never auto-applied", () => {
    const input = fakeLines(["北京人尺法院公告如下"]);
    const pass = autoCorrectLexicon(input);
    assert.equal(pass.text, "北京人尺法院公告如下");
    const entry = pass.chain.entries[0]!;
    assert.equal(entry.applied, false);
    assert.equal(entry.evidence.kind, "lexicon_1edit");
    assert.equal(entry.before, "人尺法院");
    assert.equal(entry.after, "人民法院");
    assert.deepEqual(entry.candidates, ["人民法院"]);
    assert.ok(entry.geometry.box !== null);
  });

  test("full-chain: OCR'd doubled-digit run → correction → detection → mask", async () => {
    const session = await OcrSession.create();
    const engine = createEngine({ mode: "partial", ner: false });
    const matterDir = join(tmpRoot, "chain-full");
    try {
      // The model reads the doubled digit run verbatim; the repeat_digits
      // pass collapses it (id_mod11 evidence) so detection finds the ID.
      const png = await renderLines([
        "身份证号：1101051990030742100",
        "联系电话：13800138000",
      ]);
      const result = await scrubImageOcr(engine, session, png, { matterDir });
      assert.equal(result.text, "身份证号：110105199003074210\n联系电话：13800138000");
      const repeat = result.receipt.corrections.find(
        (c) => c.evidence.kind === "repeat_digits",
      );
      assert.ok(repeat !== undefined, JSON.stringify(result.receipt.corrections));
      assert.equal(repeat.applied, true);
      assert.equal(repeat.beforeLength, 19);
      assert.equal(repeat.afterLength, 18);
      assert.ok(repeat.geometry.box !== null);
      // detection ran on the corrected text: both spans masked
      assert.equal(result.receipt.counts.spansMasked, 2);
      assert.ok(result.receipt.counts.pixelsMasked > 0);
      // vault-side chain persisted with full surfaces (inside the boundary)
      const chainPath = join(matterDir, CORRECTION_CHAIN_FILENAME);
      assert.ok(existsSync(chainPath));
      const loaded = loadCorrectionChain(matterDir)!;
      assert.equal(loaded.entries.length, result.receipt.corrections.length);
      const repeatFull = loaded.entries.find((e) => e.evidence.kind === "repeat_digits")!;
      assert.equal(repeatFull.before, "1101051990030742100");
      assert.equal(repeatFull.after, "110105199003074210");
      assert.ok(repeatFull.candidates.includes("110105199003074210"));
      // receipt carries no original surfaces (repo rule 2)
      const receiptStr = JSON.stringify(result.receipt);
      for (const surface of ["1101051990030742100", "110105199003074210", "13800138000"]) {
        assert.ok(!receiptStr.includes(surface), `surface leaked: ${surface}`);
      }
      // corrected single-char candidate survives stripping (not a surface)
      const weak = stripCorrectionSurfaces({
        ...repeatFull,
        candidates: ["0", "110105199003074210"],
      });
      assert.deepEqual(weak.candidates, ["0"]);
      assert.equal(weak.beforeLength, 19);
      assert.equal(weak.afterLength, 18);
      assert.ok(!JSON.stringify(weak).includes("110105199003074210"));
    } finally {
      await engine.dispose();
      await session.dispose();
    }
  });

  test("chain persistence roundtrip and corrupt-file fail-closed", () => {
    const dir = join(tmpRoot, "chain-persist");
    const input = fakeLines(["证件号：110105199O0307421O"]);
    const pass = autoCorrectConfusables(input);
    saveCorrectionChain(dir, pass.chain);
    const loaded = loadCorrectionChain(dir)!;
    assert.deepEqual(loaded.entries, pass.chain.entries);
    assert.equal(loaded.nextId, pass.chain.nextId);
    // corrupt file → named error, never a silent empty chain
    writeFileSync(join(dir, CORRECTION_CHAIN_FILENAME), "{broken", "utf8");
    assert.throws(() => loadCorrectionChain(dir), /ocr_correction_chain_corrupt/);
    // schema mismatch → named error
    const other = join(tmpRoot, "chain-schema");
    mkdirSync(other, { recursive: true });
    writeFileSync(
      join(other, CORRECTION_CHAIN_FILENAME),
      JSON.stringify({ schemaVersion: "something-else", entries: [] }),
      "utf8",
    );
    assert.throws(() => loadCorrectionChain(other), /ocr_correction_chain_corrupt/);
    assert.equal(loadCorrectionChain(join(tmpRoot, "chain-missing")), null);
  });
});

describe("ticket 16: three correction scopes (仅此处/当前文档/全项目同步)", () => {
  test("occurrence scope corrects only the touched range", () => {
    const input = fakeLines(["单号：138O0138O0O", "单号：138O0138O0O"]);
    const chain = emptyCorrectionChain();
    const first = input.text.indexOf("138O0138O0O");
    const out = applyManualCorrection(input, chain, {
      start: first,
      end: first + 11,
      after: "13800138000",
      scope: "occurrence",
      actor: "reviewer",
    });
    assert.equal(out.text, "单号：13800138000\n单号：138O0138O0O");
    assert.equal(out.entries.length, 1);
    assert.equal(out.entries[0]!.scope, "occurrence");
    assert.equal(out.entries[0]!.evidence.kind, "manual");
    assert.equal(out.entries[0]!.lineIndex, 0);
    assert.ok(out.entries[0]!.geometry.box !== null);
    assert.equal(out.projectRule, undefined);
  });

  test("document scope corrects every identical misread, entries linked", () => {
    const input = fakeLines(["单号：138O0138O0O", "单号：138O0138O0O"]);
    const chain = emptyCorrectionChain();
    const first = input.text.indexOf("138O0138O0O");
    const out = applyManualCorrection(input, chain, {
      start: first,
      end: first + 11,
      after: "13800138000",
      scope: "document",
      actor: "reviewer",
    });
    assert.equal(out.text, "单号：13800138000\n单号：13800138000");
    assert.equal(out.entries.length, 2);
    assert.ok(out.entries[0]!.groupId !== undefined);
    assert.equal(out.entries[0]!.groupId, out.entries[1]!.groupId);
    assert.deepEqual(
      out.entries.map((e) => e.lineIndex),
      [0, 1],
    );
  });

  test("project scope persists a rule; later runs apply it (全项目同步)", () => {
    const dir = join(tmpRoot, "project-scope");
    const input = fakeLines(["单号：138O0138O0O"]);
    const chain = emptyCorrectionChain();
    const first = input.text.indexOf("138O0138O0O");
    const out = applyManualCorrection(input, chain, {
      start: first,
      end: first + 11,
      after: "13800138000",
      scope: "project",
      actor: "reviewer",
    });
    assert.equal(out.text, "单号：13800138000");
    assert.ok(out.projectRule !== undefined);
    // persist and reload through the vault-side store
    const store = ProjectCorrectionStore.load(dir);
    assert.ok(store.add(out.projectRule!.before, out.projectRule!.after));
    assert.equal(store.add(out.projectRule!.before, out.projectRule!.after), false); // dedupe
    store.save();
    const reloaded = ProjectCorrectionStore.load(dir);
    assert.equal(reloaded.rules().length, 1);
    assert.equal(reloaded.rules()[0]!.before, "138O0138O0O");
    assert.equal(reloaded.rules()[0]!.after, "13800138000");
    // a later run applies the stored rule automatically
    const later = fakeLines(["新件：138O0138O0O 收讫"]);
    const sync = applyProjectCorrections(later, emptyCorrectionChain(), reloaded.rules());
    assert.equal(sync.text, "新件：13800138000 收讫");
    assert.equal(sync.chain.entries.length, 1);
    assert.equal(sync.chain.entries[0]!.applied, true);
    assert.equal(sync.chain.entries[0]!.scope, "project");
    assert.equal(sync.chain.entries[0]!.evidence.kind, "project_sync");
    // corrupt store file → named error
    writeFileSync(join(dir, PROJECT_CORRECTIONS_FILENAME), "nonsense", "utf8");
    assert.throws(() => ProjectCorrectionStore.load(dir), /ocr_project_corrections_corrupt/);
    // no-op corrections fail closed
    assert.throws(
      () =>
        applyManualCorrection(input, emptyCorrectionChain(), {
          start: first,
          end: first + 11,
          after: "138O0138O0O",
          scope: "occurrence",
        }),
      /ocr_correction_noop/,
    );
    assert.throws(
      () =>
        applyManualCorrection(input, emptyCorrectionChain(), {
          start: -1,
          end: 3,
          after: "x",
          scope: "occurrence",
        }),
      /ocr_correction_bad_range/,
    );
  });
});

describe("ticket 16: OCR checkpoint resume (断点续传)", () => {
  const ITEM_LINES = [
    ["件一：1234567890"],
    ["件二：9876543210"],
    ["件三：5555666677"],
  ] as const;

  async function oneShot(): Promise<Map<string, OcrImageResult>> {
    const session = await OcrSession.create();
    try {
      const results = new Map<string, OcrImageResult>();
      for (const [i, lines] of ITEM_LINES.entries()) {
        results.set(`img-${i + 1}`, await session.ocrImage(await renderLines(lines)));
      }
      return results;
    } finally {
      await session.dispose();
    }
  }

  test("interrupted task resumes: completed items reused, no re-OCR", async () => {
    const reference = await oneShot();
    const dir = join(tmpRoot, "resume");
    const session = await OcrSession.create();
    try {
      // Run 1: item 1 completes, then the process "crashes" mid-task.
      const store1 = OcrCheckpointStore.open<OcrImageResult>(dir, "task-a", 3);
      const png1 = await renderLines(ITEM_LINES[0]!);
      store1.markComplete("img-1", await session.ocrImage(png1));
      assert.equal(store1.completedCount(), 1);
      assert.ok(existsSync(join(dir, CHECKPOINT_FILENAME)));
      const run = async () => {
        throw new Error("simulated crash");
      };
      await assert.rejects(run);
      // Run 2 (new store over the same checkpoint): item 1 reused untouched,
      // items 2-3 actually run.
      const store2 = OcrCheckpointStore.open<OcrImageResult>(dir, "task-a", 3);
      const report = await runWithCheckpoint(
        store2,
        [
          { key: "img-1", input: await renderLines(ITEM_LINES[0]!) },
          { key: "img-2", input: await renderLines(ITEM_LINES[1]!) },
          { key: "img-3", input: await renderLines(ITEM_LINES[2]!) },
        ],
        (input) => session.ocrImage(input),
      );
      assert.equal(report.resumed, 1);
      assert.equal(report.ran, 2);
      assert.equal(report.results.size, 3);
      // resumed results identical to the one-shot run
      for (const [key, ref] of reference) {
        const got = report.results.get(key)!;
        assert.deepEqual(
          got.lines.map((l) => l.text),
          ref.lines.map((l) => l.text),
        );
        assert.deepEqual(got.lines.map((l) => l.box), ref.lines.map((l) => l.box));
      }
      // task complete → checkpoint removed (progress is no longer progress)
      assert.ok(!existsSync(join(dir, CHECKPOINT_FILENAME)));
    } finally {
      await session.dispose();
    }
  });

  test("corrupt checkpoint fails closed; explicit restart restarts clean", async () => {
    const dir = join(tmpRoot, "resume-corrupt");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, CHECKPOINT_FILENAME), "{oops", "utf8");
    assert.throws(
      () => OcrCheckpointStore.open(dir, "task-b", 3),
      (e: unknown) => e instanceof OcrCheckpointError && /ocr_checkpoint_corrupt/.test(e.message),
    );
    const store = OcrCheckpointStore.openOrRestart<OcrImageResult>(dir, "task-b", 3);
    assert.equal(store.completedCount(), 0);
    // task mismatch also named
    writeFileSync(
      join(dir, CHECKPOINT_FILENAME),
      JSON.stringify({
        schemaVersion: "ocr-checkpoint-v1",
        taskId: "other-task",
        total: 3,
        completed: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "utf8",
    );
    assert.throws(() => OcrCheckpointStore.open(dir, "task-b", 3), /ocr_checkpoint_corrupt:task/);
    // total mismatch named (task matching this time)
    writeFileSync(
      join(dir, CHECKPOINT_FILENAME),
      JSON.stringify({
        schemaVersion: "ocr-checkpoint-v1",
        taskId: "task-b",
        total: 4,
        completed: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "utf8",
    );
    assert.throws(() => OcrCheckpointStore.open(dir, "task-b", 3), /ocr_checkpoint_corrupt:total/);
  });
});

describe("ticket 16: OCR asset fail-closed", () => {
  test("missing or tampered model files fail closed with named errors", async () => {
    // manifest present, files missing
    const missing = join(tmpRoot, "models-missing");
    mkdirSync(missing, { recursive: true });
    const manifest = readFileSync(
      new URL("../../../models/manifest.json", import.meta.url),
      "utf8",
    );
    writeFileSync(join(missing, "manifest.json"), manifest, "utf8");
    await assert.rejects(
      resolveOcrModels({ modelsDir: missing }),
      (e: unknown) => e instanceof OcrModelUnavailableError && /ocr_model_unavailable/.test(e.message),
    );
    // files present but tampered → hash mismatch
    const tampered = join(tmpRoot, "models-tampered");
    mkdirSync(tampered, { recursive: true });
    writeFileSync(join(tampered, "manifest.json"), manifest, "utf8");
    for (const name of [
      "PP-OCRv6_det_small.onnx",
      "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
      "PP-OCRv6_rec_small.onnx",
      "ppocrv6_dict.txt",
    ]) {
      writeFileSync(join(tampered, name), "tampered-bytes", "utf8");
    }
    await assert.rejects(
      resolveOcrModels({ modelsDir: tampered }),
      (e: unknown) => e instanceof OcrModelUnavailableError && /ocr_model_mismatch/.test(e.message),
    );
    // no manifest at all → named unavailable
    const empty = join(tmpRoot, "models-empty");
    mkdirSync(empty, { recursive: true });
    await assert.rejects(
      resolveOcrModels({ modelsDir: empty }),
      (e: unknown) => e instanceof OcrModelUnavailableError,
    );
  });
});
