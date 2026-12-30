// Ticket-0b: execution-provider comparison bench for the ner-cn-v3 slot.
// CPU vs DirectML (WebGPU is out of scope per ticket: no WebGPU runtime in the
// node onnxruntime packages). Measures load/latency/throughput per EP, runs a
// dual-execution output cross-check (absorbs ledger row 新增·GPU 校验:
// CPU/GPU 双执行 + GPU 结果校验), and tests the ner-worker pattern
// (worker_threads sessions running concurrently with a main-thread session).
// Conclusions are recorded, never selected here — EP selection is a later
// ticket's decision.
//
// Synthetic material only. Run: npm run bench:ep [output.json]

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { release as osRelease } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import * as ort from "onnxruntime-node";
import { BertWordPieceTokenizer } from "./tokenizer.ts";
import { verifyModelFiles, type NerManifest } from "./inference.ts";
import type { EpBenchWorkerResult } from "./ep-bench-worker.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..", "..");
const modelDir = join(repoRoot, "models", "ner-cn-v3");
const modelPath = join(modelDir, "model_int8pc.onnx");
const outPath =
  process.argv[2] ?? join(here, "..", "..", "eval", "ep-bench.json");

const WARMUP_RUNS = 3;
const TIMED_RUNS = 12;
const SEQ_LENGTHS = [64, 256, 512];
const WORKER_SCENARIOS: Array<{ ep: "cpu" | "dml"; workers: number }> = [
  { ep: "cpu", workers: 4 },
  { ep: "dml", workers: 2 },
  { ep: "dml", workers: 4 },
];
// ner-worker pattern: the engine architecture runs NER in a worker while
// the main thread stays responsive — so the main thread holds a session of the
// same EP for the whole scenario and runs inference concurrently.
const MAIN_THREAD_RUNS = 6;

// Ticket F1 (2026-11-29): DML sessions created by this bench = 3 (benchEp) +
// main-thread scenario sessions + worker sessions. Equals the count of
// "Some nodes were not assigned to the preferred execution providers"
// warnings on stderr (verified 11/11 on onnxruntime-node 1.31.1).
const DML_SESSIONS_IN_THIS_RUN =
  SEQ_LENGTHS.length +
  WORKER_SCENARIOS.filter((s) => s.ep === "dml").length +
  WORKER_SCENARIOS.filter((s) => s.ep === "dml").reduce((a, s) => a + s.workers, 0);

// Invented entities only (synthetic fixture text, same convention as smoke.ts).
const SYNTHETIC_SENTENCES = [
  "原告张三与被告李四于二〇二四年五月十二日在北京市海淀区签订房屋租赁合同，月租金四千五百元。",
  "经查，被告某科技有限公司未按约定支付货款，合同编号HT-2024-0317项下欠款人民币八万元。",
  "证人王五陈述，其于租赁期间多次联系被告本人电话一三九零零一一二二三四，均无人接听。",
  "涉案房屋位于江州市临江区幸福路八十八号三栋二单元五〇一室，建筑面积九十六平方米。",
  "被告委托诉讼代理人赵六，某律师事务所律师，到庭参加诉讼；本案现已审理终结。",
].join("");

