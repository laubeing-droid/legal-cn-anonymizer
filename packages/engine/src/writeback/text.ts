// Plain-text writeback for the skeleton (stdin/stdout path). Document-format
// in-place writers (docx cross-run replace, PDF burn, Excel cell edit, MD
// anchors) are later tickets; they consume the same (spans, renderings)
// shape produced here.
//
// Mask styles: partial keeps head/tail per field class (phone style
// 138****5678), full masks every character, erase removes the span. The
// receipt never carries the original surface — offsets and actions only.

import type { Action } from "../modes.ts";
import type { PlaceholderLedger } from "../ledger/ledger.ts";

export interface RenderedSpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  replacement: string;
  code?: string; // set for alias codes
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

export function renderReplacement(
  action: Action,
  type: string,
  codeLabel: string,
  surface: string,
  ledger: PlaceholderLedger,
): { replacement: string; code?: string } {
  switch (action) {
    case "keep":
      return { replacement: surface };
    case "erase":
      return { replacement: "" };
    case "fullMask":
      return { replacement: "*".repeat(surface.length) };
    case "partialMask":
      return { replacement: partialMask(type, surface) };
    case "code": {
      const code = ledger.allocate(codeLabel);
      return { replacement: code, code };
    }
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
