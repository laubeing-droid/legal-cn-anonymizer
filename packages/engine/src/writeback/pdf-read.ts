// PDF read layer (station 1 parse + station 5 raster, aggregated ledger row
// B3): pdfjs reads the text layer of text-type PDFs as positioned items; the
// joined document text carries real page seams (seam = first character index
// of the next page — same semantics the engine's pageSeams option and the
// NER cross-page stitch already use), so engine spans map back to their
// 1-based source page (页码标识, ledger row B3 猫 column "导出页码标识回溯
// 原页") and to glyph geometry (per-item transform) for redaction boxes.
//
// Rasterization (烧黑 的参考机制：栅格化 jpeg 0.85) also lives here: the
// source page renders into a node canvas, the redaction boxes paint onto the
// raster BEFORE encoding, and only the JPEG enters the output document — the
// original text objects never reach the output file, which is what makes the
// burn irreversible by construction (no covered-over text to excavate).
//
// Geometry model: a pdfjs item's transform [a, b, c, d, e, f] places the
// baseline origin at (e, f) in PDF user space (y up); the text direction is
// atan2(b, a). A redaction box covers the covered char range of the item
// (proportional advance within item.width — deterministic approximation for
// CJK/LTR runs), padded a quarter font size below the baseline and a quarter
// above the ascender so glyph bodies never peek out. Boxes on the same line
// merge across items when the gap is sub-glyph, closing black-seam cracks.

import { createCanvas, type Canvas } from "@napi-rs/canvas";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type {
  PDFDocumentProxy,
  PDFPageProxy,
} from "pdfjs-dist/types/src/display/api.js";

export interface PdfOpenOptions {
  /** Password for encrypted inputs (猫覆盖面：加密 PDF). Without it an
   *  encrypted file fails closed with `pdf_password_required`. */
  password?: string;
}

/** A positioned text item of the source PDF, with its offsets in the joined
 *  document text and its baseline geometry in PDF user space. */
export interface PdfTextItem {
  pageIndex: number;
  /** Offsets of `str` within the joined document text. */
  start: number;
  end: number;
  str: string;
  /** Baseline origin (PDF user space, y up). */
  x: number;
  y: number;
  /** Advance width along the text direction; glyph height. */
  width: number;
  height: number;
  /** Font size (scale encoded in the text matrix). */
  fontSize: number;
  /** Text direction in radians (atan2 of the matrix). */
  angle: number;
}

export interface PdfPageInfo {
  /** CropBox [x0, y0, x1, y1] in user space. */
  view: [number, number, number, number];
  width: number;
  height: number;
}

/** The opened source: positioned text over the joined document text, plus
 *  the pdfjs document proxy kept alive for rasterization. Call destroy(). */
export interface PdfSource {
  pages: PdfPageInfo[];
  items: PdfTextItem[];
  /** All page texts joined with "\n" page separators. */
  joinedText: string;
  /** seam s = first character index of the page after the seam (engine
   *  pageSeams semantics). One entry per page boundary (pages - 1). */
  seams: number[];
  pageCount: number;
  /** True when the input was opened with a password (encrypted input). */
  encrypted: boolean;
  rasterizePage(pageIndex: number, boxes: readonly RedactionBox[], options: RasterOptions): Promise<Uint8Array>;
  /** For the visual review reader, never an assertion about privacy. */
  isPlainTextPage?(pageIndex: number): Promise<boolean>;
  destroy(): Promise<void>;
}

/** One redaction box: bottom-left corner in user space, width along the
 *  text direction, height perpendicular, angle in radians. */
export interface RedactionBox {
  pageIndex: number;
  x0: number;
  y0: number;
  width: number;
  height: number;
  angle: number;
}

export interface RasterOptions {
  /** Canvas scale factor over user space (2 = 144 dpi). */
  scale: number;
  /** JPEG quality percent (参考口径 0.85 → 85). */
  jpegQuality: number;
  /** Lossless verification raster; existing callers retain JPEG by default. */
  format?: 'jpeg' | 'png';
}

const BOX_DESCENT = 0.25; // fraction of fontSize padded below the baseline
const BOX_ASCENT = 0.3; // fraction of fontSize padded above the baseline
const standardFontDataUrl = join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts").replaceAll("\\", "/") + "/";
// pdf.js v6 decodes JBIG2/OpenJPEG scan images through the bundled wasm
// assets; without this local path those images silently rasterize as blank
// white pages (ticket 34 real-file regression: a JBIG2 scan exported as a
// 6.4KB all-white page with status "ok"). Local read, never a download.
const wasmUrl = join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "wasm").replaceAll("\\", "/") + "/";

