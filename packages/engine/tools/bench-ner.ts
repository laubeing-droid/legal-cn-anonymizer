// Ticket-3 NER performance bench — development-time numbers only (the
// 千字 p95≤2s gate is enforced at wave-end acceptance, never during
// construction; this run records the measured numbers).
//
// Measures the full engine scrub (rules + NER via the ner-worker) on a
// synthetic ~1000-character legal-style document, plus the pipeline-only
// path for attribution. Synthetic material only — never real case data.
// Run: npm run bench:ner [output.json]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createEngine } from "../src/index.ts";
import { runNerPipeline } from "../src/ner/pipeline.ts";
import { resolveNerModelSource } from "../src/ner/model-source.ts";
import { createNerSession } from "../src/ner/inference.ts";
import { BertWordPieceTokenizer } from "../src/ner/tokenizer.ts";
import type { NerContext } from "../src/ner/pipeline.ts";

const here = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "ner");
const outPath =
  process.argv[2] ?? join(here, "..", "..", "eval", "ner-bench.json");

// ~1000-char synthetic document: names, orgs, an address, plus rule-layer
// noise (phone/id/case number) — the same shape the engine sees in practice.
const DOC = (
  "本院经审理查明，原告张三与被告李四于二〇二四年签订房屋租赁合同，约定月租金四千五百元。" +
  "被告委托诉讼代理人为北京宏图科技有限公司职员林晓梅，到庭参加诉讼。" +
  "涉案房屋位于江州市临江区幸福路八十八号三栋二单元，建筑面积九十六平方米。" +
  "经查，甲公司与乙公司均确认合同编号HT-2024-0317项下欠款已部分清偿。" +
  "联系电话13812345678，证件号110105199003074210，案号（2026）海民初1024号。"
).repeat(5);

const WARMUP = 3;
const RUNS = 12;

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[index]! * 1000) / 1000;
}

const round = (x: number): number => Math.round(x * 1000) / 1000;

const source = await resolveNerModelSource();
const manifest = JSON.parse(
  (await import("node:fs")).readFileSync(join(source.dir, "manifest.json"), "utf8"),
) as { labels: { id2label: Record<string, string> } };
const tokenizer = new BertWordPieceTokenizer(join(source.dir, "vocab.txt"), {
  doLowerCase: true,
  tokenizeChineseChars: true,
});
const session = await createNerSession(source.dir);
const ctx: NerContext = {
  session,
  tokenizer,
  id2label: manifest.labels.id2label,
  modelSource: source.origin,
  modelReleaseTag: source.modelReleaseTag,
};

// Pipeline-only attribution (main thread, no worker hop).
const pipelineRuns: number[] = [];
let pipelineSpans = 0;
for (let i = 0; i < WARMUP + RUNS; i += 1) {
  const t0 = performance.now();
  const result = await runNerPipeline(DOC, ctx);
  const ms = performance.now() - t0;
  if (i >= WARMUP) pipelineRuns.push(ms);
  pipelineSpans = result.spans.length;
}

// Engine end-to-end (rules + ner-worker): the shape the acceptance gate sees.
const engine = createEngine({ mode: "alias" });
const engineRuns: number[] = [];
let engineSpanCount = 0;
let nerAvailable = false;
let modelSource: string | null = null;
try {
  for (let i = 0; i < WARMUP + RUNS; i += 1) {
    const t0 = performance.now();
    const result = await engine.scrubText(DOC);
    const ms = performance.now() - t0;
    if (i >= WARMUP) engineRuns.push(ms);
    engineSpanCount = result.receipt.spans.length;
    nerAvailable = result.receipt.ner.available;
    if (result.receipt.ner.available) {
      modelSource = result.receipt.ner.modelSource;
    }
  }
} finally {
  await engine.dispose();
}

const report = {
  ticket: "3",
  date: new Date().toISOString().slice(0, 10),
  scope:
    "千字 p95 实测留数（性能门在波末验收把关，开发期只记录）：规则+NER 全链路（ner-worker）与管线归因两层口径",
  document: {
    chars: DOC.length,
    synthetic: true,
    shape: "判决书式合成段落×2（人名/机构/地址/电话/证件/案号）",
  },
  environment: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    modelSource: source.origin,
    modelReleaseTag: source.modelReleaseTag,
  },
  config: { warmup: WARMUP, runs: RUNS, secondPass: true, batch: 16 },
  pipelineOnly: {
    spansPerCall: pipelineSpans,
    p50Ms: percentile(pipelineRuns, 50),
    p95Ms: percentile(pipelineRuns, 95),
    meanMs: round(pipelineRuns.reduce((a, b) => a + b, 0) / pipelineRuns.length),
    maxMs: Math.round(Math.max(...pipelineRuns) * 1000) / 1000,
    runsMsRaw: pipelineRuns.map(round),
  },
  engineEndToEnd: {
    nerAvailable,
    modelSource,
    spansPerCall: engineSpanCount,
    p50Ms: percentile(engineRuns, 50),
    p95Ms: percentile(engineRuns, 95),
    meanMs: round(engineRuns.reduce((a, b) => a + b, 0) / engineRuns.length),
    maxMs: Math.round(Math.max(...engineRuns) * 1000) / 1000,
    runsMsRaw: engineRuns.map(round),
  },
  gate: {
    definition: "千字 p95 ≤ 2s（波末验收把关）",
    gateMeasure: "engineEndToEnd.p95Ms",
    charsPerCall: DOC.length,
    withinGate: percentile(engineRuns, 95) <= 2000,
  },
  notes: [
    "数字只记录不判绿：双门只在波末验收把关（施工单 §0 铁律 7）。",
    "engineEndToEnd 含 ner-worker 线程往返与规则层，是验收口径；pipelineOnly 用于归因。",
  ],
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(`ner-bench written: ${outPath}`);
console.log(JSON.stringify({ pipelineOnly: report.pipelineOnly, engineEndToEnd: report.engineEndToEnd, gate: report.gate }, null, 2));
