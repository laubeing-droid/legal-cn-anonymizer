// Ticket 3 NER pipeline: sentence-split inference + boundary-neighborhood
// second pass + purity gate + continuation/page-seam stitching, assembled from
// the absorbed mechanism descriptions in the construction order:
//   sentence splitting (。！？；+ newline), 512 over-long forward fallback,
//   batch-16 dynamic padding, entity purity filter,
//   boundary-neighborhood rescan (anti-segmentation misses, ledger A11; scan
//   surface converged to segmentation-cut neighborhoods — owner ruling
//   2026-11-29 二次回扫改边界邻域),
//   continuation merge / page-seam stitch (wrapped long names).
//
// The pipeline returns document-offset spans for exactly the three model
// classes PER/ORG/address — no class expansion (field-universe boundary).

import type { InferenceSession } from "onnxruntime-node";
import {
  classifyBatch,
  decodeOffsetSpans,
  type BatchInputs,
  type OffsetSpan,
} from "./inference.ts";
import { BertWordPieceTokenizer } from "./tokenizer.ts";
import {
  BUDGET_TOKENS,
  RESCAN_NEIGHBORHOOD_CHARS,
  type Region,
  type Segment,
  boundaryNeighborhoodWindows,
  regionIndexAt,
  sentenceBoundaryOffsets,
  splitOverlong,
  splitSentences,
} from "./segment.ts";
import { isPureEntity, NER_ENTITY_TYPES } from "./purity.ts";
import { mergeContinuations, type NerSpan } from "./continuation.ts";
import { dedupeLongest } from "../rules/engine.ts";

export { BUDGET_TOKENS, RESCAN_NEIGHBORHOOD_CHARS } from "./segment.ts";

export interface NerContext {
  session: InferenceSession;
  tokenizer: BertWordPieceTokenizer;
  id2label: Record<string, string>;
  modelSource: "vault" | "master";
  modelReleaseTag: string;
  /** Actual manifest pin after the source files passed integrity verification. */
  modelSha256?: string;
}

export interface NerPipelineOptions {
  /** Inference batch size (absorbed batch-16 mechanism). Default 16. */
  batch?: number;
  /** Page seam offsets for 跨页缝合. */
  seams?: readonly number[];
  /** Boundary-neighborhood second pass (台账 A11). Default true. */
  secondPass?: boolean;
  /** 票40: physical field ranges (e.g. spreadsheet cells), sorted and disjoint. */
  regions?: readonly Region[];
}