// Only an entirely textual horizontal page may skip first-pass OCR. An
// unknown operation, a form, overlaid scan, clip path, vector or annotation
// sends the whole page through the ordinary OCR path. Final rescans always
// run against the actual image independently of this optimization.
const textOps = new Set<number>([
  pdfjs.OPS.save,pdfjs.OPS.restore,pdfjs.OPS.dependency,
  pdfjs.OPS.beginText,pdfjs.OPS.endText,pdfjs.OPS.setFont,
  pdfjs.OPS.setTextMatrix,pdfjs.OPS.moveText,pdfjs.OPS.setLeading,
  pdfjs.OPS.showText,pdfjs.OPS.nextLine,pdfjs.OPS.setFillRGBColor,
  pdfjs.OPS.setFillGray,pdfjs.OPS.setLeadingMoveText,
]);

export async function openPdf(input: Uint8Array, options: PdfOpenOptions = {}): Promise<PdfSource> {
  // pdfjs v6: teardown lives on the loading task (PDFDocumentProxy only has
  // cleanup()), so the task is kept alive for destroy(). The data buffer is
  // copied first: pdfjs transfers (detaches) the buffer it is given, and
  // callers keep using the input afterwards (audit, output evidence).
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(input),
    ...(options.password !== undefined ? { password: options.password } : {}),
    useSystemFonts: false,
    standardFontDataUrl,
    wasmUrl,
  });
  let doc: PDFDocumentProxy;
  try {
    doc = await loadingTask.promise;
  } catch (error) {
    await loadingTask.destroy();
    if (error instanceof pdfjs.PasswordException || (error instanceof Error && error.name === "PasswordException")) {
      throw new Error("pdf_password_required");
    }
    throw new Error(`pdf_parse_failed:${error instanceof Error ? error.message : String(error)}`);
  }
  if (doc.numPages === 0) {
    await loadingTask.destroy();
    throw new Error("pdf_no_pages");
  }

  const pages: PdfPageInfo[] = [];
  const items: PdfTextItem[] = [];
  const textParts: string[] = [];
  let joinedLength = 0;
  const seams: number[] = [];
  try {
    for (let p = 0; p < doc.numPages; p += 1) {
      const page = await doc.getPage(p + 1);
      const view = page.view as [number, number, number, number];
      pages.push({
        view,
        width: view[2] - view[0],
        height: view[3] - view[1],
      });
      if (p > 0) {
        textParts.push("\n");
        joinedLength += 1;
        seams.push(joinedLength);
      }
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const start = joinedLength;
        textParts.push(item.str);
        joinedLength += item.str.length;
        if (item.hasEOL) {
          textParts.push("\n");
          joinedLength += 1;
        }
        if (item.str.length === 0) continue;
        const [a, b, c, d, e, f] = item.transform;
        // pdfjs worker builds item.height = hypot(trm[2], trm[3]) — the pure
        // font size (Tz horizontal scaling stays on the a/b components), so
        // height is the right draw size for the invisible text layer.
        items.push({
          pageIndex: p,
          start,
          end: start + item.str.length,
          str: item.str,
          x: e,
          y: f,
          width: item.width,
          height: item.height,
          fontSize: item.height > 0 ? item.height : Math.hypot(c, d) || 10,
          angle: Math.atan2(b, a),
        });
      }
      page.cleanup();
    }
  } catch (error) {
    await loadingTask.destroy();
    throw new Error(`pdf_parse_failed:${error instanceof Error ? error.message : String(error)}`);
  }

  const encrypted = options.password !== undefined;
  return {
    pages,
    items,
    joinedText: textParts.join(""),
    seams,
    pageCount: doc.numPages,
    encrypted,
    async rasterizePage(pageIndex, boxes, rasterOptions) {
      return rasterizeSourcePage(doc, pageIndex, pages[pageIndex]!, boxes, rasterOptions);
    },
    async isPlainTextPage(pageIndex) {
      const page = await doc.getPage(pageIndex + 1);
      if (page.rotate || page.userUnit !== 1) return false;
      const { fnArray } = await page.getOperatorList();
      return fnArray.includes(pdfjs.OPS.showText) && fnArray.every(op => textOps.has(op));
    },
    async destroy() {
      await loadingTask.destroy();
    },
  };
}

// ─── span -> redaction boxes ─────────────────────────────────────────────────

export interface SpanItemRange {
  item: PdfTextItem;
  /** Char offsets within item.str. */
  from: number;
  to: number;
}

/** The item ranges a joined-text span covers (per covered item). */
export function spanItemRanges(
  items: readonly PdfTextItem[],
  start: number,
  end: number,
): SpanItemRange[] {
  const ranges: SpanItemRange[] = [];
  for (const item of items) {
    if (item.end <= start) continue;
    if (item.start >= end) break; // items are in joined-text order
    const from = Math.max(0, start - item.start);
    const to = Math.min(item.str.length, end - item.start);
    if (to > from) ranges.push({ item, from, to });
  }
  return ranges;
}