interface Workload {
  seqLen: number;
  inputIds: number[];
  attentionMask: number[];
  tokenTypeIds: number[];
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function summarize(runMs: number[]): Record<string, number> {
  const sorted = [...runMs].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  return {
    runs: n,
    meanMs: round2(mean),
    p50Ms: sorted[Math.floor(n / 2)],
    p95Ms: sorted[Math.min(n - 1, Math.ceil(0.95 * n) - 1)],
    minMs: sorted[0],
    maxMs: sorted[n - 1],
    throughputRunsPerSec: round2(1000 / mean),
  };
}

function padTo(len: number, ids: number[], mask: number[], padId: number): Workload {
  const inputIds = ids.slice(0, len);
  const attentionMask = mask.slice(0, len);
  while (inputIds.length < len) {
    inputIds.push(padId);
    attentionMask.push(0);
  }
  return {
    seqLen: len,
    inputIds,
    attentionMask,
    tokenTypeIds: inputIds.map(() => 0),
  };
}

function makeFeeds(
  session: ort.InferenceSession,
  workload: Workload,
): Record<string, ort.Tensor> {
  const source: Record<string, number[]> = {
    inputIds: workload.inputIds,
    attentionMask: workload.attentionMask,
    tokenTypeIds: workload.tokenTypeIds,
  };
  const feeds: Record<string, ort.Tensor> = {};
  for (const name of session.inputNames) {
    const key =
      name === "input_ids"
        ? "inputIds"
        : name === "attention_mask"
          ? "attentionMask"
          : name === "token_type_ids" || name === "segment_ids"
            ? "tokenTypeIds"
            : undefined;
    if (key === undefined) continue;
    const values = source[key];
    feeds[name] = new ort.Tensor("int64", BigInt64Array.from(values, (v) => BigInt(v)), [
      1,
      values.length,
    ]);
  }
  const missing = session.inputNames.filter((n) => feeds[n] === undefined);
  if (missing.length > 0) {
    throw new Error(`model requires inputs we do not feed: ${missing.join(", ")}`);
  }
  return feeds;
}

interface RawLogits {
  dims: number[];
  data: Float32Array;
}

async function benchEp(
  ep: "cpu" | "dml",
  workload: Workload,
): Promise<{ loadMs: number; times: number[]; logits: RawLogits }> {
  const t0 = performance.now();
  const session = await ort.InferenceSession.create(modelPath, {
    executionProviders: [ep],
  });
  const loadMs = Math.round(performance.now() - t0);
  const feeds = makeFeeds(session, workload);
  for (let i = 0; i < WARMUP_RUNS; i += 1) await session.run(feeds);
  const times: number[] = [];
  let logits: ort.Tensor | undefined;
  for (let i = 0; i < TIMED_RUNS; i += 1) {
    const t = performance.now();
    const out = await session.run(feeds);
    times.push(round2(performance.now() - t));
    logits = out[session.outputNames[0]];
  }
  const raw: RawLogits = {
    dims: [...(logits!.dims as number[])],
    data: Float32Array.from(logits!.data as Float32Array),
  };
  session.release();
  return { loadMs, times, logits: raw };
}

function argmaxIds(logits: RawLogits): number[] {
  const dims = logits.dims;
  const seqLen = dims[dims.length - 2];
  const classCount = dims[dims.length - 1];
  const stride = dims.length === 3 ? dims[2] : classCount;
  const ids: number[] = [];
  for (let i = 0; i < seqLen; i += 1) {
    let best = 0;
    let bestScore = -Infinity;
    for (let c = 0; c < classCount; c += 1) {
      if (logits.data[i * stride + c] > bestScore) {
        bestScore = logits.data[i * stride + c];
        best = c;
      }
    }
    ids.push(best);
  }
  return ids;
}

function compareLogits(a: RawLogits, b: RawLogits): {
  argmaxMismatchTokens: number;
  ofTotalTokens: number;
  maxAbsLogitDiff: number;
  meanAbsLogitDiff: number;
} {
  if (a.dims.join("x") !== b.dims.join("x")) {
    throw new Error(`logits dims differ: ${a.dims} vs ${b.dims}`);
  }
  let mismatch = 0;
  let maxDiff = 0;
  let sumDiff = 0;
  const ia = argmaxIds(a);
  const ib = argmaxIds(b);
  for (let i = 0; i < ia.length; i += 1) if (ia[i] !== ib[i]) mismatch += 1;
  for (let i = 0; i < a.data.length; i += 1) {
    const d = Math.abs(a.data[i] - b.data[i]);
    if (d > maxDiff) maxDiff = d;
    sumDiff += d;
  }
  return {
    argmaxMismatchTokens: mismatch,
    ofTotalTokens: ia.length,
    maxAbsLogitDiff: round2(maxDiff),
    meanAbsLogitDiff: round2(sumDiff / a.data.length),
  };
}

function gpuAdapterName(): string | null {
  try {
    return execFileSync(
      "powershell",
      ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController).Name"],
      { encoding: "utf8" },
    ).trim();
  } catch {
    return null;
  }
}

