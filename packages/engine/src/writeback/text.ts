// Plain-text writeback for the skeleton (stdin/stdout path). Document-format
// in-place writers (docx cross-run replace, PDF burn, Excel cell edit, MD
// anchors) are later tickets; they consume the same (spans, renderings)
// shape produced here.
//
// Mask styles: partial keeps head/tail per field class (phone style
// 138****5678), full masks every character, erase removes the span. Mask
// rendering is a pure function of (action, type, surface) — no ledger state.
// Alias codes are allocated by the project code table (ticket 5) and reach
// the writeback as final replacement strings. The receipt never carries the
// original surface — offsets and actions only.

import { hasGap } from "./gaps.ts";
import type { Action } from "../modes.ts";

export interface RenderedSpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  replacement: string;
}

const PARTIAL_STYLES: Record<string, (surface: string) => string> = {
  phone: (s) => `${s.slice(0, 3)}****${s.slice(-4)}`,
  id_card: (s) => `${s.slice(0, 6)}********${s.slice(-4)}`,
};

function partialMask(type: string, surface: string): string {
  // Never reveal the whole value through overlapping visible ends.
  const length = Array.from(surface).length;
  if (length <= (type === "phone" ? 7 : type === "id_card" ? 10 : 2)) return "*".repeat(surface.length);
  const style = PARTIAL_STYLES[type];
  // Unknown classes fall back to keeping both end quarters.
  return style
    ? style(surface)
    : `${Array.from(surface).slice(0, Math.ceil(length / 4)).join("")}****${Array.from(surface).slice(-Math.ceil(length / 4)).join("")}`;
}

// Pure mask rendering. "keep" passes the surface through; "erase" removes
// it; "code" never renders here — alias codes come from the ledger seam.
export function renderMask(action: Action, type: string, surface: string): string {
  if (action !== "code" && action !== "keep" && hasGap(surface)) {
    // Partial masks on tiny pieces can disclose every character on either
    // side of a break. Conservatively cover all pieces as one writing.
    return surface.replace(/[^\t\n\r\x0b\x0c]+/g, s => action === "erase" ? "" : "*".repeat(s.length));
  }
  switch (action) {
    case "keep":
      return surface;
    case "erase":
      return "";
    case "fullMask":
      return "*".repeat(surface.length);
    case "partialMask":
      return partialMask(type, surface);
    case "code":
      throw new Error("mask_render_for_code_action");
  }
}

// Spans must be sorted and disjoint (runRules guarantees it). Builds the
// output by slicing the input between replacements.
export function applyReplacements(
  text: string,
  rendered: readonly RenderedSpan[],
): string {
  let out = "";
  let cursor = 0;
  for (const span of rendered) {
    if (span.start < cursor) {
      throw new Error(`overlapping span write at ${span.start}`);
    }
    out += text.slice(cursor, span.start) + span.replacement;
    cursor = span.end;
  }
  return out + text.slice(cursor);
}

// Ticket 10 (ledger B6): change-level splice shared by the document
// writebacks — sorted disjoint {start, end, replacement} changes over a
// plain text (cell text, shared-string item, document text flow).
export interface TextChange {
  start: number;
  end: number;
  replacement: string;
}

export function spliceChanges(
  text: string,
  changes: readonly TextChange[],
): string {
  let out = "";
  let cursor = 0;
  for (const change of changes) {
    if (change.end <= change.start) continue;
    if (change.start < cursor) throw new Error("change_overlap");
    out += text.slice(cursor, change.start) + change.replacement;
    cursor = change.end;
  }
  return out + text.slice(cursor);
}

// ─── 票38: occurrence-aware writeback residual counting ─────────────────────
// The writeback self-check used a plain whole-text substring test, so a
// homograph kept elsewhere (retained role label keeps) blocked the export as
// a phantom residual. Exemption here is BY RANGE only — an occurrence wholly
// inside a keep range or inside a replacement of this run is not a leak; the
// same surface at an undispositioned position still counts.

