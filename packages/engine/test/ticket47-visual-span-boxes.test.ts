// Ticket 47 targeted checks. Synthetic material only — never real case data.
//   47-1  a detected entity owns its own share of the OCR line, not the whole
//         line: the amount and the date sharing that line stay on the page,
//         so the utility gate holds and the export goes through;
//   47-2  a seal whose ring shows outside its first box is a real remnant and
//         is still reported with its box; masking the whole stamp clears it;
//   47-3  the proportional mapping weighs ASCII digits against CJK
//         characters, so an entity after a date lands on its own glyphs;
//   47-4  seal, face and signature regions inside a verified mask take a
//         pixel proof with a tolerance (page rasterization noise), while OCR
//         lines keep the strict one: a stroke left outside is never hidden.
// Run: node --test --test-timeout=600000 test/ticket47-visual-span-boxes.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument } from "@cantoo/pdf-lib";
import { fileURLToPath } from "node:url";

import { createEngine } from "../src/index.ts";
import { ocrSpanBoxes } from "../src/ocr/pipeline.ts";
import { isVisualMaskOrBlankRegion, prepareVisualReview, type VisualReviewSession } from "../src/review/visual.ts";

GlobalFonts.registerFromPath(
  fileURLToPath(new URL("../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", import.meta.url)),
  "NotoSansSC",
);

// Invented entities and facts only. Font 44px, first line at y=160, 84px pitch.
const FONT_PX = 44, LEFT = 100, TOP = 160, PITCH = 84;
const LINES = [
  "原告林望舒诉被告沈知远合同纠纷一案",
  "被告沈知远应支付货款人民币27400元整",
  "沈知远须于2024年2月27日前付清上述款项",
];
const NAME = "沈知远";

async function pageImage(lines: readonly string[], seal = false): Promise<Uint8Array> {
  const canvas = createCanvas(1190, 1684);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 1190, 1684);
  ctx.fillStyle = "#000000";
  ctx.font = `${FONT_PX}px NotoSansSC`;
  lines.forEach((line, i) => ctx.fillText(line, LEFT, TOP + PITCH * i));
  if (seal) {
    // a synthetic red round stamp: ring, star and a legend
    ctx.strokeStyle = "#c81e1e";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(900, 1400, 150, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#c81e1e";
    ctx.font = "40px NotoSansSC";
    ctx.fillText("合成专用章", 820, 1415);
  }
  return new Uint8Array(await canvas.encode("png"));
}

async function scanPdf(image: Uint8Array): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const embedded = await pdf.embedPng(image);
  const page = pdf.addPage([595, 842]);
  page.drawImage(embedded, { x: 0, y: 0, width: 595, height: 842 });
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

async function confirmEveryPage(session: VisualReviewSession): Promise<void> {
  for (const page of session.snapshot().pages) {
    await session.original(page.index);
    await session.preview(page.index, page.revision);
    session.decision({ op: "confirm", page: page.index, revision: page.revision });
  }
}

