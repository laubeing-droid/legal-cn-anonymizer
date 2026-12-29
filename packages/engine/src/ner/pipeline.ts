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

import { createHash } from "node:crypto";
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
  packRescanWindows,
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
  /** An engine bound to one live matter may reuse verified session results. */
  reuseBatches?: boolean;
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
  reusedBatches?: number;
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
  reused: number;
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
  prior?: Map<string, OffsetSpan[][]>,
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
  let inferMs = 0, reused = 0;
  for (let i = 0; i < rows.length;) {
    // One long paragraph among short labels can turn a few hundred
    // tokens into thousands of padding positions. Only split a batch
    // when that saves at least two full input sequences and 40% of it.
    const end = Math.min(i + batchSize, rows.length);
    const width = rows[end - 1]!.encoded.inputIds.length;
    let stop = end;
    let savings = Math.max(2 * (BUDGET_TOKENS + 2), 0.4 * (end - i) * width);
    for (let j = i + 1; j < end; j++) {
      const saved = (j - i) * (width - rows[j - 1]!.encoded.inputIds.length);
      if (saved >= savings) { stop = j; savings = saved; }
    }
    const batchRows = rows.slice(i, stop);
    i = stop;
    // Int8 quantization can depend on batch composition, including padding.
    // Never substitute an isolated row from a different inference geometry.
    const key = prior && createHash("sha256").update(JSON.stringify(batchRows.map(row => row.text))).digest("hex");
    let decoded = key && prior ? prior.get(key) : undefined;
    if (decoded) {
      reused++;
    } else {
      const result = await classifyBatch(ctx.session, batchRows.map(r => r.encoded), padId, ctx.id2label);
      batches++;
      inferMs += result.runMs;
      decoded = batchRows.map((row,b) => decodeOffsetSpans(
        row.encoded.tokens, result.labels[b]!, row.encoded.pieceOffsets,
        { margins: result.margins[b], entropies: result.entropies[b] },
      ));
    }
    // Store positions and scores only, never tokens, user text or decisions.
    if (prior && key && decoded.reduce((sum,row) => sum + row.length,0) <= 256) {
      prior.delete(key);
      if (prior.size >= 64) prior.delete(prior.keys().next().value!);
      prior.set(key, decoded);
    }
    for (let b = 0; b < batchRows.length; b++) {
      const row = batchRows[b]!;
      const rel = decoded[b]!;
      memo.set(row.text, rel);
      for (const segStart of row.segStarts) emitRelative(spans, rel, segStart);
    }
  }
  return { spans, reused, batches, inferMs };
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

// A worker owns exactly one verified model context and a fixed tokenizer.
// Its bounded, memory-only memo dies with that context. One-off calls never
// populate or consult it.
const sessionBatches = new WeakMap<NerContext, Map<string, OffsetSpan[][]>>();

export async function runNerPipeline(
  text: string,
  ctx: NerContext,
  options: NerPipelineOptions = {},
): Promise<NerPipelineResult> {
  const t0 = performance.now();
  const batchSize = options.batch ?? 16;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new RangeError("ner_batch_size");
  const secondPass = options.secondPass ?? true;
  const countTokens = (t: string): number => ctx.tokenizer.tokenizePieces(t).length;

  // Per-call inference memo shared by both passes (dies with this call).
  const memo = new Map<string, OffsetSpan[]>();
  let prior: Map<string, OffsetSpan[][]> | undefined;
  if (options.reuseBatches) {
    prior = sessionBatches.get(ctx);
    if (!prior) sessionBatches.set(ctx, prior = new Map());
  }

  // Pass 1 — 句切分（。！？；+换行）+ 512 超长前向切点回退.
  // 票40: with regions, a segment is cut at the physical field edges — a
  // field edge is a real cut, not a segmentation artifact to rescan across,
  // and text outside every field (panel locator headings) is not inferred.
  const regions = options.regions;
  const split = splitSentences(text).flatMap((segment) =>
    splitOverlong(segment, BUDGET_TOKENS, countTokens),
  );
  const segments = regions === undefined ? split : clipSegmentsToRegions(text, split, regions);
  const pass1 = await runPass(segments, ctx, batchSize, memo, prior);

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
    const packed = packRescanWindows(text, windows);
    windowCount = packed.length;
    pass2 = await runPass(packed, ctx, batchSize, memo, prior);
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
  const pure = stitched.spans.filter((span) => {
    const value = text.slice(span.start, span.end);
    // A standalone field label followed by a colon is not its value.
    // An explicit user mandate still takes precedence through the rules.
    if (span.type === "PER" && /^(?:职务|职称|职位|身份|姓名|性别|职业|电话|住址)$/.test(value)
        && (span.start === 0 || /[，,；;。\s]/.test(text[span.start - 1]!))
        && /^[ \t]*[：:]/.test(text.slice(span.end))) return false;
    // In an addressed letter the model sometimes emits just the last
    // characters of the department following the full company name.
    if (span.type === "ORG" && value.length <= 5 && /^[ \t]*[：:]/.test(text.slice(span.end, span.end + 8))) {
      const unit = /有限公司(财务部|法务部|人事部|人力资源部|办公室|采购部)$/.exec(text.slice(Math.max(0, span.end - 10), span.end));
      if (unit && value.length <= unit[1]!.length) return false;
    }
    return isPureEntity(span.type, value);
  });
  // Postal descriptions can end one token beyond the predicted floor.
  // Only extend within this physical field, through a complete unit noun.
  for (const span of pure) {
    if (span.type !== "address" || !/[层楼]$/.test(text.slice(span.start, span.end))) continue;
    const tail = /^(?:装卸口|卸货口|装货口|出入口|商铺|店铺|门面房|储藏室|办公室|仓库|车位)(?=[，。；、,;）)\s]|于[0-9０-９]|$)/u.exec(text.slice(span.end, span.end + 10));
    if (!tail) continue;
    const end = span.end + tail[0].length;
    if (!regions || regionIndexAt(regions, span.start) === regionIndexAt(regions, end - 1))
      span.end = end;
  }
  const spans = dedupeLongest(pure);

  // Keep the verb in “原告…诉…纠纷”. Require a second independent
  // occurrence of exactly the shorter name, rather than trimming every 诉.
  if (!regions && spans.some(s => s.type === "PER" && text[s.end - 1] === "诉")) {
    const names = new Set(spans.filter(s => s.type === "PER").map(s => text.slice(s.start, s.end)));
    for (const [i, s] of spans.entries()) {
      if (s.type !== "PER" || text[s.end - 1] !== "诉" || s.end - s.start < 3) continue;
      if (/(?:原告|上诉人|起诉人)$/.test(text.slice(Math.max(0, s.start - 4), s.start)) &&
          /^[\p{Script=Han}]{2,16}纠纷(?:一案|案|[，。；])/u.test(text.slice(s.end, s.end + 20)) &&
          names.has(text.slice(s.start, s.end - 1))) spans[i] = { ...s, end: s.end - 1 };
    }
  }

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
    ...(prior ? { reusedBatches: pass1.reused + (pass2?.reused ?? 0) } : {}),
    purityRejected: stitched.spans.length - pure.length,
    continuationMerged: stitched.mergedCount,
    totalMs: Math.round((performance.now() - t0) * 1000) / 1000,
  };
  return { spans, meta };
}
