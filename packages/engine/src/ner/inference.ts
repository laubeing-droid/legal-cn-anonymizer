// ONNX Runtime inference for the ner-cn-v3 token-classification slot.
// Hash verification is fail-closed: any missing/mismatched file throws before
// a session is created, never degrading to a silent pass.
//
// Ticket 3 adds batch classification (batch 16, dynamic padding to the longest
// row in each batch) and offset-based span decoding.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import * as ort from "onnxruntime-node";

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
  for (const [name, spec] of Object.entries(manifest.files)) {
    const buf = readFileSync(join(modelDir, name));
    const sha256 = createHash("sha256").update(buf).digest("hex");
    if (buf.length !== spec.bytes || sha256 !== spec.sha256) {
      throw new Error(
        `model integrity check failed for ${name}: expected ${spec.bytes}B/${spec.sha256}, got ${buf.length}B/${sha256}`,
      );
    }
  }
}

export async function createNerSession(modelDir: string): Promise<ort.InferenceSession> {
  return ort.InferenceSession.create(join(modelDir, "model_int8pc.onnx"), {
    executionProviders: ["cpu"],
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
  session: ort.InferenceSession,
  batch: BatchInputs[],
  padId: number,
  id2label: Record<string, string>,
): Promise<BatchClassification> {
  if (batch.length === 0) {
    return { logitsDims: [], labelIds: [], labels: [], runMs: 0 };
  }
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

  const feeds: Record<string, ort.Tensor> = {};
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
  for (let b = 0; b < batch.length; b += 1) {
    const realLen = batch[b]!.inputIds.length;
    const rowIds: number[] = [];
    const rowLabels: string[] = [];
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
    }
    labelIds.push(rowIds);
    labels.push(rowLabels);
  }
  return { logitsDims: [...dims], labelIds, labels, runMs };
}

// Single-row convenience kept for the ticket-0 smoke path; delegates to the
// dynamic-padding batch classifier with a one-row batch.
export async function classifyTokens(
  session: ort.InferenceSession,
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
}

// Same contiguous B-/I- decoding, but the span range comes from the tokenizer's
// piece offsets (exact original-text positions). Pieces of a run share origins,
// so a span's range is first-piece.start -> last-piece.end.
export function decodeOffsetSpans(
  tokens: string[],
  labels: string[],
  pieceOffsets: ReadonlyArray<readonly [number, number]>,
): OffsetSpan[] {
  const spans: OffsetSpan[] = [];
  let currentType: string | null = null;
  let currentStart = -1;
  let currentEnd = -1;
  const flush = () => {
    if (currentType !== null && currentStart >= 0 && currentEnd > currentStart) {
      spans.push({ label: currentType, start: currentStart, end: currentEnd });
    }
    currentType = null;
    currentStart = -1;
    currentEnd = -1;
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const label = labels[i];
    if (token === "[CLS]" || token === "[SEP]") continue;
    if (label.startsWith("B-")) {
      flush();
      currentType = label.slice(2);
      currentStart = pieceOffsets[i]![0];
      currentEnd = pieceOffsets[i]![1];
    } else if (label.startsWith("I-") && currentType === label.slice(2)) {
      currentEnd = pieceOffsets[i]![1];
    } else {
      flush();
    }
  }
  flush();
  return spans;
}
