// Ticket-7 bench: the three performance numbers, measured on synthetic
// material only, written to eval/results/perf.json and reported on stdout.
//
//   1. docx single-file seconds — a synthetic single-document .docx scrubbed
//      end-to-end (scrubDocxBuffer over the full engine: rules + NER).
//   2. memory p95 MB — RSS sampled per run; under --expose-gc (the npm script
//      runs `node --expose-gc`) a full GC runs before each sample, so the p95
//      carries GC headroom rather than accumulated garbage.
//   3. per-1000-chars p95 ms — the engine end-to-end (ner-worker口径) on a
//      ~1030-character synthetic document, same shape as bench:ner.
//
// Wave-end gates (recorded honestly; the construction order keeps the double
// gates out of the development flow, the script still exits 1 when over):
//   docx >= 10 s | memory p95 >= 730 MB | 1000-chars p95 > 2000 ms.
// Run: npm run bench [output.json]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { createEngine, scrubDocxBuffer } from "../src/index.ts";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const outPath =
  process.argv[2] ?? join(here, "eval", "results", "perf.json");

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

// ── 1+2: docx single file + memory ───────────────────────────────────────────

const DOCX_WARMUP = 2;
const DOCX_RUNS = 5;

const fixture = await buildFixtureDocx();
const engineDocx = createEngine({ mode: "partial" });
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
    docxSpans = result.receipt.spans.length;
    docxChars = result.text.length;
  }
} finally {
  await engineDocx.dispose();
}

// ── 3: per-1000-chars p95 (engine end-to-end, ner-worker口径) ────────────────

const KILO_WARMUP = 3;
const KILO_RUNS = 12;
const engineKilo = createEngine({ mode: "partial" });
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

// ── gates + report ───────────────────────────────────────────────────────────

const docxSecondsP95 = percentile(docxSeconds, 95);
const rssP95Mb = percentile(rssSamples, 95);
const kiloP95Ms = percentile(kiloRuns, 95);
const gates = {
  docx: { valueSec: docxSecondsP95, max: 10, within: docxSecondsP95 < 10 },
  memory: { valueMb: rssP95Mb, max: 730, within: rssP95Mb < 730 },
  kiloChars: { valueMs: kiloP95Ms, max: 2000, within: kiloP95Ms <= 2000 },
};
const overGates = [
  !gates.docx.within && `docx ${docxSecondsP95}s >= 10s`,
  !gates.memory.within && `memory p95 ${rssP95Mb}MB >= 730MB`,
  !gates.kiloChars.within && `千字 p95 ${kiloP95Ms}ms > 2000ms`,
].filter(Boolean) as string[];

const report = {
  ticket: "7",
  date: new Date().toISOString().slice(0, 10),
  scope: "性能三数字实测留数（波末门把关；本脚本超门即 exit 1）",
  document: {
    docxChars: DOC_CHARS,
    kiloChars: KILO_DOC.length,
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
    percentile: "p95（ceil 口径）",
  },
  results: {
    docxSingleFileSeconds: { runsRaw: docxSeconds.map(round), p95: docxSecondsP95, spansPerRun: docxSpans, chars: docxChars },
    memoryRssMb: { samplesRaw: rssSamples.map(round), p95: rssP95Mb, gcBeforeSample: true },
    kiloCharsMs: { runsRaw: kiloRuns.map(round), p95: kiloP95Ms, spansPerCall: kiloSpans },
  },
  gates,
  overGates,
  withinAllGates: overGates.length === 0,
  notes: [
    "docx 单文件=合成单文档全链路（scrubDocxBuffer 含 zip 解析+原位回写+zip 重压缩）。",
    "内存 p95 口径：每轮采样前 --expose-gc 全量 GC（GC 余量），取 RSS p95；RSS 含已载入的 NER 模型与 onnxruntime arena（大头，不随 GC 归零），为全引擎交付路径的真实占用。",
    "千字 p95 口径：引擎端到端（ner-worker 往返含规则层与票7交付检查），与 bench:ner 验收口径一致。",
    "开发期数字只记录不卡流（施工单 §0 铁律 7）；本脚本超门即 exit 1，供波末验收调用。",
  ],
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(`perf.json written: ${outPath}`);
console.log(
  JSON.stringify(
    {
      docxSingleFileSeconds: report.results.docxSingleFileSeconds.p95,
      memoryP95Mb: report.results.memoryRssMb.p95,
      kiloCharsP95Ms: report.results.kiloCharsMs.p95,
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
