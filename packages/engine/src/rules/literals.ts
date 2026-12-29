// Browser + engine. Only the search copy is folded. All ranges point back to
// the original UTF-16 text, including any layout separators inside a hit.
// Punctuation remains significant. Do not collapse different names or roles.
const GAPS = /[\s\u0085\u00ad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069]+/gu;
const WIDE = /[！-～]/gu;
const narrow = (char: string) => String.fromCharCode(char.charCodeAt(0) - 0xfee0);

export function literalKey(text: string): string {
  return text.replace(GAPS, "").replace(WIDE, narrow);
}

export function literalPieces(text: string): {start: number; end: number}[] {
  const pieces = [];
  let start = 0;
  for (const match of text.matchAll(GAPS)) {
    if (match.index > start) pieces.push({start, end: match.index});
    start = match.index + match[0].length;
  }
  if (start < text.length) pieces.push({start, end: text.length});
  return pieces;
}

export interface LiteralHit { start: number; end: number; literal: string }

/** Keep a sparse offset map per separator run, not per character. */
export function* literalOccurrences(text: string, literals: readonly string[]): Generator<LiteralHit> {
  if (!literals.length || !text) return;
  const cuts: number[] = [], shifts: number[] = [];
  let removed = 0;
  const flat = text.replace(GAPS, (gap: string, at: number) => {
    cuts.push(at - removed);
    shifts.push(removed += gap.length);
    return "";
  }).replace(WIDE, narrow);
  const original = (at: number) => {
    let lo = 0, hi = cuts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cuts[mid]! <= at) lo = mid + 1;
      else hi = mid;
    }
    return at + (shifts[lo - 1] ?? 0);
  };
  const seen = new Set<string>();
  for (const literal of literals) {
    const key = literalKey(literal);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    for (let i = flat.indexOf(key); i !== -1; i = flat.indexOf(key, i + 1)) {
      yield {start: original(i), end: original(i + key.length - 1) + 1, literal};
    }
  }
}

/** Adjacent matches remain distinct. Merge overlapping mandates, otherwise
 * discarding the shorter one could expose its non-overlapping tail. */
export function findProtectedLiterals(text: string, literals: readonly string[]): LiteralHit[] {
  const hits = [...literalOccurrences(text, literals)];
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const result: LiteralHit[] = [];
  for (const hit of hits) {
    const last = result.at(-1);
    if (!last || hit.start >= last.end) result.push(hit);
    else last.end = Math.max(last.end, hit.end);
  }
  return result;
}