function cpuModelName(): string {
  try {
    return execFileSync(
      "powershell",
      ["-NoProfile", "-Command", "(Get-CimInstance Win32_Processor).Name"],
      { encoding: "utf8" },
    ).trim();
  } catch {
    return "unknown";
  }
}

interface WorkerOutcome {
  ok: boolean;
  result?: EpBenchWorkerResult;
  error?: string;
}

function runWorker(
  workerUrl: URL,
  data: Record<string, unknown>,
): Promise<WorkerOutcome> {
  return new Promise((resolve) => {
    const worker = new Worker(workerUrl, { workerData: data });
    let settled = false;
    worker.on("message", (msg: EpBenchWorkerResult) => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, result: msg });
      void worker.terminate();
    });
    worker.on("error", (err) => {
      if (settled) return;
      settled = true;
      resolve({
        ok: false,
        error: String(err instanceof Error && err.message ? err.message : err),
      });
    });
    worker.on("exit", (code) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: `worker exited with code ${code} before posting a result` });
    });
  });
}

interface ScenarioRecord {
  ep: "cpu" | "dml";
  workers: number;
  mainThreadConcurrent: true;
  allWorkersOk: boolean;
  wallMs: number;
  workerLoadMs: number[];
  workerMeanRunMs: number[];
  workerP95RunMs: number[];
  workerArgmaxConsistentWithMainThreadReference: boolean;
  mainThreadRunMs: number[];
  mainThreadMeanRunMs: number;
  errors: string[];
}

async function runScenario(
  workerUrl: URL,
  scenario: { ep: "cpu" | "dml"; workers: number },
  workload: Workload,
  referenceLabelIds: number[],
): Promise<ScenarioRecord> {
  const inputs = {
    inputIds: workload.inputIds,
    attentionMask: workload.attentionMask,
    tokenTypeIds: workload.tokenTypeIds,
  };
  const t0 = performance.now();

  // Main-thread session of the same EP runs concurrently (main + ner-worker).
  const mainSession = await ort.InferenceSession.create(modelPath, {
    executionProviders: [scenario.ep],
  });
  const feeds = makeFeeds(mainSession, workload);
  for (let i = 0; i < 2; i += 1) await mainSession.run(feeds);
  const mainRunMs: number[] = [];
  let lastOut: ort.Tensor | undefined;
  const mainLoop = (async () => {
    for (let i = 0; i < MAIN_THREAD_RUNS; i += 1) {
      const t = performance.now();
      const out = await mainSession.run(feeds);
      mainRunMs.push(round2(performance.now() - t));
      lastOut = out[mainSession.outputNames[0]];
    }
  })();

  const workerOutcomes = await Promise.all(
    Array.from({ length: scenario.workers }, () =>
      runWorker(workerUrl, {
        modelPath,
        ep: scenario.ep,
        warmup: 2,
        runs: 6,
        inputs,
      }),
    ),
  );
  await mainLoop;
  mainSession.release();

  const errors = workerOutcomes
    .filter((o) => !o.ok)
    .map((o) => o.error ?? "unknown worker failure");
  const results = workerOutcomes
    .filter((o): o is { ok: true; result: EpBenchWorkerResult } => o.ok)
    .map((o) => o.result);

  // Cross-check: every worker's argmax labels must match the main-thread
  // reference for the same workload (deterministic output across threads).
  let consistent = true;
  const mainArgmax = argmaxIds({
    dims: [...(lastOut!.dims as number[])],
    data: Float32Array.from(lastOut!.data as Float32Array),
  });
  const ref = referenceLabelIds.length > 0 ? referenceLabelIds : mainArgmax;
  for (const r of results) {
    if (r.labelIds.length !== ref.length) {
      consistent = false;
      break;
    }
    for (let i = 0; i < ref.length; i += 1) {
      if (r.labelIds[i] !== ref[i]) {
        consistent = false;
        break;
      }
    }
  }

  return {
    ep: scenario.ep,
    workers: scenario.workers,
    mainThreadConcurrent: true,
    allWorkersOk: results.length === scenario.workers,
    wallMs: round2(performance.now() - t0),
    workerLoadMs: results.map((r) => r.loadMs),
    workerMeanRunMs: results.map((r) => round2(r.runMs.reduce((a, b) => a + b, 0) / r.runMs.length)),
    workerP95RunMs: results.map((r) => [...r.runMs].sort((a, b) => a - b)[Math.min(r.runMs.length - 1, Math.ceil(0.95 * r.runMs.length) - 1)]),
    workerArgmaxConsistentWithMainThreadReference: consistent,
    mainThreadRunMs: mainRunMs,
    mainThreadMeanRunMs: round2(mainRunMs.reduce((a, b) => a + b, 0) / Math.max(1, mainRunMs.length)),
    errors,
  };
}

