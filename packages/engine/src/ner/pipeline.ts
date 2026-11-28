// Ticket 3 NER pipeline: sentence-split inference + full-document second pass
// + purity gate + continuation/page-seam stitching, assembled from the
// absorbed mechanism descriptions in the construction order:
//   sentence splitting (。！？；+ newline), 512 over-long forward fallback,
//   batch-16 dynamic padding, entity purity filter,
//   full-document second-pass rescan (anti-segmentation misses, ledger A11),
//   continuation merge / page-seam stitch (wrapped long names).
//
// The pipeline returns document-offset spans for exactly the three model
// classes PER/ORG/address — no class expansion (field-universe boundary).

import type { InferenceSession } from "onnxruntime-node";
import {
  classifyBatch,
  decodeOffsetSpans,
  type BatchInputs,
} from "./inference.ts";
import { BertWordPieceTokenizer } from "./tokenizer.ts";
import {
  BUDGET_TOKENS,
  RESCAN_OVERLAP_CHARS,
  slidingWindows,
  splitOverlong,
  splitSentences,
} from "./segment.ts";
import { isPureEntity, NER_ENTITY_TYPES } from "./purity.ts";
import { mergeContinuations, type NerSpan } from "./continuation.ts";
import { dedupeLongest } from "../rules/engine.ts";

export { BUDGET_TOKENS, RESCAN_OVERLAP_CHARS } from "./segment.ts";

export interface NerContext {
  session: InferenceSession;
  tokenizer: BertWordPieceTokenizer;
  id2label: Record<string, string>;
  modelSource: "vault" | "master";
  modelReleaseTag: string;
}

export interface NerPipelineOptions {
  /** Inference batch size (absorbed batch-16 mechanism). Default 16. */
  batch?: number;
  /** Page seam offsets for 跨页缝合. */
  seams?: readonly number[];
  /** Full-document second pass (台账 A11). Default true. */
  secondPass?: boolean;
}

export interface NerPipelineMeta {
  modelSource: "vault" | "master";
  modelReleaseTag: string;
  pass1: { segments: number; batches: number; spans: number; inferMs: number };
  pass2: { windows: number; batches: number; spans: number; inferMs: number } | null;
  purityRejected: number;
  continuationMerged: number;
  totalMs: number;
}

export interface NerPipelineResult {
  spans: NerSpan[];
  meta: NerPipelineMeta;
}

interface PassOutcome {
  spans: NerSpan[];
  units: number;
  batches: number;
  inferMs: number;
}

// One inference pass over a list of segments: encode -> batch 16 with dynamic
// padding -> argmax labels -> offset-exact span decode, mapped to document
// offsets.
async function runPass(
  segments: Array<{ start: number; end: number; text: string }>,
  ctx: NerContext,
  batchSize: number,
): Promise<PassOutcome> {
  const padId = ctx.tokenizer.vocab.get("[PAD]") ?? 0;
  const rows: Array<{ encoded: BatchInputs & { tokens: string[]; pieceOffsets: Array<[number, number]> }; segStart: number }> = [];
  for (const segment of segments) {
    // budget+2 = 512: segment construction guarantees the piece budget, the
    // encode-time truncation stays as the final fail-safe guard.
    const encoded = ctx.tokenizer.encode(segment.text, BUDGET_TOKENS + 2);
    if (encoded.inputIds.length <= 2) continue; // no content tokens
    rows.push({ encoded, segStart: segment.start });
  }

  const spans: NerSpan[] = [];
  let batches = 0;
  let inferMs = 0;
  for (let i = 0; i < rows.length; i += batchSize) {
    const batchRows = rows.slice(i, i + batchSize);
    const result = await classifyBatch(
      ctx.session,
      batchRows.map((r) => r.encoded),
      padId,
      ctx.id2label,
    );
    batches += 1;
    inferMs += result.runMs;
    for (let b = 0; b < batchRows.length; b += 1) {
      const row = batchRows[b]!;
      for (const span of decodeOffsetSpans(
        row.encoded.tokens,
        result.labels[b]!,
        row.encoded.pieceOffsets,
        { margins: result.margins[b], entropies: result.entropies[b] },
      )) {
        spans.push({
          start: row.segStart + span.start,
          end: row.segStart + span.end,
          type: span.label,
          ...(span.score !== undefined ? { score: span.score } : {}),
          ...(span.entropy !== undefined ? { entropy: span.entropy } : {}),
        });
      }
    }
  }
  return { spans, units: rows.length, batches, inferMs };
}

export async function runNerPipeline(
  text: string,
  ctx: NerContext,
  options: NerPipelineOptions = {},
): Promise<NerPipelineResult> {
  const t0 = performance.now();
  const batchSize = options.batch ?? 16;
  const secondPass = options.secondPass ?? true;
  const countTokens = (t: string): number => ctx.tokenizer.tokenizePieces(t).length;

  // Pass 1 — 句切分（。！？；+换行）+ 512 超长前向切点回退.
  const segments = splitSentences(text).flatMap((segment) =>
    splitOverlong(segment, BUDGET_TOKENS, countTokens),
  );
  const pass1 = await runPass(segments, ctx, batchSize);

  // Pass 2 — 全文档二次回扫 (A11): boundary-ignoring sliding windows.
  let pass2: PassOutcome | null = null;
  if (secondPass) {
    const windows = slidingWindows(text, BUDGET_TOKENS, RESCAN_OVERLAP_CHARS);
    pass2 = await runPass(windows, ctx, batchSize);
  }

  // Union both passes, keep the longest non-overlapping set, then purity-gate.
  const union = dedupeLongest([...pass1.spans, ...(pass2?.spans ?? [])]);
  const beforePurity = union.length;
  const pure = union.filter((span) => isPureEntity(span.type, text.slice(span.start, span.end)));

  // 续行归并 / 跨页缝合, then re-dedupe (a merged span can subsume neighbours).
  const stitched = mergeContinuations(pure, text, { seams: options.seams });
  const spans = dedupeLongest(stitched.spans);

  const meta: NerPipelineMeta = {
    modelSource: ctx.modelSource,
    modelReleaseTag: ctx.modelReleaseTag,
    pass1: {
      segments: segments.length,
      batches: pass1.batches,
      spans: pass1.spans.length,
      inferMs: Math.round(pass1.inferMs * 1000) / 1000,
    },
    pass2: pass2
      ? {
          windows: pass2.units,
          batches: pass2.batches,
          spans: pass2.spans.length,
          inferMs: Math.round(pass2.inferMs * 1000) / 1000,
        }
      : null,
    purityRejected: beforePurity - pure.length,
    continuationMerged: stitched.mergedCount,
    totalMs: Math.round((performance.now() - t0) * 1000) / 1000,
  };
  return { spans, meta };
}
