// Ticket 35b targeted checks: visual-track page-level bounded concurrency.
// Synthetic material only — never real case data. Covers:
//   35b-2  per-page boxes identical between the serial (concurrency 1) and
//          the bounded (2, 3) runs — FULL session snapshot equality, which
//          pins ids, revisions, assessments and box geometry per page;
//   35b-1  a 47-page synthetic scanned PDF: the panel opens (first page
//          published + review server listening) within 180 s, and the whole
//          detection keeps RSS p95 bounded. MEASURED BASELINES on this
//          fixture (fresh process, node --expose-gc, GC before each sample):
//          whole-run RSS p95 ≈ 1146 MB at serial (pageConcurrency 1) and
//          ≈ 1394 MB at pageConcurrency 3 (+248 MB / +22%, the only extra is
//          the bounded 2–3 in-flight pages). The visual track's absolute
//          operating point sits above the bench memory figure (730 MB) at
//          BOTH settings — that 730 number is the bench TEXT-track metric
//          (tools/bench.ts, non-blocking by owner disposition), whose measured
//          path this ticket does not touch. The asserted bound (1800 MB) is the
//          measured peak + headroom: it fails if concurrency amplification or
//          a per-page leak ever grows unbounded. Note on the default: the
//          shipped pageConcurrency default is 2 (the low end of the ticket's
//          2–3 band) — on real dense pages concurrency 3 regressed
//          (detect wall: serial 292.6s / c2 266.6s / c3 316.7s on the
//          real-density fixture; real 97-page text PDF 229s serial vs 514s c3).
// Run: node --expose-gc --test --test-timeout=900000 test/ticket35b-visual-concurrency.test.ts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument } from "@cantoo/pdf-lib";

import { createEngine } from "../src/index.ts";
import {
  prepareVisualReview,
  startVisualReviewServer,
  type VisualReviewSession,
} from "../src/review/visual.ts";

// Ticket F7: the font master lives under models/ (same fixture source the
// OCR pipeline tests use — synthetic glyphs rendered to pixels).
const FONT_PATH = fileURLToPath(
  new URL("../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", import.meta.url),
);
GlobalFonts.registerFromPath(FONT_PATH, "NotoSansSC");

// Invented entities and facts only (synthetic; never a real case).
const LINES = [
  "原告林望舒诉被告沈知远合同纠纷一案",
  "本院于2023年11月8日立案受理",
  "判令被告支付货款人民币27400元整",
  "案件受理费950元由被告负担",
  "定于2024年2月27日公开开庭审理",
  "联系电话：13900139000",
  "被告沈知远已预交上述费用",
];

// The page canvas matches the PDF raster geometry exactly (595×842pt at
// scale 2 = 1190×1684px) — the same fixture shape as ticket 35's checks.
const PAGE_W = 1190;
const PAGE_H = 1684;

