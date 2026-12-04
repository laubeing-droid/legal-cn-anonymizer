// Ticket 30 (visual half) targeted checks: interception must carry actionable
// detail — 30-2 (seal+signature synthetic scan, accept-all → pass or a body
// naming 哪页/哪类/几处), 30-3 (error bodies and receipts contain no original
// surface), the multi-page block aggregation, the 409 exposure of
// {error,pages:[{page,kind,residuals,money,dates}]}, and the panel wiring.
// Synthetic material only — invented entities throughout. Run:
//   node --test test/ticket30-visual.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import sharp from "sharp";
import { PDFDocument } from "@cantoo/pdf-lib";
import {
  prepareVisualReview,
  startVisualReviewServer,
  visualRescanApproval,
  VisualBlockError,
  type Analysis,
  type Observation,
  type VisualBox,
} from "../src/review/visual.ts";
import { VISUAL_PANEL_HTML } from "../src/review/visual-panel.ts";
import { createEngine } from "../src/engine.ts";

const FONT_PATH = fileURLToPath(
  new URL("../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", import.meta.url),
);
GlobalFonts.registerFromPath(FONT_PATH, "NotoSansSC");

const root = mkdtempSync(join(resolve(import.meta.dirname, "../../../../施工门禁"), "ticket30-visual-"));

// Invented entities and facts only (same synthetic family as ticket 35).
const NAME_A = "陈静怡";
const NAME_B = "罗文轩";
const PHONE = "13800138000";
const MONEY_LINE = "判令赔偿义务人支付医疗费人民币38500元整";
const FEE_LINE = "案件受理费1200元由赔偿义务人负担";
const DATE_LINE = "定于2024年6月20日公开开庭审理";
// Every surface that must never appear in an error body or a receipt.
const SURFACES = [NAME_A, NAME_B, PHONE, MONEY_LINE, FEE_LINE, DATE_LINE, "38500", "1200", "2024年6月20日", "13800138000"];

const PAGE_W = 1190;
const PAGE_H = 1684;
const ROW_H = Math.round(44 * 1.9);
const SEAL = { cx: 900, cy: 1050, r: 100 };
const SIGN = { x: 240, y: 1330, w: 300, h: 110 };

/** Synthetic pen path (normalized waypoints), same procedural family as the
 * ticket-18 signature fixtures — zero real-signature pixels. */
const SIGN_PATH: [number, number][] = [
  [0.0, 0.55], [0.04, 0.3], [0.08, 0.62], [0.13, 0.22], [0.18, 0.58],
  [0.24, 0.3], [0.3, 0.62], [0.35, 0.28], [0.41, 0.55], [0.47, 0.3],
  [0.53, 0.58], [0.6, 0.25], [0.66, 0.52], [0.72, 0.28], [0.79, 0.5],
  [0.86, 0.26], [0.93, 0.45], [1.0, 0.3],
];

