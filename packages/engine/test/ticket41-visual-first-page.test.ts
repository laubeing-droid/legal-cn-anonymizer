// Ticket 41 targeted checks. Synthetic material only — never real case data.
//   41-1  pages already published are actionable while later pages are still
//         being recognized; an unpublished page refuses every decision; export
//         still waits for the whole detection;
//   41-2  page 1 is rasterized before the session opens, the rest arrive in
//         the background and are pixel-identical to a plain rasterization;
//   41-3  cancel during detection: detection and dispose settle, nothing hangs.
// Run: node --test --test-timeout=600000 test/ticket41-visual-first-page.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument } from "@cantoo/pdf-lib";
import { fileURLToPath } from "node:url";

import { createEngine } from "../src/index.ts";
import { prepareVisualReview, type VisualReviewSession } from "../src/review/visual.ts";
import { normalized } from "../src/review/visual.ts";
import { openPdf } from "../src/writeback/pdf-read.ts";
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
  "被告沈知远已预交上述费用",
];

async function pageImage(lines: readonly string[]): Promise<Uint8Array> {
  const canvas = createCanvas(1190, 1684);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 1190, 1684);
  ctx.fillStyle = "#000000";
  ctx.font = "44px NotoSansSC";
  lines.forEach((line, i) => ctx.fillText(line, 100, 160 + 84 * i));
  return new Uint8Array(await canvas.encode("png"));
}

async function scanPdf(pages: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    const image = await pdf.embedPng(await pageImage(LINES.slice(0, 4 + (i % 4))));
    const target = pdf.addPage([595, 842]);
    target.drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test("41-2 · page 1 is ready when the session opens; later pages arrive pixel-identical", async () => {
  const input = await scanPdf(6);
  const session = await prepareVisualReview(input, { format: "pdf" });
  const plain = await openPdf(input);
  try {
    const opened = session.snapshot();
    assert.ok(opened.pages[0]!.width > 0, "page 1 is rasterized before open returns");
    for (const index of [0, 2, 5]) {
      const image = await session.original(index);
      const expected = await normalized(await plain.rasterizePage(index, [], { scale: 2, jpegQuality: 100 }));
      assert.ok(Buffer.from(image).equals(Buffer.from(expected)), `page ${index + 1} pixels unchanged`);
    }
    assert.equal(session.snapshot().pages.length, 6);
  } finally {
    await session.dispose();
    await plain.destroy();
  }
});

test("41-1 · published pages accept decisions during detection; unpublished pages and export wait", { timeout: 600000 }, async () => {
  const session = await prepareVisualReview(await scanPdf(24), { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  try {
    const detecting = session.detect(engine, { pageConcurrency: 2 });
    await session.panelReady();
    assert.equal(session.snapshot().phase, "detecting");
    let pages = session.snapshot().pages;
    assert.ok(pages[0]!.boxes.length > 0, "the published page carries its boxes");

    // page 1 is actionable
    await session.original(0);
    const revision = pages[0]!.revision;
    await session.preview(0, revision);
    session.decision({ op: "remove", page: 0, revision, id: pages[0]!.boxes[0]!.id });
    assert.equal(session.snapshot().pages[0]!.confirmed, false, "an edit puts the page back to unconfirmed");
    const edited = session.snapshot().pages[0]!.revision;
    await session.preview(0, edited);
    session.decision({ op: "confirm", page: 0, revision: edited });

    // a page that is not published yet refuses every decision
    pages = session.snapshot().pages;
    const pending = pages.findIndex((page) => page.assessment === null);
    if (pending !== -1) {
      assert.throws(
        () => session.decision({ op: "confirm", page: pending, revision: pages[pending]!.revision }),
        /visual_page_not_ready/,
      );
    }
    // export does not run on a half-recognized document
    await assert.rejects(() => session.renderApproved(), /visual_session_busy_or_closed/);
    assert.equal(session.snapshot().phase, "detecting");

    await detecting;
    pages = session.snapshot().pages;
    assert.equal(session.snapshot().phase, "reviewing");
    assert.ok(pages.every((page) => page.assessment !== null && page.width > 0));
    assert.equal(pages[0]!.confirmed, true, "the decision made during detection survives");
  } finally {
    await engine.dispose();
    await session.dispose();
  }
});

test("41-3 · cancel during detection settles detection and dispose without hanging", { timeout: 600000 }, async () => {
  const session: VisualReviewSession = await prepareVisualReview(await scanPdf(12), { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  try {
    const detecting = session.detect(engine, { pageConcurrency: 2 });
    await session.panelReady();
    session.cancel();
    await detecting;
    assert.equal(session.snapshot().phase, "closed");
    await assert.rejects(() => session.original(0), /visual_session_closed/);
  } finally {
    await engine.dispose();
    await session.dispose();
  }
});

test("41-4 · panel gates per published page, not on the whole detection", () => {
  assert.ok(VISUAL_PANEL_HTML.includes("visual_page_not_ready"));
  assert.ok(VISUAL_PANEL_HTML.includes("全部完成后才能签署"));
  assert.ok(VISUAL_PANEL_HTML.includes("async function poll()"));
  assert.equal(VISUAL_PANEL_HTML.includes("全部完成后才能确认与签署"), false);
});

test("missing NER refuses early review and leaves the remaining source pages accessible", { timeout: 120000 }, async () => {
  const session = await prepareVisualReview(await scanPdf(4), { format: "pdf" });
  const engine = createEngine({ mode: "alias", ner: { modelDir: "nonexistent/model/dir/for/fail-closed-tests" } });
  try {
    const detection = session.detect(engine);
    await Promise.all([
      assert.rejects(detection, /visual_primary_ner_unavailable/),
      assert.rejects(session.panelReady(), /visual_primary_ner_unavailable/),
    ]);
    assert.equal(session.snapshot().perceptionReady, false);
    assert.ok((await session.original(3)).byteLength > 0);
    await assert.rejects(session.renderApproved());
  } finally {
    await session.dispose();
    await engine.dispose();
  }
});
