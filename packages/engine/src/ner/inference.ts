// ONNX Runtime inference for the ner-cn-v3 token-classification slot.
// Hash verification is fail-closed: any missing/mismatched file throws before
// a session is created, never degrading to a silent pass.
//
// Ticket 3 adds batch classification (batch 16, dynamic padding to the longest
// row in each batch) and offset-based span decoding.

import { availableParallelism } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { closeSync, openSync, readSync } from "node:fs";
import type * as OrtTypes from "onnxruntime-node";

// The native runtime is an optionalDependencies member (ticket 25): a plain
// install ships it, `--omit=optional` legitimately does not. The import is
// therefore lazy and single-flight — the module loads everywhere, and only
// the session/tensor construction sites touch the native binding. Absence is
// a named soft failure (release-face honest fallback: rules-only output with
// receipt reason `runtime_dependency_absent`), never a worker crash that
// masquerades as a backend outage.
export class RuntimeDependencyError extends Error {
  constructor(detail: string) {
    super(`runtime_dependency_absent: ${detail}`);
    this.name = "RuntimeDependencyError";
  }
}

let ortPromise: Promise<typeof OrtTypes> | null = null;
export function loadOrt(): Promise<typeof OrtTypes> {
  if (ortPromise === null) {
    ortPromise = import("onnxruntime-node").catch((error: unknown) => {
      ortPromise = null; // an install may complete later; allow a retry
      throw new RuntimeDependencyError(
        `onnxruntime-node failed to load: ${(error as Error)?.message ?? String(error)}`,
      );
    });
  }
  return ortPromise;
}

export interface ModelManifestFileSpec {
  sha256: string;
  bytes: number;
}

export interface NerManifest {
  modelReleaseTag?: string;
  files: Record<string, ModelManifestFileSpec>;
  labels: {
    id2label: Record<string, string>;
  };
}

export function verifyModelFiles(modelDir: string, manifest: NerManifest): void {
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  for (const [name, spec] of Object.entries(manifest.files)) {
    const fd = openSync(join(modelDir, name), "r"), hash = createHash("sha256");
    let bytes = 0;
    try {
      for (let read = readSync(fd, buffer, 0, buffer.length, null); read > 0; read = readSync(fd, buffer, 0, buffer.length, null)) { hash.update(buffer.subarray(0, read)); bytes += read; }
      const sha256 = hash.digest("hex");
      if (bytes !== spec.bytes || sha256 !== spec.sha256) throw new Error(`model integrity check failed for ${name}: expected ${spec.bytes}B/${spec.sha256}, got ${bytes}B/${sha256}`);
    } finally { closeSync(fd); }
  }
}

export async function createNerSession(modelDir: string, shareCpu = false): Promise<OrtTypes.InferenceSession> {
  const ort = await loadOrt();
  const cores = availableParallelism();
  return ort.InferenceSession.create(join(modelDir, "model_int8pc.onnx"), {
    executionProviders: ["cpu"],
    // Page recognition already overlaps other CPU work. Leave room for it
    // on dual-core PCs. Standalone text and Office reviews can use both.
    intraOpNumThreads: cores === 1 || (cores === 2 && shareCpu) ? 1 : 2,
    interOpNumThreads: 1,
    // Wave-1 memory remediation: the CPU arena accumulates shape-specific
    // allocations across pass-1 (short sentences) and pass-2 (512-token
    // windows) and never shrinks, driving worker RSS past the wave-end gate.
    // Disabling it does not change any inference result (same weights, same
    // graph, same outputs): bench re-run with identical span counts and
    // memory p95 836.2 -> 451.0 MB, docx/kilo times on par.
    enableCpuMemArena: false,
  });
}

export interface TokenClassification {
  logitsDims: number[];
  labelIds: number[];
  labels: string[];
}

export interface BatchInputs {
  inputIds: number[];
  attentionMask: number[];
  tokenTypeIds: number[];
}

export interface BatchClassification {
  logitsDims: number[];
  /** Argmax label id per row, sliced to the row's real (pre-padding) length. */
  labelIds: number[][];
  labels: string[][];
  /** Per-token top1-top2 margin p(1)-p(2) in [0,1]; entity-labeled tokens
   *  only (non-entity tokens carry NaN). Aligned with labelIds rows. */
  margins: number[][];
  /** Per-token normalized entropy (H / ln K) in [0,1]; entity-labeled tokens
   *  only (non-entity tokens carry NaN). Aligned with labelIds rows. */
  entropies: number[][];
  /** Wall-clock ms of the session.run call (padding/argmax excluded). */
  runMs: number;
}

