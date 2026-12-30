// Ticket 3 segmentation for the NER pipeline (absorbed mechanisms: sentence
// splitting + 512 over-long forward fallback from the mechanism-spec
// description; boundary-neighborhood second-pass windows absorb ledger row
// A11 — owner ruling 2026-11-29 (二次回扫改边界邻域) converged the scan
// surface from whole-document sliding windows to neighborhood windows around
// segmentation boundaries only).
//
// Everything here is offset-exact: every segment keeps its [start, end) range
// in the document text so decoded spans map straight back.

// Model input budget in tokens: 512 position embeddings minus [CLS]/[SEP].
// This model's tokenizer emits at most one piece per character (CJK chars are
// 1:1; Latin words never exceed their char count), so a `budget`-character
// window can never exceed `budget` pieces — char-based hard cuts are exact.
export const BUDGET_TOKENS = 510;

// Secondary cut points used by the over-long fallback (512 over-long forward
// cut-point fallback): sentence delimiters are already consumed by
// splitSentences, so the fallback packs forward on subordinate punctuation and
// hard-cuts only when a single subordinate chunk still exceeds the budget.
const SECONDARY_CUT_RE = /[，、：,;）】」』》〉"”’\t]/u;

// Sentence delimiters (absorbed sentence-splitting mechanism): 。！？；+
// newline. The delimiter stays attached to the segment it ends.
const SENTENCE_DELIM_RE = /[。！？；\n]/u;

export interface Segment {
  start: number;
  end: number;
  text: string;
}

export type CountTokens = (text: string) => number;

// Split on 。！？；+ newline, delimiter attached to the segment it ends.
// Whitespace-only segments are dropped (no tokens to classify).
export function splitSentences(text: string): Segment[] {
  const segments: Segment[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (SENTENCE_DELIM_RE.test(text[i]!)) {
      pushSegment(segments, text, start, i + 1);
      start = i + 1;
    }
  }
  if (start < text.length) pushSegment(segments, text, start, text.length);
  return segments;
}

function pushSegment(
  out: Segment[],
  text: string,
  start: number,
  end: number,
): void {
  if (end > start && text.slice(start, end).trim().length > 0) {
    out.push({ start, end, text: text.slice(start, end) });
  }
}

// Hard cut of an over-budget chunk into budget-character windows. Exact by the
// one-piece-per-character property of this tokenizer.
function hardCut(text: string, start: number, end: number, budget: number): Segment[] {
  const out: Segment[] = [];
  for (let s = start; s < end; s += budget) {
    pushSegment(out, text, s, Math.min(s + budget, end));
  }
  return out;
}

// Forward fallback for over-long sentences: pack forward on secondary cut
// points while the accumulated token count fits the budget; a single
// subordinate chunk that alone exceeds the budget is hard-cut.
export function splitOverlong(
  segment: Segment,
  budget: number,
  countTokens: CountTokens,
): Segment[] {
  const { text, start: offset } = segment;
  // NFD can expand Hangul syllables into multiple letters. Only skip
  // token counting for ranges known to produce at most one piece per unit.
  if ((text.length <= budget && /^[\x00-\x7f\u3000-\u303f\u3400-\u9fff\uff00-\uffef]*$/.test(text)) || countTokens(text) <= budget) return [segment];

  // Work in sentence-local offsets until each chunk has been sliced.
  const atomics: Array<{ start: number; end: number }> = [];
  let atomicStart = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (SECONDARY_CUT_RE.test(text[i]!)) {
      atomics.push({ start: atomicStart, end: i + 1 });
      atomicStart = i + 1;
    }
  }
  if (atomicStart < text.length) {
    atomics.push({ start: atomicStart, end: text.length });
  }

  const out: Segment[] = [];
  let acc: Array<{ start: number; end: number }> = [];
  let accTokens = 0;
  const flushAcc = () => {
    if (acc.length === 0) return;
    pushSegment(out, text, acc[0]!.start, acc[acc.length - 1]!.end);
    acc = [];
    accTokens = 0;
  };
  for (const atomic of atomics) {
    const tokens = countTokens(text.slice(atomic.start, atomic.end));
    if (accTokens + tokens <= budget) {
      acc.push(atomic);
      accTokens += tokens;
      continue;
    }
    flushAcc();
    if (tokens <= budget) {
      acc = [atomic];
      accTokens = tokens;
    } else {
      out.push(...hardCut(text, atomic.start, atomic.end, budget));
    }
  }
  flushAcc();
  return out.map(({ start, end, text }) => ({
    start: start + offset,
    end: end + offset,
    text,
  }));
}