async function renderPage(lines: readonly string[], options: { seal?: boolean; signature?: boolean } = {}): Promise<Uint8Array> {
  const canvas = createCanvas(PAGE_W, PAGE_H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  ctx.fillStyle = "#000000";
  ctx.font = "44px NotoSansSC";
  lines.forEach((line, i) => ctx.fillText(line, 100, 160 + ROW_H * i));
  if (options.seal) {
    ctx.strokeStyle = "#c8202a";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(SEAL.cx, SEAL.cy, SEAL.r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(SEAL.cx, SEAL.cy, SEAL.r - 16, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (options.signature) {
    ctx.save();
    ctx.strokeStyle = "#1a1f26";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const [w, a] of [[5, 0.55], [3.6, 0.75], [2.25, 0.95]] as const) {
      ctx.globalAlpha = a;
      ctx.lineWidth = w;
      ctx.beginPath();
      SIGN_PATH.forEach(([px, py], i) => {
        const x = SIGN.x + px * SIGN.w, y = SIGN.y + py * SIGN.h;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    ctx.restore();
  }
  return new Uint8Array(await canvas.encode("png"));
}

async function pagesToPdf(pages: readonly Uint8Array[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (const page of pages) {
    const image = await pdf.embedPng(page);
    const target = pdf.addPage([595, 842]);
    target.drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

/** Full-width strip mask over one rendered text row (baseline at row*ROW_H+160). */
function rowStrip(row: number): { x: number; y: number; width: number; height: number; shape: "rect" } {
  const baseline = 160 + ROW_H * row;
  return { x: 0, y: Math.max(0, baseline - 62), width: PAGE_W, height: ROW_H + 20, shape: "rect" };
}

const assertNoSurface = (value: unknown, label: string) => {
  const text = JSON.stringify(value);
  for (const surface of SURFACES) assert.ok(!text.includes(surface), `${label} carries original surface`);
};

// ── unit: the per-page block detail of visualRescanApproval (no model load) ──

const tinyPng = () => sharp({ create: { width: 64, height: 48, channels: 3, background: "#ffffff" } }).png().toBuffer();
const obs = (kind: Observation["kind"], box: { x: number; y: number; width: number; height: number }, category?: string): Observation =>
  ({ kind, box: { ...box, shape: "rect" as const }, ...(category ? { category } : {}) });
const vbox = (id: number, kind: VisualBox["kind"], box: { x: number; y: number; width: number; height: number }, decision: VisualBox["decision"]): VisualBox =>
  ({ id, kind, decision, ...box, shape: "rect" as const });
const analysis = (text: string, observations: Observation[]): Analysis =>
  ({ ocr: { width: 64, height: 48, lines: [], text, lineStarts: [], timings: { detMs: 0, clsMs: 0, recMs: 0 } }, observations, modelEvidence: {} });
/** The image buffers are only dereferenced by the pixel-proof fallback (the
 * kept-OCR path); these unit cases exercise the geometry/approval paths, so a
 * real buffer is needed only for the dimensions gate. */
const approvalInput = async (rescan: Analysis, boxes: VisualBox[], initial: Observation[] = [], initialOcrText = "") => {
  const image = await tinyPng();
  return { initial, initialOcrText, rescan, page: { width: 64, height: 48, image }, rescanImage: image, boxes };
};
const rejectDetail = async (promise: Promise<unknown>): Promise<VisualBlockError> => {
  try {
    await promise;
  } catch (raw) {
    assert.ok(raw instanceof VisualBlockError, `expected VisualBlockError, got ${String(raw)}`);
    return raw as VisualBlockError;
  }
  assert.fail("expected the approval to reject");
};

test("30-2/改法2 · residual block carries per-kind residual counts and box geometry (R11 detail)", async () => {
  const rescan = analysis("", [obs("ocr", { x: 4, y: 4, width: 10, height: 6 }, "ocr_low_confidence"), obs("seal", { x: 30, y: 30, width: 8, height: 8 })]);
  const error = await rejectDetail(visualRescanApproval(await approvalInput(rescan, [vbox(1, "ocr", { x: 0, y: 0, width: 64, height: 48 }, "mask")])));
  assert.equal(error.message, "visual_perception_residual_requires_review");
  assert.deepEqual(error.detail.kinds, [{ kind: "ocr", residuals: 1 }, { kind: "seal", residuals: 1 }]);
  assert.deepEqual(error.detail.boxes, [{ kind: "ocr", x: 4, y: 4, width: 10, height: 6 }, { kind: "seal", x: 30, y: 30, width: 8, height: 8 }]);
  assert.equal(error.detail.money, 0);
  assert.equal(error.detail.dates, 0);
});

test("30-2/改法2 · utility-only block carries money/date counts (R16 detail), approved observation is not a residual", async () => {
  const sealBox = { x: 30, y: 30, width: 8, height: 8 };
  const rescan = analysis("应支付人民币38500元", [obs("seal", sealBox)]);
  const error = await rejectDetail(visualRescanApproval(await approvalInput(rescan, [vbox(1, "seal", sealBox, "keep")], [obs("seal", sealBox)], "应支付人民币38500元整")));
  assert.equal(error.message, "visual_ocr_legal_facts_changed");
  assert.deepEqual(error.detail.kinds, []);
  assert.equal(error.detail.money, 1);
  assert.equal(error.detail.dates, 0);
});

test("改法2 · mixed block: residual page reports its money/date counts too (code = residual)", async () => {
  const rescan = analysis("应支付人民币38500元", [obs("ocr", { x: 4, y: 4, width: 10, height: 6 }, "ocr_low_confidence")]);
  const error = await rejectDetail(visualRescanApproval(await approvalInput(rescan, [vbox(1, "ocr", { x: 0, y: 0, width: 64, height: 48 }, "mask")])));
  assert.equal(error.message, "visual_perception_residual_requires_review");
  assert.deepEqual(error.detail.kinds, [{ kind: "ocr", residuals: 1 }]);
  assert.deepEqual(error.detail.boxes, [{ kind: "ocr", x: 4, y: 4, width: 10, height: 6 }]);
  assert.equal(error.detail.money, 1);
  assert.equal(error.detail.dates, 0);
  assertNoSurface(error.detail, "block detail");
});

test("改法2 · approval passes when residuals are covered and facts conserved (shape unchanged)", async () => {
  const sealBox = { x: 30, y: 30, width: 8, height: 8 };
  const rescan = analysis("应支付人民币38500元整", [obs("seal", sealBox)]);
  const checked = await visualRescanApproval(await approvalInput(rescan, [vbox(1, "seal", sealBox, "keep")], [obs("seal", sealBox)], "应支付人民币38500元整"));
  assert.equal(checked.residuals, 0);
  assert.equal(checked.utility.status, "pass");
  assert.equal(checked.explicitlyKept, 1);
});

// ── 30-2/30-3 · seal + signature synthetic scan, accept-all, via HTTP ───────

test("30-2/30-3 · seal+signature scan, all suggestions accepted → pass or 哪页哪类几处; no surface in body or receipt", { timeout: 600000 }, async () => {
  const sandbox = mkdtempSync(join(root, "sealsig-"));
  const pdf = await pagesToPdf([await renderPage(
    [`原告${NAME_A}诉${NAME_B}交通事故纠纷一案`, "本院于2024年3月15日立案受理", MONEY_LINE, DATE_LINE, FEE_LINE, `联系电话：${PHONE}`],
    { seal: true, signature: true },
  )]);
  const session = await prepareVisualReview(pdf, { format: "pdf" });
  const output = join(sandbox, "out.sanitized.pdf");
  const server = await startVisualReviewServer({ session, vaultRoot: join(sandbox, "vault"), matterId: "t30-sealsig", outPath: output });
  const base = server.url.replace(/\/$/, "");
  const origin = new URL(server.url).origin;
  const post = (path: string, body: unknown) => fetch(`${base}/api/${path}`, { method: "POST", headers: { "content-type": "application/json", "x-lca-review": "1", origin }, body: JSON.stringify(body ?? {}) });
  try {
    const engine = createEngine({ mode: "alias" });
    try {
      // 票34 must not preempt the fixture: a normal text page stays clean.
      await session.detect(engine, { vaultRoot: join(sandbox, "empty-vault") });
      const page = session.snapshot().pages[0]!;
      assert.equal(page.assessment!.state, "clean");
      // Machine lane: accept every machine suggestion (all boxes stay mask),
      // then the required original view + candidate preview + confirm.
      await fetch(`${base}/api/page?page=0&view=original`);
      await fetch(`${base}/api/page?page=0&revision=${page.revision}`);
      const confirmed = await post("decision", { page: 0, revision: page.revision, op: "confirm" });
      assert.equal(confirmed.ok, true, `confirm -> ${JSON.stringify(await confirmed.json())}`);
      const applied = await post("apply", {});
      const body = await applied.json() as { error?: string; pages?: { page: number; kind: string; residuals: number; money: number; dates: number }[]; verification?: { status: string } };
      assertNoSurface(body, "apply response");
      if (applied.ok) {
        // Either pass…
        assert.equal(body.verification!.status, "pass");
        assertNoSurface(body.verification, "verification receipt");
        assert.ok(existsSync(output), "image PDF delivered");
      } else {
        // …or the block names 哪页、哪类、几处 (30-2).
        assert.equal(applied.status, 409);
        assert.ok(["visual_perception_residual_requires_review", "visual_ocr_legal_facts_changed"].includes(body.error!), body.error);
        assert.ok(Array.isArray(body.pages) && body.pages.length >= 1, "pages detail present");
        for (const entry of body.pages!) {
          assert.ok(Number.isInteger(entry.page) && entry.page >= 1, `page ${entry.page}`);
          assert.equal(typeof entry.kind, "string");
          assert.ok(Number.isInteger(entry.residuals) && entry.residuals >= 0);
          assert.ok(Number.isInteger(entry.money) && entry.money >= 0);
          assert.ok(Number.isInteger(entry.dates) && entry.dates >= 0);
        }
        assert.ok(body.pages!.some(entry => entry.residuals > 0 || entry.money > 0 || entry.dates > 0), "at least one count nonzero");
        assert.equal(existsSync(output), false, "no output on block");
      }
    } finally {
      await engine.dispose();
    }
  } finally {
    if (session.snapshot().phase === "applied") await post("shutdown", {}).catch(() => {});
    else await post("cancel", {}).catch(() => {});
    await server.closed;
  }
});

// ── 改法2 · multi-page aggregation + 409 {error,pages} exposure ─────────────

const THREE_PAGE_PDF = async () => pagesToPdf([
  await renderPage([`原告${NAME_A}诉${NAME_B}交通事故纠纷一案`, "本院于2024年3月15日立案受理", FEE_LINE]),
  await renderPage([MONEY_LINE, `${NAME_A}已预交上述费用`]),
  await renderPage([DATE_LINE, `${NAME_B}的车辆已投保交强险`]),
]);

test("改法2 · all failing pages aggregate into one {error,pages} block with per-page money/date counts", { timeout: 600000 }, async () => {
  const sandbox = mkdtempSync(join(root, "aggregate-"));
  const pdf = await THREE_PAGE_PDF();
  const session = await prepareVisualReview(pdf, { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  try {
    await session.detect(engine, { vaultRoot: join(sandbox, "empty-vault") });
    const pages = session.snapshot().pages;
    assert.equal(pages.length, 3);
    // Reviewer masks the money row (page 2) and the date row (page 3) — the
    // rescan then misses those facts and the utility gate must say which page.
    session.decision({ op: "add", page: 1, revision: pages[1]!.revision, box: rowStrip(0) });
    session.decision({ op: "add", page: 2, revision: pages[2]!.revision, box: rowStrip(0) });
    for (let i = 0; i < 3; i++) {
      const revision = session.snapshot().pages[i]!.revision;
      await session.original(i);
      await session.preview(i, revision);
      session.decision({ op: "confirm", page: i, revision });
    }
    const error = await rejectDetail(session.renderApproved());
    assert.ok(["visual_perception_residual_requires_review", "visual_ocr_legal_facts_changed"].includes(error.message), error.message);
    const pagesDetail = (error.detail as { pages: { page: number; kind: string; residuals: number; money: number; dates: number }[] }).pages;
    assert.ok(pagesDetail.some(entry => entry.page === 2 && entry.money >= 1), `page 2 money detail: ${JSON.stringify(pagesDetail)}`);
    assert.ok(pagesDetail.some(entry => entry.page === 3 && entry.dates >= 1), `page 3 date detail: ${JSON.stringify(pagesDetail)}`);
    for (const entry of pagesDetail) {
      assert.equal(Number.isInteger(entry.page), true);
      assert.equal(Number.isInteger(entry.residuals) && entry.residuals >= 0, true);
      assert.equal(Number.isInteger(entry.money) && entry.money >= 0, true);
      assert.equal(Number.isInteger(entry.dates) && entry.dates >= 0, true);
    }
    assertNoSurface(pagesDetail, "aggregated pages detail");
  } finally {
    await session.dispose();
    await engine.dispose();
  }
});

test("30-3/改法2 · the 409 apply response carries {error,pages} and never a surface; panel renders the block list with jump", { timeout: 600000 }, async () => {
  const sandbox = mkdtempSync(join(root, "http-"));
  const pdf = await THREE_PAGE_PDF();
  const session = await prepareVisualReview(pdf, { format: "pdf" });
  const output = join(sandbox, "out.sanitized.pdf");
  const server = await startVisualReviewServer({ session, vaultRoot: join(sandbox, "vault"), matterId: "t30-http", outPath: output });
  const base = server.url.replace(/\/$/, "");
  const origin = new URL(server.url).origin;
  const post = (path: string, body: unknown) => fetch(`${base}/api/${path}`, { method: "POST", headers: { "content-type": "application/json", "x-lca-review": "1", origin }, body: JSON.stringify(body ?? {}) });
  try {
    const engine = createEngine({ mode: "alias" });
    try {
      await session.detect(engine, { vaultRoot: join(sandbox, "empty-vault") });
      const pages = session.snapshot().pages;
      for (const [i, strip] of [[1, true], [2, true]] as const) {
        if (strip) await post("decision", { page: i, revision: pages[i]!.revision, op: "add", box: rowStrip(0) });
      }
      for (let i = 0; i < 3; i++) {
        const revision = session.snapshot().pages[i]!.revision;
        await fetch(`${base}/api/page?page=${i}&view=original`);
        await fetch(`${base}/api/page?page=${i}&revision=${revision}`);
        const confirmed = await post("decision", { page: i, revision, op: "confirm" });
        assert.equal(confirmed.ok, true);
      }
      const applied = await post("apply", {});
      assert.equal(applied.status, 409);
      const body = await applied.json() as { error: string; pages: { page: number; kind: string; residuals: number; money: number; dates: number }[] };
      assert.ok(["visual_perception_residual_requires_review", "visual_ocr_legal_facts_changed"].includes(body.error), body.error);
      assert.ok(Array.isArray(body.pages) && body.pages.length >= 2, `pages present: ${JSON.stringify(body.pages)}`);
      assert.ok(body.pages.some(entry => entry.page === 2 && entry.money >= 1));
      assert.ok(body.pages.some(entry => entry.page === 3 && entry.dates >= 1));
      assertNoSurface(body, "409 body");
      assert.equal(existsSync(output), false);
    } finally {
      await engine.dispose();
    }
    // Panel wiring: the block list renders page/kind/counts with jump and
    // per-box mask buttons.
    for (const fragment of ["blockdetail", "转到该页", "加框遮盖(", "blockfix", "残留 ", "金额差异 ", "日期差异 ", "KIND_LABEL={ocr:'文本识别',seal:'印章',signature:'签名'"]) {
      assert.ok(VISUAL_PANEL_HTML.includes(fragment), `panel carries ${fragment}`);
    }
  } finally {
    await post("cancel", {}).catch(() => {});
    await server.closed;
  }
});
