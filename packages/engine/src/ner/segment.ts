// Ticket 3 segmentation for the NER pipeline (absorbed mechanisms: sentence
// splitting + 512 over-long forward fallback from the mechanism-spec
// description; full-document second-pass windows absorb ledger row A11).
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
  if (countTokens(segment.text) <= budget) return [segment];

  // Atomic chunks end after each secondary cut char (or at the segment end).
  const atomics: Array<{ start: number; end: number }> = [];
  let atomicStart = segment.start;
  for (let i = segment.start; i < segment.end; i += 1) {
    if (SECONDARY_CUT_RE.test(segment.text[i - segment.start]!)) {
      atomics.push({ start: atomicStart, end: i + 1 });
      atomicStart = i + 1;
    }
  }
  if (atomicStart < segment.end) {
    atomics.push({ start: atomicStart, end: segment.end });
  }

  const out: Segment[] = [];
  let acc: Array<{ start: number; end: number }> = [];
  let accTokens = 0;
  const flushAcc = () => {
    if (acc.length === 0) return;
    pushSegment(out, segment.text, acc[0]!.start, acc[acc.length - 1]!.end);
    acc = [];
    accTokens = 0;
  };
  for (const atomic of atomics) {
    const tokens = countTokens(segment.text.slice(atomic.start, atomic.end));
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
      out.push(...hardCut(segment.text, atomic.start, atomic.end, budget));
    }
  }
  flushAcc();
  return out;
}

// Full-document second-pass windows (台账 A11 全文档二次回扫): fixed-budget
// sliding windows that ignore sentence/newline boundaries, so entities broken
// across segment boundaries are seen whole at least once. The overlap covers
// the largest entity the purity gate allows, so a window cut can never split a
// pure entity in both windows at once.
export const RESCAN_OVERLAP_CHARS = 64;

export function slidingWindows(
  text: string,
  budget: number,
  overlap: number,
): Segment[] {
  const windows: Segment[] = [];
  let pos = 0;
  while (pos < text.length) {
    const end = Math.min(pos + budget, text.length);
    pushSegment(windows, text, pos, end);
    if (end >= text.length) break;
    const next = end - overlap;
    pos = next > pos ? next : pos + 1;
  }
  return windows;
}
