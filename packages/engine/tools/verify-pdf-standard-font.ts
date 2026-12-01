import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { openPdf } from '../src/writeback/pdf-read.ts';

// A real PDF standard font has no embedded glyph program. Exercise the final
// renderer, rather than accepting text extraction as proof of visible content.
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
doc.addPage([480, 180]).drawText('SYNTHETIC CONTRACT 100.25', { x: 25, y: 75, size: 23, font });
const bytes = await doc.save();
const original = Buffer.from(bytes);
const source = await openPdf(bytes);
try {
  assert.ok(source.joinedText.includes('SYNTHETIC CONTRACT 100.25'));
  const raster = await source.rasterizePage(0, [], { scale: 2, jpegQuality: 100 });
  const { data, info } = await sharp(raster).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let darkPixels = 0;
  for (let i = 0; i < data.length; i += info.channels) if (data[i] < 100 && data[i + 1] < 100 && data[i + 2] < 100) darkPixels++;
  assert.ok(darkPixels > 1000, 'standard_font_visible_glyphs_missing');
  assert.ok(Buffer.from(bytes).equals(original));
  console.log(JSON.stringify({ standardFontWithoutEmbeddedGlyphs: true, actualRaster: true, darkPixels, sourceUnchanged: true }));
} finally { await source.destroy(); }
