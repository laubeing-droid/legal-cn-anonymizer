// Ticket 3 continuation merge + page-seam stitching (absorbed mechanism:
// cross-line broken-name continuation merge + cross-page seam stitch from the
// aggregated mechanism ledger's "wrapped long name" engineering solution;
// re-implemented from the mechanism-spec descriptions only, no competitor
// code was read).
//
// Two stitch rules, both purity-gated on the concatenated surface:
//   续行归并 — two same-class spans separated by exactly one line break
//              (wrapped-line artifact) merge into one span.
//   跨页缝合 — two same-class spans that touch exactly at a declared page
//              seam offset merge into one span (zero-gap stitch).
//
// The merged span covers the gap characters (the newline/seam) so downstream
// writeback replaces the whole wrapped surface; the gap itself never enters
// the purity check — purity judges the concatenated fragments.

import { isPureEntity } from "./purity.ts";

export interface NerSpan {
  start: number;
  end: number;
  type: string;
  /** Worst-token top1-top2 margin (min) over the span's entity tokens —
   *  station-3 confidence signal for the three-tier receipt. */
  score?: number;
  /** Worst-token normalized entropy (max); the hesitation signal. */
  entropy?: number;
}

export interface ContinuationOptions {
  /** Document offsets where a page ends (PDF/docx extraction page seams). */
  seams?: readonly number[];
}

export interface ContinuationResult {
  spans: NerSpan[];
  mergedCount: number;
}

// Exactly one line break: an optional CR followed by a single LF.
const LINE_BREAK_RE = /^\r?\n$/u;

export function mergeContinuations(
  spans: readonly NerSpan[],
  text: string,
  options: ContinuationOptions = {},
): ContinuationResult {
  const seamSet = new Set(options.seams ?? []);
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: NerSpan[] = [];
  let mergedCount = 0;
  for (const span of sorted) {
    const last = out.length > 0 ? out[out.length - 1]! : undefined;
    if (
      last !== undefined &&
      last.end <= span.start &&
      last.type === span.type &&
      stitchableGap(text, last, span, seamSet)
    ) {
      const mergedSurface =
        text.slice(last.start, last.end) + text.slice(span.start, span.end);
      if (isPureEntity(span.type, mergedSurface)) {
        // A stitched span inherits the worst token signals of both fragments
        // (min margin, max entropy) — the merged span is only as confident as
        // its weakest fragment.
        out[out.length - 1] = {
          start: last.start,
          end: span.end,
          type: span.type,
          ...(last.score !== undefined || span.score !== undefined
            ? { score: Math.min(last.score ?? Number.POSITIVE_INFINITY, span.score ?? Number.POSITIVE_INFINITY) }
            : {}),
          ...(last.entropy !== undefined || span.entropy !== undefined
            ? { entropy: Math.max(last.entropy ?? 0, span.entropy ?? 0) }
            : {}),
        };
        mergedCount += 1;
        continue;
      }
    }
    out.push(span);
  }
  return { spans: out, mergedCount };
}

function stitchableGap(
  text: string,
  last: NerSpan,
  span: NerSpan,
  seamSet: Set<number>,
): boolean {
  const gap = text.slice(last.end, span.start);
  // 续行归并: the gap is exactly one wrapped-line break.
  if (LINE_BREAK_RE.test(gap)) return true;
  // 跨页缝合: the fragments touch at a declared page seam.
  if (gap.length === 0 && seamSet.has(last.end)) {
    return true;
  }
  return false;
}