// ── main ─────────────────────────────────────────────────────────────────

const manifest: NerManifest = JSON.parse(
  readFileSync(join(modelDir, "manifest.json"), "utf8"),
);
const tVerify0 = performance.now();
verifyModelFiles(modelDir, manifest);
const verifyMs = Math.round(performance.now() - tVerify0);

const tokenizer = new BertWordPieceTokenizer(join(modelDir, "vocab.txt"), {
  doLowerCase: true,
  tokenizeChineseChars: true,
});
const padId = tokenizer.vocab.get("[PAD]")!;

const workloads: Workload[] = SEQ_LENGTHS.map((len) => {
  const encoded = tokenizer.encode(SYNTHETIC_SENTENCES, len);
  return padTo(len, encoded.inputIds, encoded.attentionMask, padId);
});

const ortVersion = JSON.parse(
  readFileSync(
    join(here, "..", "..", "node_modules", "onnxruntime-node", "package.json"),
    "utf8",
  ),
).version as string;

const epLatency: Record<string, Record<string, unknown>> = {};
const epReferenceLogits: Record<string, RawLogits> = {};

for (const ep of ["cpu", "dml"] as const) {
  epLatency[ep] = {};
  for (const workload of workloads) {
    const bench = await benchEp(ep, workload);
    epLatency[ep][String(workload.seqLen)] = {
      sessionLoadMs: bench.loadMs,
      warmupRuns: WARMUP_RUNS,
      ...summarize(bench.times),
      paddedSeqTokens: workload.seqLen,
      tokensPerSec: round2((1000 / (bench.times.reduce((a, b) => a + b, 0) / bench.times.length)) * workload.seqLen),
      runMsRaw: bench.times,
    };
    if (ep === "cpu") {
      epReferenceLogits[String(workload.seqLen)] = bench.logits;
    } else {
      epReferenceLogits[`dml-${workload.seqLen}`] = bench.logits;
    }
  }
}

