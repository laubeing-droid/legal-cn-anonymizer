// Independent check over actual rendered text. No use of detection offsets,
// match list or replacement plan. Reconstruct source offsets only on a hit.
const UNPRINTED = /[\p{White_Space}\uFEFF\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069]/gu;
export function verificationKey(text: string): string {
  return text.replace(UNPRINTED, "").replace(/[\uFF01-\uFF5E]/gu, c => c.normalize("NFKC"));
}

export function remainingLiterals(output: string, literals: readonly string[]): boolean {
  if (!literals.length) return false;
  const copy = verificationKey(output);
  return literals.some(value => {
    const key = verificationKey(value);
    return key.length > 0 && copy.includes(key);
  });
}

/** Source positions for the private review UI. Keys and text stay local. */
export function residualPositions(output: string, keys: (folded: string) => Iterable<string>,
  exempt: (start: number, end: number) => boolean): {start: number; end: number}[] {
  const flat = verificationKey(output);
  const positions: {start: number; end: number}[] = [];
  const seen = new Set<string>();
  for (const key of keys(flat)) {
    if (!key || seen.has(key)) continue;
    seen.add(key);
    for (let i = flat.indexOf(key); i >= 0; i = flat.indexOf(key, i + 1)) {
      positions.push({start:i, end:i + key.length});
    }
  }
  if (positions.length && output.length !== flat.length) {
    // UTF-16 code units. Every omitted formatting character is one unit.
    const offsets = new Uint32Array(flat.length);
    let source = 0, target = 0;
    for (const gap of output.matchAll(UNPRINTED)) {
      while (source < gap.index) offsets[target++] = source++;
      source++;
    }
    while (source < output.length) offsets[target++] = source++;
    for (const hit of positions) {
      hit.start = offsets[hit.start]!;
      hit.end = offsets[hit.end - 1]! + 1;
    }
  }
  return positions.filter(({start, end}) => !exempt(start, end));
}
