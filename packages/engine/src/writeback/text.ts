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
  const style = PARTIAL_STYLES[type];
  // Unknown classes fall back to keeping both end quarters.
  return style
    ? style(surface)
    : `${surface.slice(0, Math.ceil(surface.length / 4))}****${surface.slice(-Math.ceil(surface.length / 4))}`;
}

// Pure mask rendering. "keep" passes the surface through; "erase" removes
// it; "code" never renders here — alias codes come from the ledger seam.
export function renderMask(action: Action, type: string, surface: string): string {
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