export interface NerPipelineMeta {
  modelSource: "vault" | "master";
  modelReleaseTag: string;
  modelSha256?: string;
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
//
// Per-call inference memo (波3 性能整改): a segment's spans depend only on its
// text (deterministic session, segment-relative decode), and legal documents
// repeat boilerplate sentences heavily — identical segment texts infer ONCE
// per call and every occurrence remaps the segment-relative spans by its own
// offset. The map dies with the pipeline call: no cross-document state, no
// receipt change (purity/stitch/dedupe still run over the full span list).
interface Row {
  text: string;
  /** Document start offsets of every occurrence of this exact segment text. */
  segStarts: number[];
  encoded: BatchInputs & { tokens: string[]; pieceOffsets: Array<[number, number]> };
}

function emitRelative(
  out: NerSpan[],
  rel: readonly OffsetSpan[],
  segStart: number,
): void {
  for (const span of rel) {
    out.push({
      start: segStart + span.start,
      end: segStart + span.end,
      type: span.label,
      ...(span.score !== undefined ? { score: span.score } : {}),
      ...(span.entropy !== undefined ? { entropy: span.entropy } : {}),
      ...(span.reviewRequired ? { reviewRequired: true } : {}),
    });
  }
}

async function runPass(
  segments: Array<{ start: number; end: number; text: string }>,
  ctx: NerContext,
  batchSize: number,
  memo: Map<string, OffsetSpan[]>,
): Promise<PassOutcome> {
  const padId = ctx.tokenizer.vocab.get("[PAD]") ?? 0;
  const spans: NerSpan[] = [];
  // Group this pass's not-yet-cached segments by exact text (first-occurrence
  // order): one encode + one inference per unique text.
  const pending = new Map<
    string,
    { segStarts: number[]; encoded: Row["encoded"] }
  >();
  for (const segment of segments) {
    const cached = memo.get(segment.text);
    if (cached !== undefined) {
      emitRelative(spans, cached, segment.start);
      continue;
    }
    let entry = pending.get(segment.text);
    if (entry === undefined) {
      // budget+2 = 512: segment construction guarantees the piece budget, the
      // encode-time truncation stays as the final fail-safe guard.
      const encoded = ctx.tokenizer.encode(segment.text, BUDGET_TOKENS + 2);
      if (encoded.inputIds.length <= 2) {
        memo.set(segment.text, []); // no content tokens — same skip, remembered
        continue;
      }
      entry = { segStarts: [], encoded };
      pending.set(segment.text, entry);
    }
    entry.segStarts.push(segment.start);
  }

  // Length-sorted batching: dynamic padding pads each batch to its longest
  // row, so grouping similar lengths together removes padding-only compute at
  // batch-size boundaries. Stable sort keeps first-occurrence order within
  // equal lengths; downstream dedupe/stitch re-sort by offset, so pass order
  // never leaks into results.
  const rows: Row[] = [...pending].map(
    ([text, entry]) => ({ text, segStarts: entry.segStarts, encoded: entry.encoded }),
  );
  rows.sort((a, b) => a.encoded.inputIds.length - b.encoded.inputIds.length);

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
      const rel = decodeOffsetSpans(
        row.encoded.tokens,
        result.labels[b]!,
        row.encoded.pieceOffsets,
        { margins: result.margins[b], entropies: result.entropies[b] },
      );
      memo.set(row.text, rel);
      for (const segStart of row.segStarts) emitRelative(spans, rel, segStart);
    }
  }
  return { spans, units: rows.length, batches, inferMs };
}

/** 票40: cut every segment at the region edges and drop the pieces outside
 *  all regions (offset-exact; a segment never reads across a field edge).
 *  The model classes are names, organizations and addresses — a field piece
 *  without a single letter cannot hold one, so it is not sent to the model
 *  (the rule scan still sees every field). */