export interface OutputEdit {
  start: number;
  end: number;
  replacement: string;
  keep: boolean;
}

/** Receipt spans → the edits the deterministic re-render applies (keep passes
 *  the surface through; code carries its allocated string; masks render). */
export function outputEditsFromSpans(
  inputText: string,
  spans: readonly { start: number; end: number; action: Action; type: string; code?: string }[],
): OutputEdit[] {
  return spans.map((span) => {
    const surface = inputText.slice(span.start, span.end);
    const replacement =
      span.action === "code"
        ? (span.code ?? "")
        : renderMask(span.action, span.type, surface);
    return { start: span.start, end: span.end, replacement, keep: span.action === "keep" };
  });
}

export interface ResidualCount {
  hits: number;
  /** Input-text offsets of the counted leftover occurrences (never surfaces).
   *  Empty when the map is void — no positions are invented for drift. */
  ranges: readonly { start: number; end: number }[];
}

/** Count, per replaced surface (or per explicit surface), whether the final
 *  text still carries an occurrence outside every dispositioned range. The
 *  ranges are trusted only when the output equals the FULL deterministic
 *  re-render (edits, passthrough gaps and tail — the trailing-newline writer
 *  convention tolerated); any overlap or drift voids the map and the
 *  conservative whole-text semantics apply, so a bad scrub receipt can never
 *  grade itself clean. */
export function countSurfaceResiduals(
  inputText: string,
  edits: readonly OutputEdit[],
  outputText: string,
  surfaces?: readonly string[],
): ResidualCount {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  const masked: { start: number; end: number }[] = [];
  const gaps: { outStart: number; inputStart: number; length: number }[] = [];
  let expected = "";
  let inputCursor = 0;
  let outCursor = 0;
  let mappable = true;
  for (const edit of sorted) {
    if (edit.end <= edit.start) continue;
    if (edit.start < inputCursor) {
      mappable = false;
      break;
    }
    gaps.push({ outStart: outCursor, inputStart: inputCursor, length: edit.start - inputCursor });
    expected += inputText.slice(inputCursor, edit.start);
    outCursor += edit.start - inputCursor;
    const begin = outCursor;
    expected += edit.replacement;
    outCursor += edit.replacement.length;
    masked.push({ start: begin, end: outCursor });
    inputCursor = edit.end;
  }
  if (mappable) {
    gaps.push({ outStart: outCursor, inputStart: inputCursor, length: inputText.length - inputCursor });
    expected += inputText.slice(inputCursor);
    mappable = outputText === expected || outputText === `${expected}\n`;
  }
  const toInput = (at: number): number => {
    const gap = gaps.find((entry) => at >= entry.outStart && at <= entry.outStart + entry.length);
    return gap === undefined ? -1 : gap.inputStart + (at - gap.outStart);
  };
  const leftoverRanges: { start: number; end: number }[] = [];
  const carries = (surface: string): boolean => {
    let found = false;
    for (let at = outputText.indexOf(surface); at >= 0; at = outputText.indexOf(surface, at + 1)) {
      if (mappable && masked.some((range) => range.start <= at && at + surface.length <= range.end)) continue;
      found = true;
      const start = mappable ? toInput(at) : -1;
      if (start >= 0) leftoverRanges.push({ start, end: start + surface.length });
    }
    return found;
  };
  // 票45: a single character is not a writing (it recurs inside unrelated
  // words) — the same floor the delivery rescan and the writing propagation apply.
  let hits = 0;
  if (surfaces !== undefined) {
    for (const surface of surfaces) {
      if (surface.length >= 2 && carries(surface)) hits += 1;
    }
  } else {
    for (const edit of sorted) {
      if (edit.keep) continue;
      const surface = inputText.slice(edit.start, edit.end);
      if (surface.length >= 2 && carries(surface)) hits += 1;
    }
  }
  return { hits, ranges: mappable ? leftoverRanges : [] };
}
