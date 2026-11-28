// Ticket-0b worker: one ner-worker-style thread that creates its own
// onnxruntime-node session with the execution provider given in workerData,
// runs a fixed synthetic workload, and reports timings plus argmax label ids
// so the main thread can cross-check outputs across threads.

import { parentPort, workerData } from "node:worker_threads";
import * as ort from "onnxruntime-node";

export interface EpBenchWorkerData {
  modelPath: string;
  ep: "cpu" | "dml";
  warmup: number;
  runs: number;
  inputs: { inputIds: number[]; attentionMask: number[]; tokenTypeIds: number[] };
}

export interface EpBenchWorkerResult {
  ok: true;
  ep: string;
  loadMs: number;
  warmup: number;
  runs: number;
  runMs: number[];
  labelIds: number[];
}

const data = workerData as EpBenchWorkerData;

const t0 = performance.now();
const session = await ort.InferenceSession.create(data.modelPath, {
  executionProviders: [data.ep],
});
const loadMs = Math.round(performance.now() - t0);

const source: Record<string, number[]> = data.inputs;
const feeds: Record<string, ort.Tensor> = {};
for (const name of session.inputNames) {
  const alias =
    name === "input_ids"
      ? "inputIds"
      : name === "attention_mask"
        ? "attentionMask"
        : name === "token_type_ids" || name === "segment_ids"
          ? "tokenTypeIds"
          : undefined;
  if (alias === undefined) continue;
  const values = source[alias];
  feeds[name] = new ort.Tensor("int64", BigInt64Array.from(values, (v) => BigInt(v)), [
    1,
    values.length,
  ]);
}
const missing = session.inputNames.filter((n) => feeds[n] === undefined);
if (missing.length > 0) {
  throw new Error(`model requires inputs we do not feed: ${missing.join(", ")}`);
}

for (let i = 0; i < data.warmup; i += 1) await session.run(feeds);

const runMs: number[] = [];
let logits: ort.Tensor | undefined;
for (let i = 0; i < data.runs; i += 1) {
  const t = performance.now();
  const out = await session.run(feeds);
  runMs.push(Math.round((performance.now() - t) * 100) / 100);
  logits = out[session.outputNames[0]];
}

const dims = logits!.dims as number[];
const seqLen = dims[dims.length - 2];
const classCount = dims[dims.length - 1];
const stride = dims.length === 3 ? dims[2] : classCount;
const logitsData = logits!.data as Float32Array;
const labelIds: number[] = [];
for (let i = 0; i < seqLen; i += 1) {
  let best = 0;
  let bestScore = -Infinity;
  for (let c = 0; c < classCount; c += 1) {
    if (logitsData[i * stride + c] > bestScore) {
      bestScore = logitsData[i * stride + c];
      best = c;
    }
  }
  labelIds.push(best);
}

session.release();

const result: EpBenchWorkerResult = {
  ok: true,
  ep: data.ep,
  loadMs,
  warmup: data.warmup,
  runs: data.runs,
  runMs,
  labelIds,
};
parentPort!.postMessage(result);
