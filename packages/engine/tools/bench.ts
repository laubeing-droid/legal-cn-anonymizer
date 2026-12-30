// Bench: the five performance numbers, measured on synthetic material only,
// written to eval/results/perf.json and reported on stdout.
//
//   1. docx single-file seconds — a synthetic single-document .docx scrubbed
//      end-to-end (scrubDocxBuffer over the full engine: rules + NER).
//   2. memory p95 MB — RSS sampled per run; under --expose-gc (the npm script
//      runs `node --expose-gc`) a full GC runs before each sample, so the p95
//      carries GC headroom rather than accumulated garbage.
//   3. per-1000-chars p95 ms — the engine end-to-end (ner-worker口径) on a
//      ~1030-character synthetic document, same shape as bench:ner.
//   4. PDF p95 s (ticket 15) — synthetic 10-page ≈4.2万字 legal document
//      through scrubPdfBuffer, dual mode (the default deliverable path:
//      rasterized burn + invisible sanitized text layer + page markers),
//      full engine. burn-mode runs are recorded as reference data, not gated.
//   5. xlsx p95 s (ticket 15) — synthetic ≈1270-cell roster workbook through
//      scrubXlsxBuffer (excel_model primary path), per-cell full engine
//      (rules + NER worker round trip — the dominant cost by construction).
//
// Four blocking performance gates (the script exits 1 when over):
//   docx >= 10 s | 1000-chars p95 > 2000 ms
//   | pdf dual p95 >= PDF_GATE_SECONDS | xlsx p95 >= XLSX_GATE_SECONDS.
// Memory retains the 730 MB comparison but is non-blocking by owner disposition.
// Run: npm run bench [output.json]

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import { PDFDocument } from "@cantoo/pdf-lib";
import fontkit from "@cantoo/fontkit";
import {
  createEngine,
  scrubDocxBuffer,
  scrubPdfBuffer,
  scrubXlsxBuffer,
  type ScrubReceipt,
} from "../src/index.ts";
import { buildReleaseManifest, RELEASE_MANIFEST_NAME } from "../src/dist/release.ts";
import { pullRelease } from "../src/dist/pull.ts";
import { PDF_FONT_ASSET_ID, PDF_FONT_FILE_NAME } from "../src/dist/font.ts";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const outPath =
  process.argv[2] ?? join(here, "eval", "results", "perf.json");

// Ticket F7: the PDF export face takes its CJK font from the vault through the
// model-release channel (never from the npm package). Seed a bench-local vault
// via the same release machinery and point LCA_VAULT_ROOT at it, so the bench
// measures the real deliverable path hermetically.
const benchVault = mkdtempSync(join(tmpdir(), "lca-bench-vault-"));
process.env.LCA_VAULT_ROOT = benchVault;
const benchChannel = mkdtempSync(join(tmpdir(), "lca-bench-channel-"));
const fontMasterDir = join(here, "..", "..", "models", PDF_FONT_ASSET_ID);
const benchManifest = await buildReleaseManifest([fontMasterDir]);
writeFileSync(join(benchChannel, RELEASE_MANIFEST_NAME), JSON.stringify(benchManifest));
mkdirSync(join(benchChannel, PDF_FONT_ASSET_ID), { recursive: true });
for (const name of Object.keys(benchManifest.assets[PDF_FONT_ASSET_ID]!.files)) {
  cpSync(join(fontMasterDir, name), join(benchChannel, PDF_FONT_ASSET_ID, name));
}
await pullRelease(benchChannel, benchVault, PDF_FONT_ASSET_ID);
const masterFontPath = join(fontMasterDir, PDF_FONT_FILE_NAME);

// ── synthetic fixtures (invented values only, never real case data) ─────────

// ~1030-char document for the 千字口径: the bench:ner shape.
const KILO_DOC = (
  "本院经审理查明，原告张三与被告李四于二〇二四年签订房屋租赁合同，约定月租金四千五百元。" +
  "被告委托诉讼代理人为北京宏图科技有限公司职员林晓梅，到庭参加诉讼。" +
  "涉案房屋位于江州市临江区幸福路八十八号三栋二单元，建筑面积九十六平方米。" +
  "经查，甲公司与乙公司均确认合同编号HT-2024-0317项下欠款已部分清偿。" +
  "联系电话13812345678，证件号110105199003074210，案号（2026）海民初1024号。"
).repeat(5);