// Box for one item range: proportional advance inside the item width, padded
// below/above the baseline so glyph bodies never peek out of the burn.
function boxForRange(range: SpanItemRange): RedactionBox {
  const { item, from, to } = range;
  const ratio = item.width / item.str.length;
  const along0 = ratio * from;
  const along1 = ratio * to;
  const cos = Math.cos(item.angle);
  const sin = Math.sin(item.angle);
  const descentX = sin * BOX_DESCENT * item.fontSize;
  const descentY = -cos * BOX_DESCENT * item.fontSize;
  return {
    pageIndex: item.pageIndex,
    x0: item.x + cos * along0 + descentX,
    y0: item.y + sin * along0 + descentY,
    width: along1 - along0,
    height: item.fontSize * (BOX_DESCENT + BOX_ASCENT + 1),
    angle: item.angle,
  };
}

/** Redaction boxes for a joined-text span: one box per covered item range,
 *  with same-line neighbors merged when the gap is sub-glyph (no black
 *  seams between items of one surface). */
export function spanBoxes(
  items: readonly PdfTextItem[],
  start: number,
  end: number,
): RedactionBox[] {
  const out: RedactionBox[] = [];
  for (const range of spanItemRanges(items, start, end)) {
    const box = boxForRange(range);
    const prev = out[out.length - 1];
    if (prev !== undefined && canMerge(prev, box)) {
      // Extend prev to cover the gap plus this box (same line, same angle).
      const cos = Math.cos(prev.angle);
      const sin = Math.sin(prev.angle);
      const gapX = box.x0 - (prev.x0 + cos * prev.width);
      const gapY = box.y0 - (prev.y0 + sin * prev.width);
      prev.width += gapX * cos + gapY * sin + box.width;
      continue;
    }
    out.push(box);
  }
  return out;
}

function canMerge(a: RedactionBox, b: RedactionBox): boolean {
  if (a.pageIndex !== b.pageIndex) return false;
  if (Math.abs(a.angle - b.angle) > 0.01) return false;
  const cos = Math.cos(a.angle);
  const sin = Math.sin(a.angle);
  const gapX = b.x0 - (a.x0 + cos * a.width);
  const gapY = b.y0 - (a.y0 + sin * a.width);
  const along = gapX * cos + gapY * sin;
  const perp = gapX * -sin + gapY * cos;
  const maxGap = Math.max(2, 0.6 * Math.max(a.height, b.height));
  return Math.abs(perp) < 1 && along >= -1 && along <= maxGap;
}

// ─── rasterization (烧黑: render + paint boxes + jpeg 0.85) ─────────────────

async function rasterizeSourcePage(
  doc: PDFDocumentProxy,
  pageIndex: number,
  pageInfo: PdfPageInfo,
  boxes: readonly RedactionBox[],
  options: RasterOptions,
): Promise<Uint8Array> {
  const page: PDFPageProxy = await doc.getPage(pageIndex + 1);
  try {
    const viewport = page.getViewport({ scale: options.scale });
    const canvas: Canvas = createCanvas(
      Math.max(1, Math.ceil(viewport.width)),
      Math.max(1, Math.ceil(viewport.height)),
    );
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      // @napi-rs/canvas implements the 2D context API pdfjs draws with; the
      // DOM-typed parameter accepts it via cast (node has no DOM lib).
      canvasContext: ctx as unknown as Parameters<PDFPageProxy["render"]>[0]["canvasContext"],
      canvas: canvas as unknown as Parameters<PDFPageProxy["render"]>[0]["canvas"],
      viewport,
    }).promise;
    // Redaction boxes paint onto the raster BEFORE encoding — the pixels
    // leave with the JPEG, the text objects never do.
    ctx.fillStyle = "#000000";
    for (const box of boxes) {
      if (box.pageIndex !== pageIndex) continue;
      const cos = Math.cos(box.angle);
      const sin = Math.sin(box.angle);
      const corners = [
        [box.x0, box.y0],
        [box.x0 + cos * box.width, box.y0 + sin * box.width],
        [box.x0 + cos * box.width - sin * box.height, box.y0 + sin * box.width + cos * box.height],
        [box.x0 - sin * box.height, box.y0 + cos * box.height],
      ];
      ctx.beginPath();
      corners.forEach(([px, py], index) => {
        const [cx, cy] = viewport.convertToViewportPoint(px, py);
        if (index === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.closePath();
      ctx.fill();
    }
    return options.format==='png' ? await canvas.encode('png') : await canvas.encode("jpeg", options.jpegQuality);
  } finally {
    page.cleanup();
  }
}