// Boundary-neighborhood rescan (台账 A11, owner ruling 2026-11-29: 全文档
// 二次回扫收敛为边界邻域回扫 — scan only around segmentation cuts, not the
// whole document). Entities broken across segment boundaries live exactly at
// those cuts: a boundary-neighborhood window sees each broken entity whole,
// so the A11 anti-segmentation-miss goal is unchanged while the scanned
// surface shrinks from ~document-length to ~boundary count × window width.
//
// Width covers the largest entity the purity gate allows on each side of the
// cut: 2 × address max (60, ENTITY_LIMITS) = 120 — the same guarantee shape
// the old whole-document overlap carried (a gate-pure entity cut at a
// boundary can never be split in both the pass-1 segments and the window).
// Named constant on purpose: the ruling makes it an adjustable knob.
export const RESCAN_NEIGHBORHOOD_CHARS = 120;

// Pack only overlapping neighborhoods. Every original window remains whole,
// and disjoint spreadsheet fields or unscanned gaps cannot be bridged.
export function packRescanWindows(text: string, windows: Segment[]): Segment[] {
  const packed: Segment[] = [];
  const width = RESCAN_NEIGHBORHOOD_CHARS;
  for (const window of windows) {
    const last = packed.at(-1);
    if (last && last.end - window.start >= width / 2 && window.end - last.start <= 2 * width) {
      const merged = text.slice(last.start, window.end);
      // WordPiece uses NFD. Keep the original contexts if normalization
      // might exceed the model budget (for instance, Hangul syllables).
      if (merged.normalize("NFD").length <= BUDGET_TOKENS) {
        last.end = window.end;
        last.text = merged;
        continue;
      }
    }
    packed.push({ ...window });
  }
  return packed;
}

// Sentence delimiter offsets (the delimiter attaches to the sentence it ends).
// Overlong-sentence cuts and declared page seams are added by the caller.
export function sentenceBoundaryOffsets(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (SENTENCE_DELIM_RE.test(text[i]!)) out.push(i + 1);
  }
  return out;
}

export interface Region {
  start: number;
  end: number;
}

/** 票40: index of the sorted, disjoint region holding offset `at`, or -1. */
export function regionIndexAt(regions: readonly Region[], at: number): number {
  let lo = 0;
  let hi = regions.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const region = regions[mid]!;
    if (at < region.start) hi = mid - 1;
    else if (at >= region.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

// One neighborhood window per boundary: [b - floor(width/2), b + ceil(width/2))
// clipped to the document and the token budget. Windows fully contained in an
// already-emitted window are dropped (dense punctuation clusters share one
// window), keeping the scan surface at the converged size the ruling asks for.
// 票40: with regions, every window is also clipped to the region holding its
// boundary, so no rescan window reads across a physical field edge.
export function boundaryNeighborhoodWindows(
  text: string,
  budget: number,
  width: number,
  boundaries: readonly number[],
  regions?: readonly Region[],
): Segment[] {
  const effective = Math.min(width, budget);
  const before = Math.floor(effective / 2);
  const after = Math.ceil(effective / 2);
  const candidates: Array<{ start: number; end: number }> = [];
  for (const boundary of boundaries) {
    const region = regions === undefined ? undefined : regions[regionIndexAt(regions, boundary)];
    if (regions !== undefined && region === undefined) continue;
    candidates.push({
      start: Math.max(region?.start ?? 0, boundary - before),
      end: Math.min(region?.end ?? text.length, boundary + after),
    });
  }
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const windows: Segment[] = [];
  for (const candidate of candidates) {
    const last = windows.length > 0 ? windows[windows.length - 1]! : undefined;
    if (last !== undefined && candidate.start < last.end && candidate.end <= last.end) {
      continue; // contained in the previous window — nothing new to scan
    }
    pushSegment(windows, text, candidate.start, candidate.end);
  }
  return windows;
}
