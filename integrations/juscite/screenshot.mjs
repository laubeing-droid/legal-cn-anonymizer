// A proposal for the local host, never a release decision. Only a recipient-
// scoped binding may select the resulting bytes for transmission.
import { pageTerms } from '../../packages/engine/src/review/page-terms.ts';
import { scrubImageBuffer } from '../../packages/engine/src/writeback/image.ts';
import { createRequire } from 'node:module';
import { literalKey } from '../../packages/engine/src/rules/literals.ts';
const sharp = createRequire(new URL('../../packages/engine/package.json', import.meta.url))('sharp');

export async function maskScreenshot(ocr, original, required, signal) {
  signal?.throwIfAborted();
  if (!required?.length || required.some((s) => !literalKey(s))) throw Error('outbound_image_review');
  // Flatten transparent clipboard pixels before the first OCR pass. Avoid
  // loading the PDF, signature, review server and UI modules for a PNG.
  const normalized = await sharp(original)
    .rotate()
    .flatten({ background: '#fff' })
    .removeAlpha()
    .toColourspace('srgb')
    .png()
    .toBuffer();
  const input = await ocr.ocrImage(normalized);
  signal?.throwIfAborted();
  const hits = pageTerms([input], required).get(0) ?? [];
  if (!hits.length) throw Error('outbound_image_review');
  const boxes = hits.map(({ x0, y0, x1, y1 }) => ({
    x: x0,
    y: y0,
    width: x1 - x0,
    height: y1 - y0,
    shape: 'rect',
  }));
  const { image: copy, writeback: report } = await scrubImageBuffer(normalized, boxes);
  // Check all visible pixels on the decoded copy, including outside masks.
  const expected = await sharp(normalized).raw().toBuffer();
  for (const { x0, y0, x1, y1 } of hits) {
    if (
      ![x0, y0, x1, y1].every(Number.isInteger) ||
      x0 < 0 ||
      y0 < 0 ||
      x1 > input.width ||
      y1 > input.height
    )
      throw Error('outbound_image_review');
    for (let row = y0; row < y1; row++)
      expected.fill(0, (row * input.width + x0) * 3, (row * input.width + x1) * 3);
  }
  const actual = await sharp(copy).raw().toBuffer();
  if (!actual.equals(expected)) throw Error('outbound_image_review');
  signal?.throwIfAborted();
  const rescanned = await ocr.ocrImage(copy);
  signal?.throwIfAborted();
  if (pageTerms([rescanned], required, true).size) throw Error('outbound_image_review');
  return { copy, report, boxes };
}