test("47-1 · an entity box is its own share of the line; amount and date on that line survive the export", { timeout: 600000 }, async () => {
  const session = await prepareVisualReview(await scanPdf(await pageImage(LINES)), { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  try {
    await session.detect(engine);
    const page = session.snapshot().pages[0]!;
    const names = page.boxes.filter((box) => box.kind === "ocr" && box.category === "name");
    assert.ok(names.length >= 3, "every occurrence of the invented name is framed");
    // line 2: 被告(2 chars) NAME 应支付货款人民币(8 chars) 27400 — the digits start at
    // about LEFT + 13 * FONT_PX = 672px in page pixels; line 3's date starts later still.
    const scale = page.width / 1190;
    for (const box of names) {
      assert.ok(box.width < 200 * scale, `box covers the name only (width ${box.width})`);
      assert.ok(box.x + box.width < 660 * scale, `box stops before the amount/date (right edge ${box.x + box.width})`);
      assert.ok(box.x >= (LEFT - 6) * scale, `box starts inside the line's text (left ${box.x})`);
    }
    // the three occurrences sit at their own glyphs: line 3's name opens the line
    const lefts = names.map((box) => Math.round(box.x / scale)).sort((a, b) => a - b);
    assert.ok(Math.abs(lefts[0]! - LEFT) <= 6 && Math.abs(lefts[1]! - (LEFT + 2 * FONT_PX)) <= 6, `name boxes start at the names (${lefts})`);
    await confirmEveryPage(session);
    const approved = await session.renderApproved();
    assert.equal(approved.plan.verification.status, "pass", "the export goes through the utility gate");
    assert.ok(approved.output.length > 0);
  } finally {
    await engine.dispose();
    await session.dispose();
  }
});

test("47-3 · the proportional mapping weighs digits against CJK characters", () => {
  // 100 px per em: 7 digits (0.56 em) + 3 CJK precede the name, 2 CJK follow it —
  // 11.92 em in all. 6.92 em -> 692 px, 9.92 em -> 992 px; a character count
  // would give 795..1033.
  const line = "2024年2月27日沈知远到庭";
  const result = { lines: [{ text: line, score: 1, box: { x0: 0, y0: 10, x1: 1192, y1: 60 }, angleFlipped: false }], lineStarts: [0] };
  const nameAt = line.indexOf(NAME);
  const [box] = ocrSpanBoxes(result, nameAt, nameAt + NAME.length);
  assert.deepEqual([box!.x0, box!.x1, box!.y0, box!.y1], [692, 992, 10, 60]);
  // a pure-CJK line maps exactly as a character count does
  const cjk = "被告沈知远应支付货款";
  const [plain] = ocrSpanBoxes({ lines: [{ text: cjk, score: 1, box: { x0: 0, y0: 0, x1: 1000, y1: 40 }, angleFlipped: false }], lineStarts: [0] }, 2, 5);
  assert.deepEqual([plain!.x0, plain!.x1], [200, 500]);
});

test("47-4 · the tolerant pixel proof: a mask in near-white noise is explained; a stroke or unmasked paper is not", () => {
  const width = 20, height = 10;
  const data = new Uint8Array(width * height * 3).fill(255);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < 10; x += 1) { const at = (y * width + x) * 3; data[at] = data[at + 1] = data[at + 2] = 0; }
  data[(3 * width + 15) * 3] = 254; // rasterization noise next to the mask
  const region = { x0: 2, y0: 1, x1: 18, y1: 9 };
  const masks = [{ x: 0, y: 0, width: 10, height, shape: "rect" as const }];
  assert.equal(isVisualMaskOrBlankRegion({ data, width, height }, region, masks), false, "the strict proof refuses a varying background");
  assert.equal(isVisualMaskOrBlankRegion({ data, width, height }, region, masks, 16), true, "noise within the tolerance is the mask's own surround");
  const stroke = Uint8Array.from(data);
  const at = (4 * width + 14) * 3;
  stroke[at] = 200; stroke[at + 1] = 30; stroke[at + 2] = 30;
  assert.equal(isVisualMaskOrBlankRegion({ data: stroke, width, height }, region, masks, 16), false, "a seal's stroke left outside the mask is content");
  assert.equal(isVisualMaskOrBlankRegion({ data, width, height }, { x0: 11, y0: 1, x1: 18, y1: 9 }, masks, 16), false, "a region without a mask pixel explains nothing");
});

test("47-2 · a real seal remnant is still reported with its box; masking the whole stamp clears the page", { timeout: 600000 }, async (t) => {
  const session = await prepareVisualReview(await scanPdf(await pageImage(LINES, true)), { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  try {
    await session.detect(engine);
    let page = session.snapshot().pages[0]!;
    if (!page.boxes.some((box) => box.kind === "seal")) {
      t.skip("the synthetic stamp is not detected by the seal model");
      return;
    }
    // The reported seal box covers the stamp's inner part, not the whole ring.
    // Masking it leaves a real remnant: the rescan names it with its box.
    await confirmEveryPage(session);
    await assert.rejects(
      () => session.renderApproved(),
      (error: Error & { detail?: { pages: { kind: string; residuals: number; boxes?: unknown[] }[] } }) => {
        assert.equal(error.message, "visual_perception_residual_requires_review");
        const reported = (error.detail?.pages ?? []).filter((p) => p.residuals > 0);
        assert.ok(reported.some((p) => p.kind === "seal" && Array.isArray(p.boxes) && p.boxes.length > 0), "the seal remnant is reported with its box");
        return true;
      },
    );
    // The reviewer masks the whole stamp (ring included): the page clears.
    const scale = page.width / 1190;
    session.decision({ op: "add", page: 0, revision: page.revision, box: { x: 730 * scale, y: 1235 * scale, width: 340 * scale, height: 340 * scale, shape: "rect" } });
    page = session.snapshot().pages[0]!;
    await session.original(0);
    await session.preview(0, page.revision);
    session.decision({ op: "confirm", page: 0, revision: page.revision });
    const approved = await session.renderApproved();
    assert.equal(approved.plan.verification.status, "pass");
  } finally {
    await engine.dispose();
    await session.dispose();
  }
});

test("180° OCR corrections map a split span back to the original line orientation", () => {
  const line = (y: number, flipped: boolean) => ({
    text: "原告甲方", score: 1, box: { x0: 100, y0: y, x1: 500, y1: y + 40 },
    angleFlipped: flipped, alternatives: [],
  });
  const result = { lines: [line(0, true), line(60, false)], lineStarts: [0, 5] };
  assert.deepEqual(ocrSpanBoxes(result, 2, 7), [
    { x0: 100, x1: 300, y0: 0, y1: 40 },
    { x0: 100, x1: 300, y0: 60, y1: 100 },
  ]);
});
