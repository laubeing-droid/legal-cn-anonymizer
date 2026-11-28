// ONNX Runtime inference for the ner-cn-v3 token-classification slot.
// Hash verification is fail-closed: any missing/mismatched file throws before
// a session is created, never degrading to a silent pass.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import * as ort from "onnxruntime-node";

export interface ModelManifestFileSpec {
  sha256: string;
  bytes: number;
}

export interface NerManifest {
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

const FEED_ALIASES: Record<string, "inputIds" | "attentionMask" | "tokenTypeIds"> = {
  input_ids: "inputIds",
  attention_mask: "attentionMask",
  token_type_ids: "tokenTypeIds",
  segment_ids: "tokenTypeIds",
};

export async function classifyTokens(
  session: ort.InferenceSession,
  encoded: { inputIds: number[]; attentionMask: number[]; tokenTypeIds: number[] },
  id2label: Record<string, string>,
): Promise<TokenClassification> {
  const source: Record<string, number[]> = {
    inputIds: encoded.inputIds,
    attentionMask: encoded.attentionMask,
    tokenTypeIds: encoded.tokenTypeIds,
  };
  const feeds: Record<string, ort.Tensor> = {};
  for (const name of session.inputNames) {
    const key = FEED_ALIASES[name];
    if (key === undefined) continue;
    const data = source[key];
    feeds[name] = new ort.Tensor("int64", BigInt64Array.from(data, (v) => BigInt(v)), [
      1,
      data.length,
    ]);
  }
  const missing = session.inputNames.filter((n) => feeds[n] === undefined);
  if (missing.length > 0) {
    throw new Error(`model requires inputs we do not feed: ${missing.join(", ")}`);
  }

  const results = await session.run(feeds);
  const logits = results[session.outputNames[0]];
  const dims = logits.dims;
  const seqLen = dims[dims.length - 2];
  const classCount = dims[dims.length - 1];
  const logitsData = logits.data as Float32Array;
  const stride = dims.length === 3 ? dims[2] : classCount;

  const labelIds: number[] = [];
  for (let i = 0; i < seqLen; i += 1) {
    let best = 0;
    let bestScore = -Infinity;
    for (let c = 0; c < classCount; c += 1) {
      const score = logitsData[i * stride + c];
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    labelIds.push(best);
  }
  return {
    logitsDims: [...dims],
    labelIds,
    labels: labelIds.map((id) => id2label[String(id)] ?? `id-${id}`),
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