// Synthetic single .docx (~4.7k chars ≈ one representative legal document):
// paragraphs of legal-style text with rule-layer surfaces and names for NER.
const DOC_PARAGRAPH =
  "本院经审理查明，原告张三与被告李四签订房屋租赁合同，联系电话13812345678，" +
  "证件号110105199003074210，被告为北京宏图科技有限公司职员林晓梅。" +
  "涉案房屋位于江州市临江区幸福路八十八号三栋二单元，约定月租金四千五百元，" +
  "案号（2026）海民初1024号，合同编号HT-2024-0317。";
const DOC_CHARS = DOC_PARAGRAPH.length * 24; // 24 paragraphs
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const DOCUMENT_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W_NS}><w:body>` +
  Array.from({ length: 24 }, (_, i) => `<w:p><w:r><w:t>第${i + 1}节。${DOC_PARAGRAPH}</w:t></w:r></w:p>`).join("") +
  `</w:body></w:document>`;
const CONTENT_TYPES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>` +
  `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
  `</Types>`;
const ROOT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

async function buildFixtureDocx(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES_XML);
  zip.file("_rels/.rels", ROOT_RELS_XML);
  zip.file("word/document.xml", DOCUMENT_XML);
  return zip.generateAsync({ type: "uint8array" });
}

// Ticket-15 pinned gates (wave-2 end, pinned from this ticket's own calibration
// run archived in eval/results/perf-calibration.json — never pre-set). 定标依据:
//   机器 = Intel i5-10400F 6C12T @2.90GHz / 32GB RAM / win32 x64 / node v26.13.1
//   （开发机，施工单 §0「算力已核」；产品目标机=普通办公机，本门不代表目标机绝对值）；
//   样本 = synthetic fixtures spec'd below（PDF 10 页 ≈4.2万字 legal text；
//   xlsx ≈1272 格两表名册，含公式/富文本/数值格）；
//   口径 = p95（ceil 口径）over the runs below, warmup discarded, full
//   deliverable chain（rules + NER ner-worker + pdfjs 读/栅格化/pdf-lib 写,
//   exceljs 模型逐格引擎）。
// Headroom: pdf pinned at the only external anchor on file（施工方案审核报告
// B9 建议默认线：文本型 PDF ≤ docx 门×2 = 20s；独立定标复跑实测 dual
// p95 1.509s 留 13.3×，archived 跨会话最慢 8.004s 仍留 2.5×）；
// xlsx 无外部锚 — pinned ≈2× measured rounded up to the 5s grid, but the
// grid result yields to the hard constraint of covering the archived
// cross-session spread（独立定标复跑实测 2.152s，字面取整 5s < archived
// 跨会话全距上限 23.741s，会高负载假红 → 30s ≥1.26× 覆盖全距）。
// Re-calibration on another machine: set the constant to null, run
// `npm run bench`, read the measured p95 from perf-calibration.json, pin back.
const PDF_GATE_SECONDS: number | null = 20;
const XLSX_GATE_SECONDS: number | null = 30;

// Synthetic 10-page PDF: 24 legal-style lines per page (≈4.2万字 — a dense
// legal document; ticket-8's 留数 fixture was 10 pages ≈万字, same shape,
// denser text), every page carries rule-layer surfaces
// (phone/id/email/case no.) and NER surfaces (names/org/address).
const PDF_PAGES = 10;
const PDF_LINES_PER_PAGE = 24;
const PDF_PAGE_LINES = [
  "本院经审理查明，原告张三与被告李四签订房屋租赁合同，联系电话13812345678，",
  "证件号110105199003074210，被告为北京宏图科技有限公司职员林晓梅。",
  "涉案房屋位于江州市临江区幸福路八十八号三栋二单元，约定月租金四千五百元，",
  "案号（2026）海民初1024号，合同编号HT-2024-0317，邮箱test.user@example.com。",
];

async function buildFixturePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(readFileSync(masterFontPath), { subset: true });
  for (let p = 0; p < PDF_PAGES; p += 1) {
    const page = doc.addPage([595, 842]);
    let y = 780;
    for (let l = 0; l < PDF_LINES_PER_PAGE; l += 1) {
      page.drawText(PDF_PAGE_LINES[l % PDF_PAGE_LINES.length], { x: 60, y, size: 12, font });
      y -= 30;
    }
  }
  return doc.save({ useObjectStreams: false });
}

// Synthetic workbook (≈ the ticket-10 留数 shape "1204 格"): a 200-row roster
// (6 columns of rule+NER surfaces per row) + formula/rich-text/numeric cells
// + a second sheet — exercise the exceljs model path end to end.
const XLSX_ROWS = 200;
const XLSX_EXTRA_ROWS = 20;

async function buildFixtureXlsx(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const roster = wb.addWorksheet("名册");
  roster.addRow(["姓名", "证件号", "手机号", "银行卡号", "单位", "备注"]);
  for (let i = 0; i < XLSX_ROWS; i += 1) {
    roster.addRow([
      "张三",
      "110105199003074210",
      "13812345678",
      "4111111111111111",
      "北京宏图科技有限公司",
      `案号（2026）海民初${1000 + i}号`,
    ]);
  }
  const tail = XLSX_ROWS + 2;
  roster.getCell(`F${tail}`).value = {
    formula: 'CONCATENATE("13812345678", "号")',
    result: "13812345678号",
  };
  roster.getCell(`G${tail}`).value = {
    richText: [{ text: "138" }, { text: "12345678" }],
  };
  roster.getCell(`H${tail}`).value = 13900139000;
  const extra = wb.addWorksheet("补充");
  extra.addRow(["单位", "手机号", "地址"]);
  for (let i = 0; i < XLSX_EXTRA_ROWS; i += 1) {
    extra.addRow([
      "北京宏图科技有限公司",
      "13812345678",
      "江州市临江区幸福路八十八号三栋二单元",
    ]);
  }
  return (await wb.xlsx.writeBuffer()) as unknown as Uint8Array;
}

// ── measurement helpers ──────────────────────────────────────────────────────

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[index]! * 1000) / 1000;
}
const round = (x: number): number => Math.round(x * 1000) / 1000;

function sampleRssMb(): number {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (typeof gc === "function") gc(); // GC headroom before the sample
  return process.memoryUsage().rss / (1024 * 1024);
}

// Each phase owns a fresh worker. On a native runtime loader regression
// later phases could time only rules and still publish a "model" benchmark.
const modelChecks = { calls: 0, releases: new Set<string>() };
function measuredEngine() {
  const engine = createEngine({ mode: "partial" });
  const run = engine.scrubText;
  const checked: typeof run = async (text, options) => {
    const result = await run(text, options);
    const ner = result.receipt.ner;
    if (!ner.available) throw new Error("bench_requires_ner:" + ner.reason);
    modelChecks.calls++;
    modelChecks.releases.add(ner.modelReleaseTag);
    return result;
  };
  return { ...engine, scrubText: checked };
}

// ── 1+2: docx single file + memory ───────────────────────────────────────────

const DOCX_WARMUP = 2;
const DOCX_RUNS = 5;

const fixture = await buildFixtureDocx();
const engineDocx = measuredEngine();
const docxSeconds: number[] = [];
const rssSamples: number[] = [];
let docxSpans = 0;
let docxChars = 0;
try {
  for (let r = 0; r < DOCX_WARMUP + DOCX_RUNS; r += 1) {
    const t0 = performance.now();
    const result = await scrubDocxBuffer(fixture, engineDocx);
    const seconds = (performance.now() - t0) / 1000;
    if (r >= DOCX_WARMUP) docxSeconds.push(seconds);
    rssSamples.push(sampleRssMb());
    docxSpans = (result.receipt as ScrubReceipt).spans.length;
    docxChars = result.text.length;
  }
} finally {
  await engineDocx.dispose();
}

// ── 3: per-1000-chars p95 (engine end-to-end, ner-worker口径) ────────────────

const KILO_WARMUP = 3;
const KILO_RUNS = 12;
const engineKilo = measuredEngine();
const kiloRuns: number[] = [];
let kiloSpans = 0;
try {
  for (let i = 0; i < KILO_WARMUP + KILO_RUNS; i += 1) {
    const t0 = performance.now();
    const result = await engineKilo.scrubText(KILO_DOC);
    const ms = performance.now() - t0;
    if (i >= KILO_WARMUP) kiloRuns.push(ms);
    kiloSpans = result.receipt.spans.length;
  }
} finally {
  await engineKilo.dispose();
}

// ── 4: PDF dual mode (ticket-15 gate) + burn mode (reference only) ──────────

const PDF_WARMUP = 1;
const PDF_RUNS = 5;
const PDF_BURN_RUNS = 3;

const fixturePdf = await buildFixturePdf();
const pdfChars = PDF_PAGES * PDF_LINES_PER_PAGE * PDF_PAGE_LINES.join("").length;
const enginePdf = measuredEngine();
const pdfDualRunsMs: number[] = [];
const pdfBurnRunsMs: number[] = [];
const pdfRssSamples: number[] = [];
let pdfPagesOut = 0;
let pdfSpans = 0;
let pdfBoxes = 0;
try {
  for (let r = 0; r < PDF_WARMUP + PDF_RUNS; r += 1) {
    const t0 = performance.now();
    const result = await scrubPdfBuffer(fixturePdf, enginePdf);
    const ms = performance.now() - t0;
    if (r >= PDF_WARMUP) pdfDualRunsMs.push(ms);
    pdfRssSamples.push(sampleRssMb());
    pdfPagesOut = result.writeback.pages;
    pdfSpans = result.writeback.replacementsApplied;
    pdfBoxes = result.writeback.redactionBoxes;
  }
  for (let r = 0; r < PDF_BURN_RUNS; r += 1) {
    const t0 = performance.now();
    await scrubPdfBuffer(fixturePdf, enginePdf, { output: "burn" });
    pdfBurnRunsMs.push(performance.now() - t0);
  }
} finally {
  await enginePdf.dispose();
}

// ── 5: xlsx excel_model path (ticket-15 gate) ───────────────────────────────

const XLSX_WARMUP = 1;
const XLSX_RUNS = 5;

const fixtureXlsx = await buildFixtureXlsx();
const engineXlsx = measuredEngine();
const xlsxRunsMs: number[] = [];
const xlsxRssSamples: number[] = [];
let xlsxCells = 0;
let xlsxChanged = 0;
try {
  for (let r = 0; r < XLSX_WARMUP + XLSX_RUNS; r += 1) {
    const t0 = performance.now();
    const result = await scrubXlsxBuffer(fixtureXlsx, engineXlsx);
    const ms = performance.now() - t0;
    if (r >= XLSX_WARMUP) xlsxRunsMs.push(ms);
    xlsxRssSamples.push(sampleRssMb());
    xlsxCells = result.writeback.cellsScanned;
    xlsxChanged = result.writeback.cellsChanged;
  }
} finally {
  await engineXlsx.dispose();
}

// ── gates + report ───────────────────────────────────────────────────────────

const docxSecondsP95 = percentile(docxSeconds, 95);
const rssP95Mb = percentile(rssSamples, 95);
const kiloP95Ms = percentile(kiloRuns, 95);
const pdfDualP95Sec = percentile(pdfDualRunsMs, 95) / 1000;
const pdfBurnP95Sec = percentile(pdfBurnRunsMs, 95) / 1000;
const xlsxP95Sec = percentile(xlsxRunsMs, 95) / 1000;

const gates: {
  docx: { valueSec: number; max: number; within: boolean };
  memory: { valueMb: number; max: number; within: boolean; blocking: false; ownerDisposition: string };
  kiloChars: { valueMs: number; max: number; within: boolean };
  pdf?: { valueSec: number; max: number; within: boolean };
  xlsx?: { valueSec: number; max: number; within: boolean };
} = {
  docx: { valueSec: docxSecondsP95, max: 10, within: docxSecondsP95 < 10 },
  memory: { valueMb: rssP95Mb, max: 730, within: rssP95Mb < 730, blocking: false, ownerDisposition: "业主裁决：p95约765MiB问题不大，以后蒸馏NER；730仅保留历史比较，不阻断本批，停止内存优化。" },
  kiloChars: { valueMs: kiloP95Ms, max: 2000, within: kiloP95Ms <= 2000 },
};
const overGates = [
  !gates.docx.within && `docx ${docxSecondsP95}s >= 10s`,
  !gates.kiloChars.within && `千字 p95 ${kiloP95Ms}ms > 2000ms`,
].filter(Boolean) as string[];
const gatesPinned = PDF_GATE_SECONDS !== null && XLSX_GATE_SECONDS !== null;
if (PDF_GATE_SECONDS !== null) {
  const within = pdfDualP95Sec < PDF_GATE_SECONDS;
  gates.pdf = { valueSec: pdfDualP95Sec, max: PDF_GATE_SECONDS, within };
  if (!within) overGates.push(`pdf dual p95 ${pdfDualP95Sec}s >= ${PDF_GATE_SECONDS}s`);
}
if (XLSX_GATE_SECONDS !== null) {
  const within = xlsxP95Sec < XLSX_GATE_SECONDS;
  gates.xlsx = { valueSec: xlsxP95Sec, max: XLSX_GATE_SECONDS, within };
  if (!within) overGates.push(`xlsx p95 ${xlsxP95Sec}s >= ${XLSX_GATE_SECONDS}s`);
}

const calibrationNotes = {
  machine:
    "Intel(R) Core(TM) i5-10400F CPU @ 2.90GHz（6C12T）/ 32GB RAM / win32 x64 / node v26.13.1（开发机；产品目标机=普通办公机，定标数不代表目标机绝对值）",
  samplePdf: `synthetic ${PDF_PAGES} 页 × ${PDF_LINES_PER_PAGE} 行法律文本 ≈${pdfChars} 字（票8 留数同形制：10 页法律文档，文本更密），每页含规则面（电话/证件/邮箱/案号）与 NER 面（人名/机构/地址）`,
  sampleXlsx: `synthetic 两表名册 ≈${xlsxCells} 格（名册 ${XLSX_ROWS + 1} 行×6 列含姓名/证件/电话/银行卡/单位/案号 + 公式/富文本/数值格；补充 ${XLSX_EXTRA_ROWS + 1} 行×3 列），票10 留数同形「1204 格」`,
  methodology:
    "p95=ceil 口径（与本文件既有指标同尺）；warmup 不计时；全交付链口径（rules+NER ner-worker+格式回写）；每轮采样前 --expose-gc 全量 GC",
};

if (!gatesPinned) {
  // Calibration run (ticket 15): gates unpinned — measure and archive the
  // raw numbers as the pinning basis, then set PDF_GATE_SECONDS/XLSX_GATE_
  // SECONDS in this file from the measured p95 values.
  const calibration = {
    ticket: "15",
    date: new Date().toISOString().slice(0, 10),
    scope: "PDF/Excel 性能门定标实测（定标依据：机器/样本/口径；钉门后本文件为定标依据存档）",
    ...calibrationNotes,
    config: {
      pdf: { warmup: PDF_WARMUP, runs: PDF_RUNS, burnRuns: PDF_BURN_RUNS, output: "dual", pageMarker: "default on" },
      xlsx: { warmup: XLSX_WARMUP, runs: XLSX_RUNS, strategy: "excel_model" },
    },
    results: {
      pdfDualSeconds: { runsRaw: pdfDualRunsMs.map(round), p95: pdfDualP95Sec, pages: pdfPagesOut, spansPerRun: pdfSpans, redactionBoxes: pdfBoxes },
      pdfBurnSeconds: { runsRaw: pdfBurnRunsMs.map(round), p95: pdfBurnP95Sec, note: "reference only — 烧黑是 dual 的子路径，门定在交付默认 dual 路上" },
      pdfRssMb: { samplesRaw: pdfRssSamples.map(round), note: "reference only — docx 内存保留既有730MB比较，按业主裁决不阻断" },
      xlsxSeconds: { runsRaw: xlsxRunsMs.map(round), p95: xlsxP95Sec, cellsScanned: xlsxCells, cellsChanged: xlsxChanged },
      xlsxRssMb: { samplesRaw: xlsxRssSamples.map(round), note: "reference only — docx 内存保留既有比较，按业主裁决不阻断" },
    },
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(
    join(dirname(outPath), "perf-calibration.json"),
    `${JSON.stringify(calibration, null, 2)}\n`,
    "utf8",
  );
  console.log(
    `gates unpinned — perf-calibration.json written; pdf dual p95=${pdfDualP95Sec}s burn p95=${pdfBurnP95Sec}s xlsx p95=${xlsxP95Sec}s; pin PDF_GATE_SECONDS/XLSX_GATE_SECONDS in tools/bench.ts`,
  );
  process.exit(0);
}

const report = {
  ticket: "7+15",
  ner: { verifiedCalls: modelChecks.calls, releases: [...modelChecks.releases] },
  date: new Date().toISOString().slice(0, 10),
  scope: "性能五数字实测留数（四性能阻断门超门即 exit 1；内存按业主裁决只留数比较）",
  document: {
    docxChars: DOC_CHARS,
    kiloChars: KILO_DOC.length,
    pdfChars,
    xlsxCellsScanned: xlsxCells,
    synthetic: true,
  },
  environment: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    gcExposed: typeof (globalThis as { gc?: () => void }).gc === "function",
  },
  config: {
    docx: { warmup: DOCX_WARMUP, runs: DOCX_RUNS, strategy: "in_place" },
    kiloChars: { warmup: KILO_WARMUP, runs: KILO_RUNS },
    pdf: { warmup: PDF_WARMUP, runs: PDF_RUNS, burnRuns: PDF_BURN_RUNS, output: "dual" },
    xlsx: { warmup: XLSX_WARMUP, runs: XLSX_RUNS, strategy: "excel_model" },
    percentile: "p95（ceil 口径）",
  },
  results: {
    docxSingleFileSeconds: { runsRaw: docxSeconds.map(round), p95: docxSecondsP95, spansPerRun: docxSpans, chars: docxChars },
    memoryRssMb: { samplesRaw: rssSamples.map(round), p95: rssP95Mb, gcBeforeSample: true },
    kiloCharsMs: { runsRaw: kiloRuns.map(round), p95: kiloP95Ms, spansPerCall: kiloSpans },
    pdfDualSeconds: { runsRaw: pdfDualRunsMs.map(round), p95: pdfDualP95Sec, pages: pdfPagesOut, spansPerRun: pdfSpans, redactionBoxes: pdfBoxes, rssSamples: pdfRssSamples.map(round) },
    pdfBurnSeconds: { runsRaw: pdfBurnRunsMs.map(round), p95: pdfBurnP95Sec, gated: false },
    xlsxSeconds: { runsRaw: xlsxRunsMs.map(round), p95: xlsxP95Sec, cellsScanned: xlsxCells, cellsChanged: xlsxChanged, rssSamples: xlsxRssSamples.map(round) },
  },
  gates,
  overGates,
  withinAllGates: overGates.length === 0,
  calibration: {
    basis: "eval/results/perf-calibration.json（票15 波末定标实测：机器/样本/口径全录；date 字段为脚本既定 UTC 戳）",
    ...calibrationNotes,
    pinning: `pdf dual 门 ${PDF_GATE_SECONDS}s（审核报告 B9 建议默认线：文本型 PDF ≤ docx 门×2=20s，对实测 ${pdfDualP95Sec}s 留 ${Math.round((PDF_GATE_SECONDS! / pdfDualP95Sec) * 10) / 10}× 余量）；xlsx 门 ${XLSX_GATE_SECONDS}s（无外部锚，≈2× 实测取整，覆盖跨机 NER worker 方差）`,
  },
  notes: [
    "docx 单文件=合成单文档全链路（scrubDocxBuffer 含 zip 解析+原位回写+zip 重压缩）。",
    "内存 p95 口径：每轮采样前 --expose-gc 全量 GC（GC 余量），取 RSS p95；RSS 含已载入的 NER 模型与 onnxruntime arena（大头，不随 GC 归零），为全引擎交付路径的真实占用。",
    "千字 p95 口径：引擎端到端（ner-worker 往返含规则层与票7交付检查），与 bench:ner 验收口径一致。",
    "PDF 门口径：scrubPdfBuffer dual（交付默认路=栅格化烧黑+不可见净化文本层+页码标识）全链路，pdfjs 读+引擎（规则+NER）+栅格化+pdf-lib 写；burn 模式只留数参考不设门。",
    "Excel 门口径：scrubXlsxBuffer excel_model 主路，逐格全引擎（规则+NER worker 往返——逐格往返是结构性主导成本）；zip 级 sharedStrings 兜底路与烧黑同属降级面，不设门。",
    "PDF/Excel 的 RSS 采样只留数参考；docx 内存也按业主裁决不阻断，730基准及within实测比较保留。",
    "开发期数字只记录不卡流（施工单 §0 铁律 7）；本脚本四性能阻断门超门即 exit 1，供波末验收调用。",
  ],
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
// Bench-local vault/channel fixtures are disposable (ticket F7 seeding).
rmSync(benchChannel, { recursive: true, force: true });
rmSync(benchVault, { recursive: true, force: true });
console.log(`perf.json written: ${outPath}`);
console.log(
  JSON.stringify(
    {
      docxSingleFileSeconds: report.results.docxSingleFileSeconds.p95,
      memoryP95Mb: report.results.memoryRssMb.p95,
      kiloCharsP95Ms: report.results.kiloCharsMs.p95,
      pdfDualP95Seconds: report.results.pdfDualSeconds.p95,
      xlsxP95Seconds: report.results.xlsxSeconds.p95,
      withinAllGates: report.withinAllGates,
      overGates,
    },
    null,
    2,
  ),
);
if (overGates.length > 0) {
  console.error(`bench gates FAILED: ${overGates.join("; ")}`);
  process.exit(1);
}