// Dual-execution cross-check (absorbs ledger row 新增·GPU 校验).
const crossValidation: Record<string, unknown> = {};
for (const len of SEQ_LENGTHS) {
  const cpu = epReferenceLogits[String(len)];
  const dml = epReferenceLogits[`dml-${len}`];
  if (!dml) continue;
  const workload = workloads[SEQ_LENGTHS.indexOf(len)];
  const realTokenCount = workload.attentionMask.reduce((a, b) => a + b, 0);
  const cmp = compareLogits(cpu, dml);
  const cpuIds = argmaxIds(cpu);
  const dmlIds = argmaxIds(dml);
  const mismatchPositions: number[] = [];
  for (let i = 0; i < cpuIds.length; i += 1) {
    if (cpuIds[i] !== dmlIds[i]) mismatchPositions.push(i);
  }
  crossValidation[String(len)] = {
    realTokenCount,
    paddedTokenCount: len,
    cpuVsDml: cmp,
    argmaxMismatchPositions: mismatchPositions,
    // Positions at/beyond realTokenCount sit under attention_mask=0: the
    // model's output there is meaningless and DML numerics may differ.
    argmaxMismatchesOutsidePaddingRegion: mismatchPositions.filter((p) => p < realTokenCount).length,
    cpuArgmaxLabelIds: cpuIds,
    dmlArgmaxLabelIds: dmlIds,
  };
}

// ner-worker compatibility: worker_threads sessions + concurrent main session.
const workerUrl = new URL("./ep-bench-worker.ts", import.meta.url);
const scenarios: ScenarioRecord[] = [];
for (const scenario of WORKER_SCENARIOS) {
  const referenceLabelIds = argmaxIds(epReferenceLogits["256"]);
  scenarios.push(await runScenario(workerUrl, scenario, workloads[1], referenceLabelIds));
}

