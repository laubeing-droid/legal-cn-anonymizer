import type { OcrImageResult, PixelBox } from "./pipeline.ts";

/**
 * Relative advance widths for the proportional mapping. CJK, fullwidth forms
 * and the general punctuation of Chinese typesetting are one em; ASCII
 * digits and letters are a little over half an em in the usual document
 * faces; ASCII punctuation and spaces are narrower still. A count of
 * characters places a span after a run of digits several characters too far
 * right — it would cover the wrong glyphs and leave the entity showing.
 */
function charAdvance(code: number): number {
  if (code >= 0x2e80 || (code >= 0x2010 && code <= 0x206f)) return 1;
  if (code >= 0x80) return 0.5;
  if (code === 0x20) return 0.3;
  if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) return 0.56;
  return 0.35;
}

/**
 * Map a span of the concatenated OCR text back to pixel boxes (span 对齐).
 * Each line intersecting the span contributes one box: the line's full height,
 * x-range proportional to the advance widths of the characters inside the
 * line (UTF-16 offsets). It stays an approximation for mixed-width text,
 * declared honestly here; the masked-page rescan is the backstop.
 */
export function ocrSpanBoxes(
  result: Pick<OcrImageResult, "lines" | "lineStarts">,
  start: number,
  end: number,
): PixelBox[] {
  const boxes: PixelBox[] = [];
  for (let i = 0; i < result.lines.length; i += 1) {
    const text = result.lines[i]!.text;
    const lineStart = result.lineStarts[i]!;
    const lineEnd = lineStart + text.length;
    if (!text.length || end <= lineStart || start >= lineEnd) continue;
    const from = Math.max(0, start - lineStart);
    const to = Math.min(text.length, end - lineStart);
    const advances: number[] = [0];
    for (const ch of text) {
      const next = advances[advances.length - 1]! + charAdvance(ch.codePointAt(0)!);
      for (let unit = 0; unit < ch.length; unit += 1) advances.push(next);
    }
    const { box, angleFlipped } = result.lines[i]!;
    const width = box.x1 - box.x0;
    // OCR saw a 180° rotation of this crop; the exported pixels are still
    // in the original orientation. Mirror both horizontal endpoints back.
    const xAt = (offset: number) => {
      const advance = (result.lines[i]!.uniformAdvance ? offset / text.length : advances[offset]! / advances[text.length]!) * width;
      return Math.round(angleFlipped ? box.x1 - advance : box.x0 + advance);
    };
    const x0 = xAt(from);
    const x1 = xAt(to);
    boxes.push({ x0: Math.min(x0, x1), y0: box.y0, x1: Math.max(x0, x1), y1: box.y1 });
  }
  return boxes;
}
