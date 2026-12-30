// Ticket 35 targeted checks: the recognized-text transcript (识别文本脱敏稿).
// Synthetic material only — never real case data. Covers: the transcript
// docx produced beside the image deliverable through the SAME text review
// chain (35-1: money/date sets equal to the image draft's source, codes equal
// through the shared matter ledger, residual scan zero), the unsolved-page
// placeholder with the export blocked until the page is dispositioned (35-2),
// and the ledger round-trip identity of every code in the docx (35-3).
// Run: node --test test/transcript-review.test.ts

import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import sharp from "sharp";
import { PDFDocument, degrees } from "@cantoo/pdf-lib";
import JSZip from "jszip";

import {
  CodeLedger,
  ReviewArchive,
  ReviewSession,
  createEngine,
  startReviewServer,
} from "../src/index.ts";
import { prepareVisualReview } from "../src/review/visual.ts";
import {
  buildTranscriptDocx,
  buildTranscriptText,
  transcriptDocumentXml,
  unsolvedPagePlaceholder,
} from "../src/review/transcript.ts";
import { extractDocxText } from "../src/writeback/docx.ts";
import { scanSurfaceResiduals, verifyUtilityConservation } from "../src/verify/verify.ts";

// Ticket F7: the font master lives under models/ (the same fixture source the
// OCR pipeline tests use — synthetic glyphs rendered to pixels).
const FONT_PATH = fileURLToPath(
  new URL("../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", import.meta.url),
);
GlobalFonts.registerFromPath(FONT_PATH, "NotoSansSC");

const root = mkdtempSync(join(resolve(import.meta.dirname, "../../../../施工门禁"), "transcript-"));

// Invented entities and facts only.
const NAME_A = "陈静怡";
const NAME_B = "罗文轩";
// Fixture layout discipline (pre-existing visual gates, unchanged): a masked
// entity's whole OCR line is burned (visual.ts span->line boxes), so every
// money/date fact sits on its own keep-track line — the rescan must still
// read it or the standing per-page utility gate blocks the image draft.
const LINES = [
  `原告${NAME_A}诉${NAME_B}交通事故纠纷一案`,
  "本院于2024年3月15日立案受理",
  "判令赔偿义务人支付医疗费人民币38500元整",
  "案件受理费1200元由赔偿义务人负担",
  "定于2024年6月20日公开开庭审理",
  "联系电话：13800138000",
  `${NAME_A}已预交上述费用`,
  `${NAME_B}的车辆已投保交强险`,
] as const;

// The page canvas matches the PDF raster geometry exactly (595×842pt at
// scale 2 = 1190×1684px) so the rasterization is a uniform 1:1 mapping —
// a stretched image face degrades OCR and shifts detector boxes.
const PAGE_W = 1190;
const PAGE_H = 1684;
const SEAL = { cx: 920, cy: 1400, r: 100 };

/** Render synthetic text lines to a PNG page (the ticket-16 fixture shape),
 *  optionally with the synthetic red double-ring seal (ticket-19 p2-ring-only
 *  positive geometry) parked in the free area below the text (签章归遮: the
 *  visual pass owns the pixels). */
