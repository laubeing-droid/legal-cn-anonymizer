// Development-time numbers only — the performance double gates are enforced
// at wave-end acceptance, never during construction. Runs the skeleton scrub
// on a synthetic paragraph and reports per-call latency percentiles.

import { performance } from "node:perf_hooks";
import { createEngine, type Mode } from "../src/index.ts";
import { MODES } from "../src/modes.ts";

// Synthetic paragraph (~1000 chars), invented values only.
const SENTENCE =
  "原告张三与被告李四签订房屋租赁合同，联系电话13812345678，" +
  "证件号110105199003074216，案号（2026）海民初1024号，双方约定租金按月支付。";
const TEXT = SENTENCE.repeat(8);
const WARMUP = 20;
const RUNS = 200;

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index] < 0 ? 0 : sorted[Math.max(0, index)]!;
}

const report: Record<string, unknown> = {
  charsPerCall: TEXT.length,
  warmup: WARMUP,
  runs: RUNS,
  modes: {} as Record<Mode, unknown>,
};

for (const mode of MODES) {
  const engine = createEngine({ mode, ner: false });
  const latencies: number[] = [];
  let spanCount = 0;
  for (let i = 0; i < WARMUP + RUNS; i += 1) {
    const t0 = performance.now();
    const result = await engine.scrubText(TEXT);
    const ms = performance.now() - t0;
    if (i >= WARMUP) latencies.push(ms);
    spanCount = result.receipt.spans.length;
  }
  (report.modes as Record<string, unknown>)[mode] = {
    spansPerCall: spanCount,
    p50Ms: Math.round(percentile(latencies, 50) * 1000) / 1000,
    p95Ms: Math.round(percentile(latencies, 95) * 1000) / 1000,
    maxMs: Math.round(Math.max(...latencies) * 1000) / 1000,
    callsPerSecond:
      Math.round((RUNS / (latencies.reduce((a, b) => a + b, 0) / 1000)) * 10) / 10,
  };
}

console.log(JSON.stringify(report, null, 2));
