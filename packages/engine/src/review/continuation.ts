import type { OcrImageResult, PixelBox } from "../ocr/pipeline.ts";
import { literalKey } from "../rules/literals.ts";
import { verificationKey } from "../verify/literals.ts";

// A page header can interrupt a word. Only pair complete OCR fragments at
// the two physical page edges. No omitted title becomes part of a mask.
export function pageContinuations(
  pages: readonly OcrImageResult[],
  required: readonly string[],
  organizations: ReadonlySet<string>,
  readback = false,
) {
  const fold = readback ? verificationKey : literalKey;
  const fixed = new Set(required.map(fold));
  const hits: {index: number; box: PixelBox; mandatory: boolean}[] = [];
  for (let i = 1; i < pages.length; i++) {
    const previous = pages[i - 1]!, next = pages[i]!;
    const left = previous.lines.at(-1);
    if (!left || left.box.y0 < previous.height * .78) continue;
    const prefix = fold(left.text);
    if (Array.from(prefix).length < 2) continue;

    // Skip short running heads, page numbers and explicit attachment titles.
    // A free-standing body line is not a header just because it is short.
    for (const line of next.lines.slice(0, 6)) {
      if (line.box.y1 > next.height * .23) break;
      const suffix = fold(line.text);
      const combined = prefix + suffix;
      const mandatory = fixed.has(combined);
      if (Array.from(suffix).length >= 2 && (mandatory ||
          (organizations.has(combined) && /公司$/u.test(combined)))) {
        hits.push({index: i-1, box: left.box, mandatory}, {index: i, box: line.box, mandatory});
        break;
      }
      if (line.box.y1 > next.height * .08 &&
          !/^(?:附件|附录|附表|续表|第[〇一二三四五六七八九十百千零0-9]+页)/u.test(suffix)) break;
    }
  }
  return hits;
}