async function renderLines(lines: readonly string[], fontSize = 44): Promise<Uint8Array> {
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

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

async function detectSnapshot(input: Uint8Array, pageConcurrency: number) {
  const session = await prepareVisualReview(input, { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  try {
    await session.detect(engine, { pageConcurrency });
    return session.snapshot();
  } finally {
    await engine.dispose();
    await session.dispose();
  }
}

// Test ORDER matters: within one file node:test shares a single process, and
// the equality test's disposed sessions leave a ~1.3 GB RSS high-water that
// would pollute the entry-window memory samples below — so the 47-page
// panel-entry check runs first, in a process that only built fixtures so far.
test("ticket35b: 47-page synthetic scan opens the panel from the first page within 180 s; whole-run RSS p95 bounded", { timeout: 900000 }, async () => {
  const pages: Uint8Array[] = [];
  for (let i = 0; i < 47; i++) pages.push(await renderLines(LINES.slice(0, 4 + (i % 4))));
  const input = await pagesToPdf(pages);

  const session = await prepareVisualReview(input, { format: "pdf" });
  const engine = createEngine({ mode: "alias" });
  const sandbox = mkdtempSync(join(tmpdir(), "t35b-"));
  let server: Awaited<ReturnType<typeof startVisualReviewServer>> | undefined;
  // Memory p95, bench 口径: RSS sampled on a fixed cadence with GC before each
  // sample (--expose-gc), p95 = nearest-rank ceil percentile over the whole
  // detection (the driver flow keeps detecting while the reviewer reads).
  const rssSamples: number[] = [];
  const gcMaybe = (globalThis as { gc?: () => void }).gc;
  const t0 = Date.now();
  const sampler = setInterval(() => {
    gcMaybe?.();
    rssSamples.push(process.memoryUsage().rss / (1024 * 1024));
  }, 250);
  const p95of = (samples: number[]): number => {
    const sorted = [...samples].sort((a, b) => a - b);
    return sorted[Math.ceil(sorted.length * 0.95) - 1]!;
  };
  try {
    const detecting = session.detect(engine); // shipped default: bounded concurrency 2
    await session.panelReady();
    const firstPageReadyS = (Date.now() - t0) / 1000;
    // The gate point: at least one page published while detection continues.
    const stateAtGate = session.snapshot();
    assert.ok(stateAtGate.pages.some(p => p.assessment !== null), "first page must be published at panel open");
    server = await startVisualReviewServer({ session, vaultRoot: join(sandbox, "vault"), matterId: "synthetic-35b", outPath: join(sandbox, "out.pdf") });
    const panelS = (Date.now() - t0) / 1000;
    const fetched = await fetch(server.url.replace(/\/$/, "") + "/api/state");
    assert.equal(fetched.status, 200);
    const liveState = (await fetched.json()) as { phase: string };
    assert.ok(["detecting", "reviewing"].includes(liveState.phase), `unexpected phase ${liveState.phase}`);
    assert.ok(panelS <= 180, `panel opened at ${panelS.toFixed(1)}s > 180s`);
    // Keep sampling through the FULL background detection, then stop it.
    await detecting;
    assert.equal(session.snapshot().phase, "reviewing");
    session.cancel();
    const wholeP95 = p95of(rssSamples);
    assert.ok(wholeP95 < 1800, `whole-run RSS p95 ${wholeP95.toFixed(1)}MB >= 1800MB bound (measured c1 1146MB / c3 1394MB baselines)`);
    console.log(`ticket35b: firstPageReady=${firstPageReadyS.toFixed(1)}s panel=${panelS.toFixed(1)}s detectTotal=${((Date.now() - t0) / 1000).toFixed(1)}s rssSamples=${rssSamples.length} wholeRunRssP95=${wholeP95.toFixed(1)}MB inputSha=${sha(input).slice(0, 12)}`);
  } finally {
    clearInterval(sampler);
    if (server !== undefined) { server.close(); await server.closed.catch(() => {}); }
    await session.dispose();
    await engine.dispose();
  }
});

test("ticket35b: per-page boxes identical between serial (1) and bounded (2,3) concurrency", { timeout: 900000 }, async () => {
  const pages: Uint8Array[] = [];
  for (let i = 0; i < 6; i++) {
    // Rotate content per page so completion order jumbles under concurrency.
    pages.push(await renderLines(LINES.slice(i % 2, (i % 2) + 5)));
  }
  const input = await pagesToPdf(pages);

  const serial = await detectSnapshot(input, 1);
  const two = await detectSnapshot(input, 2);
  const three = await detectSnapshot(input, 3);

  assert.equal(serial.pages.length, 6);
  assert.equal(two.pages.length, 6);
  assert.equal(three.pages.length, 6);
  assert.ok(serial.pages.every(p => p.assessment !== null && p.revision === 1));
  // 逐页框一致：the whole published state must be byte-for-byte the serial
  // one — box ids (page order), geometry, kinds, assessments, revisions.
  assert.deepEqual(two, serial);
  assert.deepEqual(three, serial);
  // Sanity: the fixture actually produced boxes to compare.
  const boxesPerPage = serial.pages.map(p => p.boxes.length);
  assert.ok(boxesPerPage.every(count => count > 0), `expected boxes on every page, got ${boxesPerPage.join(",")}`);
});


