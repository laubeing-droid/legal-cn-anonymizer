// Ticket 42 targeted checks. Synthetic material only — never real case data.
// A page-scoped batch "keep" (listed ids, or one category on one page) is ONE
// explicit disposition: validated whole before anything changes, one revision
// bump, per-box decisions kept. It is not a confirmation — the page still
// needs a fresh candidate view and its own confirm — and there is no confirm-all.
// Run: node --test --test-timeout=600000 test/ticket42-visual-batch.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument } from "@cantoo/pdf-lib";
import { fileURLToPath } from "node:url";

import { createEngine } from "../src/index.ts";
import { prepareVisualReview } from "../src/review/visual.ts";
import { VISUAL_PANEL_HTML } from "../src/review/visual-panel.ts";

GlobalFonts.registerFromPath(
  fileURLToPath(new URL("../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", import.meta.url)),
  "NotoSansSC",
);

// Invented entities and facts only.
const LINES = [
  "原告林望舒诉被告沈知远合同纠纷一案",
  "本院于2023年11月8日立案受理",
  "判令被告支付货款人民币27400元整",
  "案件受理费950元由被告负担",
  "定于2024年2月27日公开开庭审理",
  "联系电话：13900139000",
];

async function scanPdf(pages: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    const canvas = createCanvas(1190, 1684);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 1190, 1684);
    ctx.fillStyle = "#000000";
    ctx.font = "44px NotoSansSC";
    LINES.slice(0, 4 + (i % 3)).forEach((line, k) => ctx.fillText(line, 100, 160 + 84 * k));
    const image = await pdf.embedPng(new Uint8Array(await canvas.encode("png")));
    pdf.addPage([595, 842]).drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test("42 · batch keep is one validated page-scoped disposition, never a confirmation", { timeout: 600000 }, async () => {
  const session = await prepareVisualReview(await scanPdf(2), { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  try {
    await session.detect(engine, {});
    let pages = session.snapshot().pages;
    assert.ok(pages[0]!.boxes.length >= 2, "page 1 carries several boxes");
    const [first, second] = pages[0]!.boxes;
    const revision = pages[0]!.revision;
    const otherRevision = pages[1]!.revision;

    // listed ids: validated whole, one revision bump
    session.decision({ op: "keep_many", page: 0, revision, ids: [first!.id, second!.id, second!.id] });
    pages = session.snapshot().pages;
    assert.equal(pages[0]!.revision, revision + 1, "one revision bump");
    assert.deepEqual(pages[0]!.boxes.filter((box) => box.decision === "keep").map((box) => box.id).sort(), [first!.id, second!.id].sort());
    assert.equal(pages[0]!.confirmed, false, "a batch keep puts the page back to unconfirmed");
    assert.equal(pages[1]!.revision, otherRevision, "other page untouched");
    assert.ok(pages[1]!.boxes.every((box) => box.decision === "mask"), "other page keeps its mask defaults");

    // still not a confirmation: the candidate must be viewed again
    assert.throws(() => session.decision({ op: "confirm", page: 0, revision: revision + 1 }), /visual_actual_preview_required/);

    // an unknown id among valid ones changes nothing
    assert.throws(() => session.decision({ op: "keep_many", page: 0, revision: revision + 1, ids: [first!.id, 99999] }), /visual_box_missing/);
    assert.equal(session.snapshot().pages[0]!.revision, revision + 1, "failed batch leaves the revision alone");
    // malformed batches and unknown categories are named
    assert.throws(() => session.decision({ op: "keep_many", page: 0, revision: revision + 1, ids: [] }), /visual_box_missing/);
    assert.throws(() => session.decision({ op: "keep_many", page: 0, revision: revision + 1, ids: "x" }), /visual_box_invalid/);
    assert.throws(() => session.decision({ op: "keep_category", page: 0, revision: revision + 1, category: "no_such_category" }), /visual_box_missing/);
    // no confirm-all exists
    assert.throws(() => session.decision({ op: "confirm_all", page: 0, revision: revision + 1 }), /visual_operation_invalid/);
    // a stale revision is refused like any other decision
    assert.throws(() => session.decision({ op: "keep_many", page: 0, revision, ids: [first!.id] }), /visual_revision_stale/);

    // one category on one page: only those boxes, only that page
    const before = session.snapshot().pages;
    const target = before[1]!.boxes.find((box) => box.decision === "mask" && typeof box.category === "string");
    if (target !== undefined) {
      session.decision({ op: "keep_category", page: 1, revision: before[1]!.revision, category: target.category });
      const after = session.snapshot().pages;
      assert.equal(after[1]!.revision, before[1]!.revision + 1, "one revision bump");
      for (const box of after[1]!.boxes) {
        assert.equal(box.decision, box.category === target.category ? "keep" : "mask");
      }
      assert.equal(after[0]!.revision, before[0]!.revision, "the other page is untouched");
    }

    // single-box ops still work after a batch
    session.decision({ op: "restore", page: 0, revision: revision + 1, id: first!.id });
    const restored = session.snapshot().pages[0]!;
    assert.equal(restored.revision, revision + 2);
    assert.equal(restored.boxes.find((box) => box.id === first!.id)!.decision, "mask");
    assert.equal(restored.boxes.find((box) => box.id === second!.id)!.decision, "keep");
  } finally {
    await engine.dispose();
    await session.dispose();
  }
});

test("42 · panel offers a per-page, per-category keep button and no confirm-all", () => {
  assert.ok(VISUAL_PANEL_HTML.includes("keep_category"));
  assert.ok(VISUAL_PANEL_HTML.includes("data-keep-category") || VISUAL_PANEL_HTML.includes("dataset.keepCategory"));
  assert.equal(/confirm_all/.test(VISUAL_PANEL_HTML), false);
});