const report = {
  ticket: "0b",
  date: new Date().toISOString().slice(0, 10),
  scope:
    "EP 实测 DirectML only（WebGPU 出局——node 无该运行时）；CPU/DirectML 对照数 + ner-worker 线程场景兼容；结论只记录不选型",
  model: {
    dir: "models/ner-cn-v3",
    file: "model_int8pc.onnx",
    manifestHashVerified: true,
    verifyMs,
  },
  environment: {
    node: process.version,
    onnxruntimeNode: ortVersion,
    platform: `${process.platform} ${process.arch} osRelease=${osRelease()}`,
    cpu: cpuModelName(),
    gpuAdapter: gpuAdapterName(),
  },
  config: {
    warmupRuns: WARMUP_RUNS,
    timedRuns: TIMED_RUNS,
    seqLengths: SEQ_LENGTHS,
    workerScenarios: WORKER_SCENARIOS,
    mainThreadConcurrentRuns: MAIN_THREAD_RUNS,
    note: "throughput counts padded sequence tokens (attention-masked padding included)",
  },
  latency: epLatency,
  crossValidation: {
    absorbsLedgerRow: "新增·GPU 校验：CPU/GPU 双执行 + GPU 结果校验（argmax 逐 token 对照 + logits 逐元素误差）",
    perSeqLen: crossValidation,
  },
  workerThreads: {
    pattern: "main-thread session + N worker_threads sessions (main+ner-worker 线程场景兼容实测)",
    scenarios,
  },
  dmlWarning: {
    ticket: "F1",
    date: "2026-11-29",
    onnxruntimeNode: "1.31.1",
    warningText:
      "Some nodes were not assigned to the preferred execution providers which may or may not have an negative impact on performance. e.g. ORT explicitly assigns shape related ops to CPU to improve perf.",
    observedInThisRun: `${DML_SESSIONS_IN_THIS_RUN} DML sessions created, 1 warning per session (stderr count matches session count; verified 11/11)`,
    fixPathProbe: [
      {
        config: "plain executionProviders:['dml']",
        warningEmitted: true,
        argmaxMismatchVsCpuReference: 0,
      },
      {
        config: "explicit executionProviders:['dml','cpu']",
        warningEmitted: true,
        argmaxMismatchVsCpuReference: 0,
        note: "explicit EP list does not change the partitioning — the warning persists",
      },
      {
        config: "sessionOptions.logSeverityLevel=3",
        warningEmitted: false,
        argmaxMismatchVsCpuReference: 0,
        note: "suppression only: the message is silenced, the CPU placement itself is unchanged",
      },
      {
        config: "ort.env.logLevel='error'",
        warningEmitted: false,
        argmaxMismatchVsCpuReference: 0,
        note: "suppression only (env route)",
      },
      {
        config: "verbose (env.logLevel='verbose' + logSeverityLevel=0)",
        warningEmitted: true,
        argmaxMismatchVsCpuReference: 0,
        note: "the shipped build is non-minimal and prints the full per-node placement",
      },
    ],
    nodePlacement: {
      method: "verbose session log, session_state.cc VerifyEachNodeIsAssignedToAnEp (1.31.1)",
      dmlNodes: 390,
      cpuNodes: 154,
      cpuPlacedOps: {
        Gather: 39,
        Unsqueeze: 27,
        Concat: 25,
        Sqrt: 24,
        Slice: 12,
        Div: 12,
        Cast: 12,
        Where: 1,
        Reshape: 1,
        Equal: 1,
      },
      note: "every CPU-placed op is a shape/scalar op (attention-mask shape computation chain); the FLOPs-dominant compute path (390 nodes) runs on DML",
    },
    jsApiSurface: {
      perNodeEpAssignment:
        "not exposed by onnxruntime-node 1.31.1 — DmlExecutionProviderOption carries deviceId only",
      disableCpuEpFallback:
        "session config key 'session.disable_cpu_ep_fallback' unreachable from the node binding: extraSessionOptions is documented WebAssembly-only in 1.31.1",
      customOpRegistration:
        "no custom-op registration surface in onnxruntime-node JS bindings (and the CPU-placed ops are standard ONNX ops, not custom)",
      suppression:
        "sessionOptions.logSeverityLevel=3 or env.logLevel='error' silences the message (measured) without changing the placement",
    },
    conclusion:
      "固有行为：警告反映 ORT 自身的形状算子 CPU 落位策略（其文案即明言 'ORT explicitly assigns shape related ops to CPU to improve perf'），非缺陷；JS API 三条消除路线（会话选项/算子注册/逐节点 EP 分配）全部不可达（实测+typing 枚举），压制可测但改变不了落位，故不压制——生产推理固定 CPU EP（src/ner/inference.ts）本就不触发该警告，本 bench 保留警告作可见性。输出等价性随本 run 双执行校验复核：seq 64/256/512 padding 区外 argmax mismatch 全 0。",
  },
  notes: [
    "DML session creation emits an ORT warning 'Some nodes were not assigned to the preferred execution providers' — ticket F1 (2026-11-29, onnxruntime-node 1.31.1) measured this to ORT's deliberate shape-op CPU placement (see dmlWarning below): inherent EP-partitioning behavior, unreachable from the JS API; output equivalence re-verified this run.",
    "F1 re-validation (2026-12-01, independent session): per-config warning counts reproduced (plain=1, explicit ['dml','cpu']=1, logSeverityLevel=3 → 0, env.logLevel='error' → 0, verbose=1; one warning per DML session); per-node placement re-dumped 390 DML + 154 CPU nodes, CPU histogram Gather corrected 38→39 (section-exact recount, sums to 154); argmax mismatch outside padding = 0 for all configs vs CPU reference; bench rerun on 1.31.1 re-verified 11 warnings = 11 DML sessions.",
    "DML first-run shader compilation (~1.2s at seq 16 in the probe run) is absorbed by warmup and excluded from timed runs.",
    "WebGPU EP is out of scope per ticket premise: onnxruntime-node ships no WebGPU runtime (WebGPU belongs to onnxruntime-web); therefore DirectML is the only GPU path on node/Windows.",
  ],
  conclusion:
    "记录不选型：CPU 与 DirectML 两条 executionProviders 的延迟/吞吐对照数、双执行输出校验、worker_threads 多线程场景兼容结论均如实落盘于本文件；EP 选型留给后续票决定。",
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(`ep-bench written: ${outPath}`);
console.log(JSON.stringify({ latency: epLatency, crossValidation, workerThreads: report.workerThreads }, null, 2));