const FEED_ALIASES: Record<string, "inputIds" | "attentionMask" | "tokenTypeIds"> = {
  input_ids: "inputIds",
  attention_mask: "attentionMask",
  token_type_ids: "tokenTypeIds",
  segment_ids: "tokenTypeIds",
};

// Batch inference with DYNAMIC padding: every batch is padded to the longest
// row it actually contains (never to the model maximum), the [PAD] rows carry
// attention_mask 0 so their logits are meaningless and are sliced away before
// decoding.
export async function classifyBatch(
  session: OrtTypes.InferenceSession,
  batch: BatchInputs[],
  padId: number,
  id2label: Record<string, string>,
): Promise<BatchClassification> {
  if (batch.length === 0) {
    return { logitsDims: [], labelIds: [], labels: [], margins: [], entropies: [], runMs: 0 };
  }
  const ort = await loadOrt();
  const seqLen = Math.max(...batch.map((row) => row.inputIds.length));
  const shape = [batch.length, seqLen];

  const source: Record<string, number[]> = {
    inputIds: [],
    attentionMask: [],
    tokenTypeIds: [],
  };
  for (const row of batch) {
    const pad = seqLen - row.inputIds.length;
    source.inputIds.push(...row.inputIds, ...Array<number>(pad).fill(padId));
    source.attentionMask.push(...row.attentionMask, ...Array<number>(pad).fill(0));
    source.tokenTypeIds.push(...row.tokenTypeIds, ...Array<number>(pad).fill(0));
  }

  const feeds: Record<string, OrtTypes.Tensor> = {};
  for (const name of session.inputNames) {
    const key = FEED_ALIASES[name];
    if (key === undefined) continue;
    const data = source[key];
    feeds[name] = new ort.Tensor("int64", BigInt64Array.from(data, (v) => BigInt(v)), shape);
  }
  const missing = session.inputNames.filter((n) => feeds[n] === undefined);
  if (missing.length > 0) {
    throw new Error(`model requires inputs we do not feed: ${missing.join(", ")}`);
  }

  const t0 = performance.now();
  const results = await session.run(feeds);
  const runMs = performance.now() - t0;
  const logits = results[session.outputNames[0]];
  const dims = logits.dims;
  const classCount = dims[dims.length - 1];
  const logitsData = logits.data as Float32Array;

  const labelIds: number[][] = [];
  const labels: string[][] = [];
  const margins: number[][] = [];
  const entropies: number[][] = [];
  for (let b = 0; b < batch.length; b += 1) {
    const realLen = batch[b]!.inputIds.length;
    const rowIds: number[] = [];
    const rowLabels: string[] = [];
    const rowMargins: number[] = [];
    const rowEntropies: number[] = [];
    for (let i = 0; i < realLen; i += 1) {
      let best = 0;
      let bestScore = -Infinity;
      for (let c = 0; c < classCount; c += 1) {
        const score = logitsData[(b * seqLen + i) * classCount + c];
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      rowIds.push(best);
      rowLabels.push(id2label[String(best)] ?? `id-${best}`);
      const label = rowLabels[i]!;
      if (label === "O" || label.startsWith("id-")) {
        // Scores only matter inside entity runs; NaN marks non-entity tokens.
        rowMargins.push(Number.NaN);
        rowEntropies.push(Number.NaN);
        continue;
      }
      // Softmax over the class axis for this token (shifted for stability).
      let max = -Infinity;
      for (let c = 0; c < classCount; c += 1) {
        const v = logitsData[(b * seqLen + i) * classCount + c]!;
        if (v > max) max = v;
      }
      let sum = 0;
      const probs = new Array<number>(classCount);
      for (let c = 0; c < classCount; c += 1) {
        const e = Math.exp(logitsData[(b * seqLen + i) * classCount + c]! - max);
        probs[c] = e;
        sum += e;
      }
      let top1 = 0;
      let top2 = 0;
      let entropy = 0;
      for (let c = 0; c < classCount; c += 1) {
        const p = probs[c]! / sum;
        if (p > top1) {
          top2 = top1;
          top1 = p;
        } else if (p > top2) {
          top2 = p;
        }
        entropy -= p > 0 ? p * Math.log(p) : 0;
      }
      rowMargins.push(top1 - top2);
      rowEntropies.push(classCount > 1 ? entropy / Math.log(classCount) : 0);
    }
    labelIds.push(rowIds);
    labels.push(rowLabels);
    margins.push(rowMargins);
    entropies.push(rowEntropies);
  }
  return { logitsDims: [...dims], labelIds, labels, margins, entropies, runMs };
}

// Single-row convenience kept for the ticket-0 smoke path; delegates to the
// dynamic-padding batch classifier with a one-row batch.
export async function classifyTokens(
  session: OrtTypes.InferenceSession,
  encoded: BatchInputs,
  id2label: Record<string, string>,
  padId = 0,
): Promise<TokenClassification> {
  const result = await classifyBatch(session, [encoded], padId, id2label);
  return {
    logitsDims: result.logitsDims,
    labelIds: result.labelIds[0] ?? [],
    labels: result.labels[0] ?? [],
  };
}

export interface LabelSpan {
  label: string;
  text: string;
}

// Contiguous B-/I- runs decoded back to token-surface spans (character level).
export function decodeSpans(tokens: string[], labels: string[]): LabelSpan[] {
  const spans: LabelSpan[] = [];
  let currentType: string | null = null;
  let currentChars: string[] = [];
  const flush = () => {
    if (currentType !== null && currentChars.length > 0) {
      spans.push({ label: currentType, text: currentChars.join("") });
    }
    currentType = null;
    currentChars = [];
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const label = labels[i];
    if (token === "[CLS]" || token === "[SEP]") continue;
    const isPiece = token.startsWith("##");
    const surface = isPiece ? token.slice(2) : token;
    if (label.startsWith("B-")) {
      flush();
      currentType = label.slice(2);
      currentChars = [surface];
    } else if (label.startsWith("I-") && currentType === label.slice(2)) {
      currentChars.push(surface);
    } else {
      flush();
    }
  }
  flush();
  return spans;
}

export interface OffsetSpan {
  label: string;
  /** [start, end) in the text the tokens were encoded from. */
  start: number;
  end: number;
  /** Worst-token margin (min) over the span's entity tokens; present when
   *  per-token scores were passed in. */
  score?: number;
  /** Worst-token normalized entropy (max) over the span's entity tokens. */
  entropy?: number;
  /** An orphan I-run is model evidence requiring human boundary review. */
  reviewRequired?: boolean;
}

// Offset decoding preserves orphan I-runs as mandatory-review candidates.
// The span range comes from the tokenizer's
// piece offsets (exact original-text positions). Pieces of a run share origins,
// so a span's range is first-piece.start -> last-piece.end. When per-token
// scores are passed, each span aggregates its worst-token margin (min) and
// normalized entropy (max).
export function decodeOffsetSpans(
  tokens: string[],
  labels: string[],
  pieceOffsets: ReadonlyArray<readonly [number, number]>,
  scores?: { margins?: readonly number[]; entropies?: readonly number[] },
): OffsetSpan[] {
  const spans: OffsetSpan[] = [];
  let currentType: string | null = null;
  let currentStart = -1;
  let currentEnd = -1;
  let currentScore = Number.POSITIVE_INFINITY;
  let currentEntropy = 0;
  let currentReviewRequired = false;
  const flush = () => {
    if (currentType !== null && currentStart >= 0 && currentEnd > currentStart) {
      const scored =
        Number.isFinite(currentScore) || currentEntropy > 0
          ? { score: currentScore, entropy: currentEntropy }
          : {};
      spans.push({ label: currentType, start: currentStart, end: currentEnd, ...scored, ...(currentReviewRequired ? { reviewRequired: true } : {}) });
    }
    currentType = null;
    currentStart = -1;
    currentEnd = -1;
    currentScore = Number.POSITIVE_INFINITY;
    currentEntropy = 0;
    currentReviewRequired = false;
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const label = labels[i];
    if (token === "[CLS]" || token === "[SEP]") continue;
    const margin = scores?.margins?.[i];
    const entropy = scores?.entropies?.[i];
    if (label.startsWith("B-")) {
      flush();
      currentType = label.slice(2);
      currentStart = pieceOffsets[i]![0];
      currentEnd = pieceOffsets[i]![1];
      if (margin !== undefined && Number.isFinite(margin)) currentScore = margin;
      if (entropy !== undefined && Number.isFinite(entropy)) currentEntropy = entropy;
    } else if (label.startsWith("I-") && currentType === label.slice(2)) {
      currentEnd = pieceOffsets[i]![1];
      if (margin !== undefined && Number.isFinite(margin) && margin < currentScore) {
        currentScore = margin;
      }
      if (entropy !== undefined && Number.isFinite(entropy) && entropy > currentEntropy) {
        currentEntropy = entropy;
      }
    } else if (label.startsWith("I-")) {
      flush();
      currentType = label.slice(2);
      currentStart = pieceOffsets[i]![0];
      currentEnd = pieceOffsets[i]![1];
      currentReviewRequired = true;
      if (margin !== undefined && Number.isFinite(margin)) currentScore = margin;
      if (entropy !== undefined && Number.isFinite(entropy)) currentEntropy = entropy;
    } else {
      flush();
    }
  }
  flush();
  return spans;
}