function clipSegmentsToRegions(
  text: string,
  segments: readonly Segment[],
  regions: readonly Region[],
): Segment[] {
  const out: Segment[] = [];
  for (const segment of segments) {
    let at = segment.start;
    while (at < segment.end) {
      const index = regionIndexAt(regions, at);
      if (index < 0) {
        // between fields: jump to the next region start
        let lo = 0;
        let hi = regions.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (regions[mid]!.start <= at) lo = mid + 1;
          else hi = mid;
        }
        at = lo < regions.length ? Math.min(segment.end, regions[lo]!.start) : segment.end;
        continue;
      }
      const end = Math.min(segment.end, regions[index]!.end);
      const piece = text.slice(at, end);
      // A complete numeric RMB amount, calendar value or docket is a protected
      // fact, not a person, institution or street. Only whole cells qualify.
      // Deterministic and custom rules still scan all fields (e.g. birthdays).
      const fact = at === regions[index]!.start && end === regions[index]!.end &&
        /^\s*(?:(?:人民币)?[0-9０-９]+(?:[,，][0-9０-９]{3})*(?:\.[0-9０-９]{1,2})?(?:万|亿)?元(?:整)?|[0-9]{4}年[0-9]{1,2}月[0-9]{1,2}日|(?:案号[：:]?)?[（(][0-9]{4}[）)][\u4e00-\u9fff][0-9]{0,5}(?:民初|民终|民申|刑初|刑终|行初|行终|执|执恢|执异)[0-9]{1,9}号)\s*$/.test(piece);
      if (!fact && piece.trim().length > 0 && /\p{L}/u.test(piece)) {
        out.push({ start: at, end, text: piece });
      }
      at = end;
    }
  }
  return out;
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

  // Per-call inference memo shared by both passes (dies with this call).
  const memo = new Map<string, OffsetSpan[]>();

  // Pass 1 — 句切分（。！？；+换行）+ 512 超长前向切点回退.
  // 票40: with regions, a segment is cut at the physical field edges — a
  // field edge is a real cut, not a segmentation artifact to rescan across,
  // and text outside every field (panel locator headings) is not inferred.
  const regions = options.regions;
  const split = splitSentences(text).flatMap((segment) =>
    splitOverlong(segment, BUDGET_TOKENS, countTokens),
  );
  const segments = regions === undefined ? split : clipSegmentsToRegions(text, split, regions);
  const pass1 = await runPass(segments, ctx, batchSize, memo);

  // Pass 2 — 边界邻域回扫 (A11): include the actual cuts created by packing
  // and hard-splitting overlong sentences, plus sentence boundaries and seams.
  let pass2: PassOutcome | null = null;
  let windowCount = 0;
  if (secondPass) {
    const boundaries = new Set([...sentenceBoundaryOffsets(text), ...(options.seams ?? [])]);
    for (const segment of segments) {
      if (segment.start > 0) boundaries.add(segment.start);
      if (segment.end < text.length) boundaries.add(segment.end);
    }
    // 票40: a boundary is a rescan cut only when the characters on both of
    // its sides lie in the same physical field.
    const inOneRegion = (start: number, end: number): boolean => {
      if (regions === undefined) return true;
      const region = regionIndexAt(regions, start);
      return region >= 0 && region === regionIndexAt(regions, end);
    };
    const cuts = [...boundaries].filter((boundary) => inOneRegion(boundary - 1, boundary));
    const windows = boundaryNeighborhoodWindows(
      text,
      BUDGET_TOKENS,
      RESCAN_NEIGHBORHOOD_CHARS,
      cuts,
      regions,
    );
    windowCount = windows.length;
    pass2 = await runPass(windows, ctx, batchSize, memo);
  }

  // Union both passes, keep the longest non-overlapping set.
  const union = dedupeLongest([...pass1.spans, ...(pass2?.spans ?? [])]);

  // 续行归并 / 跨页缝合, then re-dedupe (a merged span can subsume neighbours).
  // The tightened stitch gate (ticket F4) judges fragment purity itself, so
  // purity-failing fragments stay in the stitch input — a wrap artifact piece
  // (e.g. a lone surname char at line end) fails the gate alone and is exactly
  // what the both-fragments-impure merge condition needs. Unmerged fragments
  // are dropped by the purity filter after the stitch (merged spans only ever
  // exist with a pure concatenation, and interior newlines are gate-allowed).
  const stitched = mergeContinuations(union, text, { seams: options.seams, regions });
  const pure = stitched.spans.filter((span) =>
    isPureEntity(span.type, text.slice(span.start, span.end)),
  );
  const spans = dedupeLongest(pure);

  const meta: NerPipelineMeta = {
    modelSource: ctx.modelSource,
    modelReleaseTag: ctx.modelReleaseTag,
    ...(ctx.modelSha256 ? { modelSha256: ctx.modelSha256 } : {}),
    pass1: {
      segments: segments.length,
      batches: pass1.batches,
      spans: pass1.spans.length,
      inferMs: Math.round(pass1.inferMs * 1000) / 1000,
    },
    pass2: pass2
      ? {
          windows: windowCount,
          batches: pass2.batches,
          spans: pass2.spans.length,
          inferMs: Math.round(pass2.inferMs * 1000) / 1000,
        }
      : null,
    purityRejected: stitched.spans.length - pure.length,
    continuationMerged: stitched.mergedCount,
    totalMs: Math.round((performance.now() - t0) * 1000) / 1000,
  };
  return { spans, meta };
}
