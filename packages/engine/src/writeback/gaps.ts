// Line, cell and page separators have no writable glyph in several document
// formats. They remain part of the private ledger key, never of a physical edit.
const GAP = /[\t\n\r\x0b\x0c]/;
const FRAGMENT = /[^\t\n\r\x0b\x0c]+/g;

export function hasGap(surface: string): boolean {
  return GAP.test(surface);
}

export function pieces(surface: string): { start: number; end: number }[] {
  return [...surface.matchAll(FRAGMENT)].map(m => ({ start: m.index, end: m.index + m[0].length }));
}

/** Decorate the same display with a reserved, one-based ordinal. A copied
 * individual piece as well as the complete document can then be restored. */
export function pieceCode(display: string, index: number): string {
  return display + "〔" + (index + 1) + "〕";
}

export function renderCode(surface: string, display: string): string {
  if (!hasGap(surface)) return display;
  let i = 0;
  return surface.replace(FRAGMENT, () => pieceCode(display, i++));
}

/** Convert one *logical* substitution into in-place, disjoint writer edits.
 * A different number or kind of gaps is a broken render, not a fallback. */
export function physicalEdits(start: number, surface: string, replacement: string) {
  if (!hasGap(surface)) return [{ start, end: start + surface.length, replacement }];
  const original = surface.split(/([\t\n\r\x0b\x0c]+)/);
  const output = replacement.split(/([\t\n\r\x0b\x0c]+)/);
  const erased = replacement === surface.replace(FRAGMENT, "");
  const edits = [];
  if (!erased && original.length !== output.length) throw new Error("writeback_gap_drift");
  for (let i = 0; i < original.length; i++) {
    const part = original[i]!;
    if (i % 2 || !part) {
      if (!erased && part !== output[i]) throw new Error("writeback_gap_drift");
    } else {
      edits.push({ start, end: start + part.length, replacement: erased ? "" : output[i]! });
    }
    start += part.length;
  }
  return edits;
}
