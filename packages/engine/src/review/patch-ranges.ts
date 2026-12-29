// Shared verbatim by the panel and server. Skip every existing annotation
// and document locator. Match literal occurrences only, never substrings
// across a normalized line break, or an overlapping repeat.
type Range = { start: number; end: number };
export function patchRanges(text: string, term: string, spans: readonly Range[], headings: readonly Range[] = []) {
  if (!term) return [];
  const blocked = [...spans, ...headings].sort((a,b) => a.start - b.start);
  const result: Range[] = [];
  let i = 0;
  for (let start = text.indexOf(term); start >= 0;) {
    while (i < blocked.length && blocked[i]!.end <= start) i++;
    const end = start + term.length;
    const overlap = blocked[i];
    if (overlap && overlap.start < end) start = text.indexOf(term, overlap.end);
    else {
      result.push({ start, end });
      start = text.indexOf(term, end);
    }
  }
  return result;
}