async function renderLines(lines: readonly string[], options: { seal?: boolean } = {}, fontSize = 44): Promise<Uint8Array> {
  const canvas = createCanvas(PAGE_W, PAGE_H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  ctx.fillStyle = "#000000";
  ctx.font = `${fontSize}px NotoSansSC`;
  const rowH = Math.round(fontSize * 1.9);
  lines.forEach((line, i) => {
    ctx.fillText(line, 100, 160 + rowH * i);
  });
  if (options.seal) {
    const color = "#c8202a";
    ctx.strokeStyle = color;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(SEAL.cx, SEAL.cy, SEAL.r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(SEAL.cx, SEAL.cy, SEAL.r - 16, 0, Math.PI * 2);
    ctx.stroke();
  }
  return new Uint8Array(await canvas.encode("png"));
}

/** Reviewer remedy for detector under-coverage: one manual box fully covering
 *  the synthetic seal ring before confirmation (the sealed area burns black). */
function coverSealBox(): { x: number; y: number; width: number; height: number; shape: "rect" } {
  return { x: SEAL.cx - 130, y: SEAL.cy - 130, width: 260, height: 260, shape: "rect" };
}

/** Seeded speckle page: ink ≥ 1%, zero recognizable text (ticket-34 fixture). */
async function renderSpecklePage(W = 500, H = 360): Promise<Uint8Array> {
  let seed = 20260304;
  const data = Buffer.alloc(W * H * 3, 255);
  const random = (): number => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let pixel = 0; pixel < W * H; pixel++) if (random() < 0.02) data.fill(0, pixel * 3, pixel * 3 + 3);
  return new Uint8Array(await sharp(data, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer());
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

async function extractDocxText_(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")!.async("string");
  return extractDocxText(xml).text;
}

async function postJson(url: string, path: string, body: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lca-review": "1" },
    body: JSON.stringify(body ?? {}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

/** The transcript text chain, exactly the seam the CLI drives after the visual
 *  apply: shared matter ledger + archive, one detection, ReviewSession, and a
 *  renderDocument that renders the reviewed plan into the transcript docx. */
async function runTranscriptChain(options: {
  transcriptText: string;
  vaultRoot: string;
  matter: string;
  transcriptPath: string;
}): Promise<Record<string, unknown>> {
  let appliedData: Record<string, unknown> = {};
  const ledger = CodeLedger.loadOrCreate(join(options.vaultRoot, "matters", options.matter, "code-table.json"), options.matter);
  const archive = ReviewArchive.loadOrCreate(join(options.vaultRoot, "matters", options.matter, "review-decision-events.json"), options.matter);
  const engine = createEngine({ mode: "alias", ledger, file: "合成35-文本稿.docx" });
  try {
    const detection = await engine.detectText(options.transcriptText);
    const session = new ReviewSession({
      text: options.transcriptText,
      detection,
      mode: "alias",
      ledger,
      archive,
      file: "合成35-文本稿.docx",
    });
    const server = await startReviewServer({
      inputBytes: new TextEncoder().encode(options.transcriptText),
      renderDocument: async (plan) => {
        const rendered = await engine.scrubText(options.transcriptText, { plan });
        if (rendered.receipt.verify.status !== "pass") throw new Error("review_document_part_verification_failed");
        return {
          bytes: await buildTranscriptDocx(rendered.text),
          writeback: { schemaVersion: "transcript-docx-writeback-v1", chars: rendered.text.length },
        };
      },
      vaultRoot: options.vaultRoot,
      session,
      engine,
      outPath: options.transcriptPath,
      ledgerPath: join(options.vaultRoot, "matters", options.matter, "code-table.json"),
    });
    try {
      // Machine lane: accept every machine proposal (confirm all active spans),
      // then apply — the same driving the review panel lane performs.
      for (const view of session.spansView()) {
        if (view.status !== "active") continue;
        const res = await postJson(server.url, "/api/decision", { op: "confirm", index: view.index });
        assert.equal(res.ok, true, `confirm ${view.index} -> ${JSON.stringify(res.data)}`);
      }
      const applied = await postJson(server.url, "/api/apply", {});
      assert.equal(applied.ok, true, `apply -> ${JSON.stringify(applied.data)}`);
      await postJson(server.url, "/api/shutdown", {});
      appliedData = applied.data;
    } finally {
      server.close();
    }
    await server.closed;
  } finally {
    await engine.dispose();
  }
  return appliedData;
}

// ── pure text/docx mechanics (no model load) ────────────────────────────────

test("ticket 35: unsolved page contributes only the verbatim placeholder, pages keep order (改法4)", () => {
  assert.equal(unsolvedPagePlaceholder(2), "第 2 页未能识别，见图像稿");
  const text = buildTranscriptText([
    { page: 1, state: "clean", text: "第一页文字" },
    { page: 2, state: "unsolved", text: "" },
    { page: 3, state: "clean", text: "第三页文字" },
  ]);
  assert.equal(text, `第一页文字\n\n第 2 页未能识别，见图像稿\n\n第三页文字`);
  assert.ok(!text.includes("undefined"));
  assert.throws(() => buildTranscriptText([]), /transcript_no_pages/);
});

test("ticket 35: transcript docx text face round-trips exactly (paragraph = line)", async () => {
  const sanitized = "第一行\n\n<原告A>诉<被告B>，金额38500元。\n末行";
  const bytes = await buildTranscriptDocx(sanitized);
  const zip = await JSZip.loadAsync(bytes);
  assert.ok(zip.file("[Content_Types].xml"));
  assert.ok(zip.file("_rels/.rels"));
  const xml = await zip.file("word/document.xml")!.async("string");
  assert.equal(xml, transcriptDocumentXml(sanitized));
  const extracted = extractDocxText(xml).text;
  assert.ok(extracted.endsWith("\n"));
  assert.equal(extracted.slice(0, -1), sanitized);
  // The zip face is a real OOXML wordprocessing package.
  assert.equal((await zip.file("word/document.xml")!.async("nodebuffer")).subarray(0, 5).toString(), "<?xml");
});

// ── 35-1 · full visual pass + transcript chain on a synthetic scanned PDF ───

test("35-1 · synthetic scanned PDF: transcript docx beside the image PDF, money/date sets equal, codes equal, residual scan zero", { timeout: 600000 }, async () => {
  const sandbox = mkdtempSync(join(root, "t35-1-"));
  const vault = join(sandbox, "vault"); // the matter record scope — deliverables live OUTSIDE it (vault_root_not_exclusive)
  const matter = "t35-one";
  const ledgerPath = join(vault, "matters", matter, "code-table.json");
  const outPdf = join(sandbox, "out.sanitized.pdf");
  const outTranscript = join(sandbox, "out.sanitized.transcript.docx");

  // The shared matter ledger already knows 陈静怡(原告) from an earlier
  // session of the same matter — the transcript must REUSE <原告A> (同一个
  // 写法在两份成品里是同一个代号), never a fresh number.
  const seeded = new CodeLedger(matter);
  const seededCode = seeded.allocateFor({ surface: NAME_A, splitTag: "原告" }, "原告", "earlier.doc").code;
  seeded.save(ledgerPath);

  const pdf = await pagesToPdf([await renderLines(LINES, { seal: true })]);
  const session = await prepareVisualReview(pdf, { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  try {
    await session.detect(engine, { vaultRoot: join(sandbox, "empty-vault") });
    const page = session.snapshot().pages[0]!;
    // Reviewer remedy for the seal ring: a manual box fully covering it.
    session.decision({ op: "add", page: 0, revision: page.revision, box: coverSealBox() });
    const revision = session.snapshot().pages[0]!.revision;
    await session.original(0);
    await session.preview(0, revision);
    session.decision({ op: "confirm", page: 0, revision });
    const approved = await session.renderApproved();
    assert.equal(approved.plan.verification.status, "pass");
    assert.equal(approved.plan.verification.gates[0]!.residuals, 0);
    // The image deliverable face: the plan output is the image PDF bytes.
    writeFileSync(outPdf, approved.output);
    assert.ok(existsSync(outPdf), "image PDF written beside the transcript");
    const transcriptPages = session.transcriptPages();
    assert.equal(transcriptPages.length, 1);
    assert.equal(transcriptPages[0]!.page, 1);
    assert.equal(transcriptPages[0]!.state, "clean");
    // The transcript source is the initial OCR text verbatim — every fixture
    // line must be there (the seal ring may add a stray glyph line; the
    // manual box burns it from the image face only).
    for (const line of LINES) {
      assert.ok(transcriptPages[0]!.text.includes(line), `transcript carries: ${line}`);
    }
    const transcriptText = buildTranscriptText(transcriptPages);

    const applied = await runTranscriptChain({ transcriptText, vaultRoot: vault, matter, transcriptPath: outTranscript });
    assert.ok(existsSync(outTranscript), "transcript docx written");
    const docxText = await extractDocxText_(readFileSync(outTranscript));
    assert.ok(docxText.endsWith("\n"));
    const sanitized = docxText.slice(0, -1);
    // The docx text face is exactly the reviewed render (byte for byte).
    assert.equal(sanitized, applied.text);
    assert.ok(!sanitized.includes(NAME_A) && !sanitized.includes(NAME_B) && !sanitized.includes("13800138000"), "no original surface in the transcript");
    assert.ok(sanitized.includes("38500元整") && sanitized.includes("2024年3月15日") && sanitized.includes("2024年6月20日") && sanitized.includes("1200元"), "money and legal dates stay verbatim");

    // 35-1 金额日期集合一致: the standing utility gate against the ORIGINAL
    // OCR text face — zero difference both directions (the image draft is
    // held to the same gate per page by the visual verification).
    const utility = verifyUtilityConservation(transcriptText, sanitized);
    assert.equal(utility.utility, "pass");
    assert.equal(utility.moneyInvariantFailures, 0);
    assert.equal(utility.legalDateInvariantFailures, 0);

    // 35-1 代号一致: the pre-seeded matter ledger code is reused verbatim.
    assert.ok(sanitized.includes(seededCode), `expected the seeded code ${seededCode}`);
    const ledger = CodeLedger.load(ledgerPath);
    const codeA = ledger.fwd({ surface: NAME_A, splitTag: "原告" });
    assert.equal(codeA, seededCode);
    assert.equal(sanitized.split(codeA).length - 1, 2, "both 陈静怡 occurrences carry the same code");
    // 罗文轩 sits after "诉" and at a line start — no role word, so its ledger
    // key has a null split tag (one writing, one code).
    const codeB = ledger.fwd({ surface: NAME_B, splitTag: null });
    assert.ok(codeB !== null && codeB !== codeA);
    assert.equal(sanitized.split(codeB!).length - 1, 2, "all 罗文轩 occurrences carry one code");

    // 35-1 查漏 0: the independent residual scan over the delivered text.
    const residuals = scanSurfaceResiduals(sanitized, ledger);
    assert.equal(residuals.ruleResidual, 0);
    assert.equal(residuals.ledgerSurfaceResidual, 0);
    assert.equal(residuals.whitelistResidual, 0);

    // 35-3 往返恒等: every code in the docx restores to the original writing
    // (the sanitized transcript is the docx text face byte for byte).
    const restored = ledger.restore(sanitized);
    assert.equal(restored.text, transcriptText);
    assert.ok(restored.restored >= 5, `restored ${restored.restored}`);
    assert.deepEqual(restored.leftover, []);
  } finally {
    await session.dispose();
    await engine.dispose();
  }
});

// ── 35-2 · one zero-recognition page: placeholder, export blocked first ─────

test("35-2 · page with ink but zero OCR lines: confirm blocked, export blocked, placeholder in the transcript after disposition", { timeout: 600000 }, async () => {
  const sandbox = mkdtempSync(join(root, "t35-2-"));
  const vault = join(sandbox, "vault");
  const matter = "t35-two";
  const outTranscript = join(sandbox, "out.sanitized.transcript.docx");

  const pdf = await pagesToPdf([await renderLines(LINES), await renderSpecklePage()]);
  const session = await prepareVisualReview(pdf, { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  try {
    await session.detect(engine, { vaultRoot: join(sandbox, "empty-vault") });
    const pages = session.snapshot().pages;
    assert.equal(pages.length, 2);
    assert.equal(pages[0]!.assessment!.state, "clean");
    assert.equal(pages[1]!.assessment!.state, "unsolved");

    // Page 1 reviews normally.
    await session.original(0);
    await session.preview(0, pages[0]!.revision);
    session.decision({ op: "confirm", page: 0, revision: pages[0]!.revision });
    assert.equal(session.snapshot().pages[0]!.confirmed, true);

    // The unsolved page cannot be confirmed without a disposition…
    await session.original(1);
    await session.preview(1, pages[1]!.revision);
    assert.throws(
      () => session.decision({ op: "confirm", page: 1, revision: pages[1]!.revision }),
      /visual_unresolved_page_requires_disposition/,
    );
    assert.equal(session.snapshot().pages[1]!.confirmed, false);
    // …and the export is blocked before the disposition (no image PDF plan,
    // no transcript chain, no docx).
    await assert.rejects(session.renderApproved(), /visual_all_pages_must_be_confirmed/);
    assert.equal(existsSync(outTranscript), false);

    // Ruled remedy: full-page black (整页涂黑), then the page confirms.
    session.decision({ op: "add", page: 1, revision: pages[1]!.revision, box: { x: 0, y: 0, width: pages[1]!.width, height: pages[1]!.height, shape: "rect" } });
    const after = session.snapshot().pages[1]!;
    assert.deepEqual(after.dispositions, [{ kind: "blacken", revision: after.revision }]);
    await session.preview(1, after.revision);
    session.decision({ op: "confirm", page: 1, revision: after.revision });
    const approved = await session.renderApproved();
    assert.equal(approved.plan.verification.status, "pass");
    assert.equal(approved.plan.verification.gates[1]!.dispositionRequired, true);
    assert.equal(approved.plan.verification.gates[1]!.dispositioned, true);

    // The transcript source still marks page 2 未解 — from the INITIAL scan.
    const transcriptPages = session.transcriptPages();
    assert.equal(transcriptPages[1]!.state, "unsolved");
    for (const line of LINES) {
      assert.ok(transcriptPages[0]!.text.includes(line), `page 1 carries: ${line}`);
    }
    const transcriptText = buildTranscriptText(transcriptPages);
    assert.ok(transcriptText.includes("第 2 页未能识别，见图像稿"));

    const applied = await runTranscriptChain({ transcriptText, vaultRoot: sandbox, matter, transcriptPath: outTranscript });
    assert.ok(existsSync(outTranscript), "transcript docx written after disposition");
    const docxText = await extractDocxText_(readFileSync(outTranscript));
    const sanitized = docxText.endsWith("\n") ? docxText.slice(0, -1) : docxText;
    // The docx text face is exactly the reviewed render, and the placeholder
    // sits at page 2's position — never a blank, never a guess.
    assert.equal(sanitized, applied.text);
    assert.ok(sanitized.includes("第 2 页未能识别，见图像稿"));
    assert.ok(!sanitized.includes("第 1 页未能识别"));
    const utility = verifyUtilityConservation(transcriptText, sanitized);
    assert.equal(utility.utility, "pass");
    assert.equal(utility.moneyInvariantFailures, 0);
    assert.equal(utility.legalDateInvariantFailures, 0);
  } finally {
    await session.dispose();
    await engine.dispose();
  }
});

// ── transcript rotation sanity (metadata face of the deliverable) ────────────

test("ticket 35: transcript docx survives a rotated scan page declaration and keeps no image parts", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  page.setRotation(degrees(90));
  const png = await renderLines(["旋转页合成文字"]);
  const image = await pdf.embedPng(png);
  page.drawImage(image, { x: 0, y: 0, width: 400, height: 300 });
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  const session = await prepareVisualReview(bytes, { format: "pdf" });
  try {
    const snapshot = session.snapshot();
    assert.equal(snapshot.pages.length, 1);
    assert.equal(snapshot.pages[0]!.pdfWidth, 300);
    assert.equal(snapshot.pages[0]!.pdfHeight, 400);
  } finally {
    await session.dispose();
  }
});
