import type { DetectedSpan } from "../engine.ts";
import type { ReviewSpanView } from "./session.ts";

type Range = { start: number; end: number };

// A local correction is only for simple identity spans. Never let a
// correction release part of a required term or resolve a rule conflict.
export function ordinaryIdentity(span: DetectedSpan) {
  const regular = (id?: string) =>
    !id || /^(?:org\.suffix\.(?:cn|en)|context\.org\.\w+|addr\.label\.(?:colon|zai))$/.test(id);
  return (
    ["name", "org_suffix", "address_label"].includes(span.type) &&
    ["modelConfirmed", "defaultMasked", "ruleOverride"].includes(span.provenance) &&
    span.track !== "keep" &&
    !span.frame &&
    !span.reason &&
    !span.counselMask &&
    regular(span.ruleId) &&
    (span.sourceSpans ?? []).every(
      (s) => s.type === span.type && s.start === span.start && s.end === span.end && regular(s.ruleId),
    )
  );
}

// Shared verbatim with the local panel. Use UTF-16 offsets into the same
// document as the renderer, but move by whole characters. Never pass another
// annotation (including an exempt or dropped one) or a document locator.
export function adjustmentWindow(
  text: string,
  span: ReviewSpanView,
  spans: readonly ReviewSpanView[],
  headings: readonly Range[] = [],
) {
  if (!span.adjustable || span.status !== "active" || !["code", "fullMask", "erase"].includes(span.action))
    return;
  const origin = span.adjustedFrom ?? span;
  const start = Math.min(span.start, origin.start),
    end = Math.max(span.end, origin.end);
  if (!/^[\p{L}\p{N}·（）()-]+$/u.test(text.slice(start, end))) return;
  // Keep the live preview local even on a long unpunctuated line. Anchor
  // the extension to the detection so consecutive edits cannot drift away.
  let left = Math.max(0, origin.start - 12),
    right = Math.min(text.length, origin.end + 12);
  function free(other: Range) {
    if (other.end <= start) left = Math.max(left, other.end);
    else if (other.start >= end) right = Math.min(right, other.start);
    else return false;
    return true;
  }
  for (const s of spans) {
    if (s.index !== span.index && (!free(s) || (s.adjustedFrom && !free(s.adjustedFrom)))) return;
  }
  for (const heading of headings) if (!free(heading)) return;
  // Expansion is limited to adjacent letters, not arbitrary numbers,
  // whitespace, punctuation, date expressions, or a bound party's role.
  if (span.role) left = start;
  let lo = start,
    hi = end;
  const letter = (c: string) => /^\p{L}$/u.test(c) && !/[壹贰叁肆伍陆柒捌玖拾佰仟万亿元年月日]/.test(c);
  for (const char of Array.from(text.slice(left, start)).reverse()) {
    if (!letter(char)) break;
    lo -= char.length;
  }
  for (const char of text.slice(end, right)) {
    if (!letter(char)) break;
    hi += char.length;
  }
  const cuts = [lo];
  for (const char of text.slice(lo, hi)) cuts.push(cuts[cuts.length - 1]! + char.length);
  if (cuts.length <= 2) return;
  return { cuts, start: origin.start, end: origin.end };
}
