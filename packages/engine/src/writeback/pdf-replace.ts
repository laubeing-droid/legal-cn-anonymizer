// PDF vector in-place replacement (station 5, aggregated ledger row B3,
// ticket F10 — owner decision: 要). The reference donor mechanism gates
// native content-stream replacement behind a config flag that ships OFF on
// the standalone tier; the same posture is kept here: `output: "replace"`
// is an explicit choice, never a default.
//
// How it works (pdfjs parse → text locate → Tj/TJ operand in-place rewrite):
//   1. pdfjs (openPdf) stays the detection surface: positioned items, joined
//      text, page seams — identical to burn/dual so the engine sees the same
//      document.
//   2. A byte-level content-stream parser walks each page's Contents streams
//      and tracks text state (Tf font, Tz scaling, TL leading); every
//      text-showing operator (Tj / TJ / ' / ") becomes a segment whose string
//      operands are decoded to Unicode through the font's ToUnicode CMap.
//   3. The pdfjs extraction and the operator decode are aligned char-by-char
//      (inserted page/EOL newlines skip); any divergence fails closed with
//      `pdf_replace_text_misalign` — the mode then stays off and the caller
//      falls back to burn/dual.
//   4. Each change rewrites the covered operand bytes in place: untouched
//      bytes of the token (and of every untouched operator in the stream) are
//      preserved byte-for-byte; the replacement text is re-encoded through
//      the same font (reverse ToUnicode). Widths/kerning are approximately
//      re-fitted to the replacement (ticket 宽度/字距近似回配): a Tj
//      replacement is wrapped in a Tz pair computed from the font's glyph
//      widths (clamped); a TJ rewrite keeps boundary kern numbers and drops
//      only the kerns between two consumed elements.
//   5. No rasterization anywhere: the visible face stays vector glyphs and
//      the text layer is the same (edited) text objects — 矢量+文本层双保真.
//
// Mutual exclusion semantics (the output option is a closed set):
//   burn    — pages rasterized to JPEG, original text objects never enter the
//             output file; the face is destroyed by construction.
//   dual    — burn plus an invisible sanitized text layer; the face is still
//             raster.
//   replace — this module: the face remains live vector text whose glyphs
//             ARE the sanitized text; a 换轨 span restores through the matter
//             code table (ledger restore round-trip) — the receipt declares
//             `reversible: true` honestly (mask-track spans stay irreversible
//             at span level per the ledger; face reversibility ≠ span
//             reversibility). burn/dual always declare `reversible: false`.
//
// In-place honesty: only edited page streams are re-encoded (Flate); every
// untouched stream keeps its original raw bytes; the document is otherwise
// preserved as loaded (metadata, structure) — hidden-info cleaning is a
// separate capability, not a side effect of this path. A run with zero
// changes and no stamps returns the input bytes untouched (passthrough).
//
// V1 coverage, each guarded fail-closed (named errors, never silent):
//   - fonts without a ToUnicode CMap        → pdf_replace_no_tounicode
//   - code bytes outside the font map       → pdf_replace_undecodable_code
//   - encrypted inputs on this path         → pdf_replace_encrypted
//   - inline images (BI..ID..EI) in streams → pdf_replace_inline_image
//   - pdfjs/operator extraction divergence  → pdf_replace_text_misalign
//   - predictor-encoded content streams     → pdf_replace_stream_predictor
//   - replacement chars the font cannot encode fall back to ONE added
//     embedded font per page (model-release channel, same as the dual text
//     layer); channel absent → pdf_font_absent (票F7 posture), char still
//     missing in that font → pdf_replace_unencodable.

import * as zlib from "node:zlib";
import {
  PDFArray,
  PDFDocument,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFPage,
  PDFRawStream,
  decodePDFRawStream,
} from "@cantoo/pdf-lib";
import * as fontkit from "@cantoo/fontkit";
import { resolvePdfFontBytes } from "../dist/font.ts";
import type { DocxChange } from "./docx.ts";
import { openPdf, type PdfOpenOptions, type PdfSource } from "./pdf-read.ts";

export interface PdfReplaceDetail {
  /** Change ranges actually applied (a cross-page change counts once). */
  editsApplied: number;
  /** Show-operator string operands touched (element level). */
  stringsRewritten: number;
  /** Page content stream objects re-encoded. */
  streamsRewritten: number;
  /** Page content stream objects left byte-untouched. */
  untouchedStreams: number;
  /** TJ kern numbers swallowed by a replaced range (both neighbors consumed). */
  kernsDropped: number;
  /** Tz width re-fits emitted (ticket 宽度近似回配). */
  widthFits: number;
  /** Fits skipped: glyph widths unknown or fit outside the clamp. */
  widthFitSkipped: number;
  /** Pages that received an added fallback font (unencodable chars). */
  fallbackFontPages: number;
  /** True when the run had zero changes and no stamps — input bytes pass
   *  through untouched (in-place honesty: no write, no rewrite). */
  passthrough: boolean;
}

// Tz fit policy: apply when the replacement's glyph advance differs from the
// original's by >2%; the final Tz is clamped — outside the clamp the fit is
// skipped (a 40%-250% band; beyond it the glyph distortion outweighs the
// layout benefit and the width difference stays visible instead).
const TZ_FIT_MIN = 40;
const TZ_FIT_MAX = 250;
const TZ_FIT_EPSILON = 0.02;

// ─── ToUnicode CMap parsing (code ↔ unicode) ─────────────────────────────────

export interface FontCodeMaps {
  /** code value (big-endian) → unicode string. */
  forward: Map<number, string>;
  /** Observed code byte lengths, longest first (match order). */
  lengths: number[];
  /** unicode string → its code + byte length (first code wins). */
  reverse: Map<string, { code: number; len: number }>;
}

function utf16be(hex: string): string {
  let out = "";
  for (let i = 0; i + 1 < hex.length; i += 4) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  }
  return out;
}

/** Parse a ToUnicode CMap stream (bfchar + bfrange sections). */
export function parseToUnicode(bytes: Uint8Array): FontCodeMaps {
  const forward = new Map<number, string>();
  const reverse = new Map<string, { code: number; len: number }>();
  const lengths = new Set<number>();
  const cmap = Buffer.from(bytes).toString("latin1");
  const put = (code: number, len: number, text: string): void => {
    if (text.length === 0) return;
    if (!forward.has(code)) forward.set(code, text);
    if (!reverse.has(text)) reverse.set(text, { code, len });
  };
  const section = (re: RegExp, handler: (m: RegExpExecArray) => void): void => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(cmap)) !== null) handler(m);
  };
  // bfchar: <src> <dst> — dst may be empty <> (unmapped code).
  section(/beginbfchar([\s\S]*?)endbfchar/g, (m) => {
    const entry = /<([0-9A-Fa-f]*)>\s*<([0-9A-Fa-f]*)>/g;
    let e: RegExpExecArray | null;
    while ((e = entry.exec(m[1]!)) !== null) {
      const srcHex = e[1]!;
      if (srcHex.length === 0 || srcHex.length % 2 !== 0) continue;
      const len = srcHex.length / 2;
      const code = parseInt(srcHex, 16);
      lengths.add(len);
      put(code, len, utf16be(e[2]!));
    }
  });
  // bfrange: <lo> <hi> <dstLo>  |  <lo> <hi> [<d1> <d2> ...]
  section(/beginbfrange([\s\S]*?)endbfrange/g, (m) => {
    const contiguous = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let e: RegExpExecArray | null;
    while ((e = contiguous.exec(m[1]!)) !== null) {
      const loHex = e[1]!;
      const lo = parseInt(loHex, 16);
      const hi = parseInt(e[2]!, 16);
      if (hi < lo || hi - lo > 65535) continue;
      const len = loHex.length / 2;
      lengths.add(len);
      const dstHex = e[3]!;
      if (dstHex.length === len * 2) {
        // Contiguous unicode run (BMP form; astral runs carry no meaningful
        // ordering and every real-world emitter writes them as bfchar).
        const start = parseInt(dstHex, 16);
        for (let c = lo; c <= hi; c += 1) {
          put(c, len, utf16be((start + (c - lo)).toString(16).padStart(dstHex.length, "0")));
        }
      }
    }
    const arrayForm = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g;
    while ((e = arrayForm.exec(m[1]!)) !== null) {
      const loHex = e[1]!;
      const lo = parseInt(loHex, 16);
      const hi = parseInt(e[2]!, 16);
      if (hi < lo || hi - lo > 65535) continue;
      lengths.add(loHex.length / 2);
      const dsts = [...e[3]!.matchAll(/<([0-9A-Fa-f]+)>/g)].map((d) => utf16be(d[1]!));
      for (let c = lo; c <= hi && c - lo < dsts.length; c += 1) put(c, loHex.length / 2, dsts[c - lo]!);
    }
  });
  return { forward, lengths: [...lengths].sort((a, b) => b - a), reverse };
}

// ─── glyph widths (font units per 1000 em, viewer-authoritative arrays) ──────

/** Width lookup in 1000-unit em space, from /W (CID fonts) or /Widths
 *  (simple fonts). Undefined = width unknown (fit skipped, honestly). */
export type WidthLookup = (code: number) => number | undefined;

/** Build the width lookup for one font dict (Type0: /W on the descendant;
 *  simple: /Widths + FirstChar). Returns undefined when the font carries no
 *  usable width arrays. */
export function buildWidthLookup(doc: PDFDocument, fontDict: PDFDict): WidthLookup | undefined {
  const enumerated = new Map<number, number>();
  const intervals: { first: number; last: number; width: number }[] = [];

  const digestW = (w: PDFArray): void => {
    let i = 0;
    while (i < w.size()) {
      const firstObj = doc.context.lookup(w.get(i));
      if (!(firstObj instanceof PDFNumber)) break;
      const first = firstObj.asNumber();
      const secondObj = i + 1 < w.size() ? doc.context.lookup(w.get(i + 1)) : undefined;
      if (secondObj instanceof PDFArray) {
        // form: c [w1 w2 ...] — widths for cids c..c+size-1
        for (let k = 0; k < secondObj.size(); k += 1) {
          const v = doc.context.lookup(secondObj.get(k));
          if (v instanceof PDFNumber) enumerated.set(first + k, v.asNumber());
        }
        i += 2;
        continue;
      }
      if (!(secondObj instanceof PDFNumber)) break;
      const last = secondObj.asNumber();
      const thirdObj = i + 2 < w.size() ? doc.context.lookup(w.get(i + 2)) : undefined;
      if (thirdObj instanceof PDFNumber) {
        // form: c1 c2 w — one width for the cid range
        if (last >= first && last - first <= 65535) {
          for (let c = first; c <= last; c += 1) enumerated.set(c, thirdObj.asNumber());
        } else if (last >= first) {
          intervals.push({ first, last, width: thirdObj.asNumber() });
        }
        i += 3;
        continue;
      }
      if (thirdObj instanceof PDFArray) {
        // form: c1 c2 [w1 w2 ...] — per-cid widths starting at c1
        for (let k = 0; k < thirdObj.size(); k += 1) {
          const v = doc.context.lookup(thirdObj.get(k));
          if (v instanceof PDFNumber) enumerated.set(first + k, v.asNumber());
        }
        i += 3;
        continue;
      }
      break;
    }
  };

  const descendantsRef = fontDict.get(PDFName.of("DescendantFonts"));
  const descendants =
    descendantsRef === undefined ? undefined : doc.context.lookup(descendantsRef);
  const hostDict =
    descendants instanceof PDFArray && descendants.size() > 0
      ? (doc.context.lookup(descendants.get(0)) as PDFDict | undefined) ?? fontDict
      : fontDict;
  const wRef = hostDict.get(PDFName.of("W"));
  const wArr = wRef === undefined ? undefined : doc.context.lookup(wRef);
  const widthsRef = fontDict.get(PDFName.of("Widths"));
  const widths = widthsRef === undefined ? undefined : doc.context.lookup(widthsRef);
  const firstCharRef = fontDict.get(PDFName.of("FirstChar"));
  const firstChar =
    firstCharRef === undefined ? undefined : doc.context.lookup(firstCharRef);

  if (wArr instanceof PDFArray) {
    digestW(wArr);
  } else if (widths instanceof PDFArray && firstChar instanceof PDFNumber) {
    for (let k = 0; k < widths.size(); k += 1) {
      const v = doc.context.lookup(widths.get(k));
      if (v instanceof PDFNumber) enumerated.set(firstChar.asNumber() + k, v.asNumber());
    }
  } else {
    return undefined;
  }
  if (enumerated.size === 0 && intervals.length === 0) return undefined;
  return (code: number): number | undefined => {
    const direct = enumerated.get(code);
    if (direct !== undefined) return direct;
    for (const iv of intervals) {
      if (code >= iv.first && code <= iv.last) return iv.width;
    }
    return undefined;
  };
}

// ─── content stream parsing (byte-level; segments = show operators) ──────────

interface CodeSlot {
  /** Big-endian code value. */
  value: number;
  len: number;
  /** Absolute byte offsets of the code inside its stream. */
  rawStart: number;
  rawEnd: number;
  /** Decoded unicode; a code may carry 1-2 chars (surrogate pair). */
  text: string;
  /** Char range relative to the element text. */
  charStart: number;
  chars: number;
}

interface StrElement {
  kind: "str";
  /** Absolute byte offsets of the operand token incl delimiters. */
  tokenStart: number;
  tokenEnd: number;
  codes: CodeSlot[];
  text: string;
  /** Char range of this element within the segment text (TJ arrays). */
  charStartRel: number;
}

interface NumElement {
  kind: "num";
  tokenStart: number;
  tokenEnd: number;
}

type ArrayElement = StrElement | NumElement;

interface FontSurface {
  name: string;
  maps: FontCodeMaps;
  width: WidthLookup | undefined;
}

export interface Segment {
  op: "Tj" | "TJ" | "'" | "\"";
  /** TJ: the array items; Tj/'/": the single string. */
  elements: ArrayElement[];
  text: string;
  /** Char offset of the segment text within the page operator text. */
  textStart: number;
  /** Raw byte range of the show-operator keyword (operator-consuming rewrites
   *  re-emit the operator themselves). */
  opTokenStart: number;
  opTokenEnd: number;
  /** Raw byte range of the operand construct (string token / TJ array). */
  operandStart: number;
  operandEnd: number;
  font: FontSurface;
  fontSize: number;
  tz: number;
  streamIndex: number;
}

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

function namedError(name: string): Error {
  return new Error(name);
}

interface BytePiece {
  byte: number;
  rawStart: number;
  rawEnd: number;
}

/** Literal string `(...)` → logical bytes with raw offsets (escapes unfold). */
function readLiteral(
  bytes: Uint8Array,
  pos: number,
): { tokenStart: number; tokenEnd: number; pieces: BytePiece[]; pos: number } {
  const tokenStart = pos;
  pos += 1; // '('
  const pieces: BytePiece[] = [];
  let depth = 1;
  for (;;) {
    if (pos >= bytes.length) throw namedError("pdf_replace_stream_unterminated");
    const b = bytes[pos]!;
    if (b === 92) {
      const rawStart = pos;
      pos += 1;
      if (pos >= bytes.length) throw namedError("pdf_replace_stream_unterminated");
      const e = bytes[pos]!;
      let value: number;
      if (e === 110) value = 10;
      else if (e === 114) value = 13;
      else if (e === 116) value = 9;
      else if (e === 102) value = 12;
      else if (e === 40 || e === 41 || e === 92) value = e;
      else if (e >= 48 && e <= 55) {
        let oct = e - 48;
        let digits = 1;
        pos += 1;
        while (digits < 3 && pos < bytes.length && bytes[pos]! >= 48 && bytes[pos]! <= 55) {
          oct = oct * 8 + (bytes[pos]! - 48);
          digits += 1;
          pos += 1;
        }
        pieces.push({ byte: oct & 0xff, rawStart, rawEnd: pos });
        continue;
      } else if (e === 10) {
        pos += 1;
        if (bytes[pos - 1] === 13 && bytes[pos] === 10) pos += 1;
        continue;
      } else if (e === 13) {
        pos += 1;
        if (bytes[pos] === 10) pos += 1;
        continue;
      } else {
        value = e;
      }
      pos += 1;
      pieces.push({ byte: value, rawStart, rawEnd: pos });
      continue;
    }
    if (b === 40) {
      depth += 1;
      pieces.push({ byte: b, rawStart: pos, rawEnd: pos + 1 });
      pos += 1;
      continue;
    }
    if (b === 41) {
      depth -= 1;
      if (depth === 0) {
        return { tokenStart, tokenEnd: pos + 1, pieces, pos: pos + 1 };
      }
      pieces.push({ byte: b, rawStart: pos, rawEnd: pos + 1 });
      pos += 1;
      continue;
    }
    pieces.push({ byte: b, rawStart: pos, rawEnd: pos + 1 });
    pos += 1;
  }
}

function hexDigit(b: number): number {
  if (b >= 48 && b <= 57) return b - 48;
  if (b >= 65 && b <= 70) return b - 55;
  return b - 87;
}

/** Hex string `<...>` → logical bytes with raw offsets (odd digit pads 0). */
function readHex(
  bytes: Uint8Array,
  pos: number,
): { tokenStart: number; tokenEnd: number; pieces: BytePiece[]; pos: number } {
  const tokenStart = pos;
  pos += 1;
  const hexPos: number[] = [];
  for (;;) {
    if (pos >= bytes.length) throw namedError("pdf_replace_stream_unterminated");
    const b = bytes[pos]!;
    if (b === 62) break;
    if ((b >= 48 && b <= 57) || (b >= 65 && b <= 70) || (b >= 97 && b <= 102)) {
      hexPos.push(pos);
    } else if (!WS.has(b)) {
      throw namedError("pdf_replace_bad_hex_string");
    }
    pos += 1;
  }
  if (hexPos.length % 2 !== 0) hexPos.push(hexPos[hexPos.length - 1]!);
  const pieces: BytePiece[] = [];
  for (let i = 0; i + 1 < hexPos.length; i += 2) {
    pieces.push({
      byte: hexDigit(bytes[hexPos[i]!]!) * 16 + hexDigit(bytes[hexPos[i + 1]!]!),
      rawStart: hexPos[i]!,
      rawEnd: hexPos[i + 1]! + 1,
    });
  }
  return { tokenStart, tokenEnd: pos + 1, pieces, pos: pos + 1 };
}

/** Decode logical bytes into code slots through the font map (longest match). */
function decodeCodes(pieces: BytePiece[], font: FontSurface): { codes: CodeSlot[]; text: string } {
  const codes: CodeSlot[] = [];
  let text = "";
  let i = 0;
  while (i < pieces.length) {
    let matched = false;
    for (const len of font.maps.lengths) {
      if (len === 0 || i + len > pieces.length) continue;
      let value = 0;
      for (let k = 0; k < len; k += 1) value = value * 256 + pieces[i + k]!.byte;
      const decoded = font.maps.forward.get(value);
      if (decoded !== undefined && decoded.length > 0) {
        codes.push({
          value,
          len,
          rawStart: pieces[i]!.rawStart,
          rawEnd: pieces[i + len - 1]!.rawEnd,
          text: decoded,
          charStart: text.length,
          chars: decoded.length,
        });
        text += decoded;
        i += len;
        matched = true;
        break;
      }
    }
    if (!matched) throw namedError("pdf_replace_undecodable_code");
  }
  return { codes, text };
}

interface ParsedStream {
  segments: Segment[];
}

/** One content stream → show-operator segments (text state tracked). */
function parseStream(
  bytes: Uint8Array,
  streamIndex: number,
  resolveFont: (name: string) => FontSurface,
): ParsedStream {
  const segments: Segment[] = [];
  type Operand =
    | { type: "num"; tokenStart: number; tokenEnd: number; value: number }
    | { type: "str"; element: StrElement }
    | { type: "array"; elements: ArrayElement[]; tokenStart: number; tokenEnd: number }
    | { type: "name"; value: string }
    | { type: "junk" };
  let operands: Operand[] = [];
  let font: FontSurface | null = null;
  let fontSize = 0;
  let tz = 100;
  let pos = 0;
  let charCursor = 0;

  const skipWs = (): void => {
    while (pos < bytes.length && WS.has(bytes[pos]!)) pos += 1;
  };

  const readNumber = (): { type: "num"; tokenStart: number; tokenEnd: number; value: number } => {
    const tokenStart = pos;
    while (pos < bytes.length && !WS.has(bytes[pos]!) && !DELIM.has(bytes[pos]!)) pos += 1;
    const text = Buffer.from(bytes.subarray(tokenStart, pos)).toString("latin1");
    const value = Number(text);
    if (!Number.isFinite(value)) throw namedError("pdf_replace_bad_number");
    return { type: "num", tokenStart, tokenEnd: pos, value };
  };

  const readName = (): Operand => {
    pos += 1; // '/'
    let text = "";
    while (pos < bytes.length && !WS.has(bytes[pos]!) && !DELIM.has(bytes[pos]!)) {
      const b = bytes[pos]!;
      if (b === 35 && pos + 2 < bytes.length) {
        text += String.fromCharCode(hexDigit(bytes[pos + 1]!) * 16 + hexDigit(bytes[pos + 2]!));
        pos += 3;
        continue;
      }
      text += String.fromCharCode(b);
      pos += 1;
    }
    return { type: "name", value: text };
  };

  const readStr = (): Operand => {
    const b = bytes[pos]!;
    const read = b === 40 ? readLiteral(bytes, pos) : readHex(bytes, pos);
    if (font === null) throw namedError("pdf_replace_no_font_set");
    const decoded = decodeCodes(read.pieces, font);
    const element: StrElement = {
      kind: "str",
      tokenStart: read.tokenStart,
      tokenEnd: read.tokenEnd,
      codes: decoded.codes,
      text: decoded.text,
      charStartRel: 0,
    };
    pos = read.pos;
    return { type: "str", element };
  };

  const readArray = (): Operand => {
    const tokenStart = pos;
    pos += 1; // '['
    const elements: ArrayElement[] = [];
    for (;;) {
      skipWs();
      if (pos >= bytes.length) throw namedError("pdf_replace_stream_unterminated");
      const b = bytes[pos]!;
      if (b === 93) {
        pos += 1;
        break;
      }
      if (b === 40 || (b === 60 && bytes[pos + 1] !== 60)) {
        const strOp = readStr();
        if (strOp.type !== "str") throw namedError("pdf_replace_bad_array");
        elements.push(strOp.element);
        continue;
      }
      if (b === 45 || b === 43 || b === 46 || (b >= 48 && b <= 57)) {
        const num = readNumber();
        elements.push({ kind: "num", tokenStart: num.tokenStart, tokenEnd: num.tokenEnd });
        continue;
      }
      throw namedError("pdf_replace_bad_array");
    }
    return { type: "array", elements, tokenStart, tokenEnd: pos };
  };

  const pushSimple = (op: Segment["op"], element: StrElement, opStart: number, opEnd: number): void => {
    if (font === null) throw namedError("pdf_replace_no_font_set");
    segments.push({
      op,
      elements: [element],
      text: element.text,
      textStart: charCursor,
      opTokenStart: opStart,
      opTokenEnd: opEnd,
      operandStart: element.tokenStart,
      operandEnd: element.tokenEnd,
      font,
      fontSize,
      tz,
      streamIndex,
    });
    charCursor += element.text.length;
  };

  while (pos < bytes.length) {
    skipWs();
    if (pos >= bytes.length) break;
    const b = bytes[pos]!;
    if (b === 37) {
      while (pos < bytes.length && bytes[pos] !== 10 && bytes[pos] !== 13) pos += 1;
      continue;
    }
    if (b === 40 || (b === 60 && bytes[pos + 1] !== 60)) {
      operands.push(readStr());
      continue;
    }
    if (b === 60 && bytes[pos + 1] === 60) {
      // dict operand: skip balanced « »
      pos += 2;
      let depth = 1;
      while (pos < bytes.length && depth > 0) {
        const c = bytes[pos]!;
        if (c === 60 && bytes[pos + 1] === 60) {
          depth += 1;
          pos += 2;
          continue;
        }
        if (c === 62 && bytes[pos + 1] === 62) {
          depth -= 1;
          pos += 2;
          continue;
        }
        pos += 1;
      }
      operands.push({ type: "junk" });
      continue;
    }
    if (b === 91) {
      operands.push(readArray());
      continue;
    }
    if (b === 47) {
      operands.push(readName());
      continue;
    }
    if (b === 45 || b === 43 || b === 46 || (b >= 48 && b <= 57)) {
      operands.push(readNumber());
      continue;
    }
    if (DELIM.has(b)) throw namedError(`pdf_replace_bad_token:${String.fromCharCode(b)}`);
    const opStart = pos;
    while (pos < bytes.length && !WS.has(bytes[pos]!) && !DELIM.has(bytes[pos]!)) pos += 1;
    const op = Buffer.from(bytes.subarray(opStart, pos)).toString("latin1");
    switch (op) {
      case "Tj":
      case "'":
      case "\"": {
        const last = operands[operands.length - 1];
        if (last === undefined || last.type !== "str") throw namedError("pdf_replace_bad_operand");
        pushSimple(op as Segment["op"], last.element, opStart, pos);
        break;
      }
      case "TJ": {
        const last = operands[operands.length - 1];
        if (last === undefined || last.type !== "array") throw namedError("pdf_replace_bad_operand");
        if (font === null) throw namedError("pdf_replace_no_font_set");
        let rel = 0;
        let text = "";
        for (const el of last.elements) {
          if (el.kind !== "str") continue;
          el.charStartRel = rel;
          rel += el.text.length;
          text += el.text;
        }
        segments.push({
          op: "TJ",
          elements: last.elements,
          text,
          textStart: charCursor,
          opTokenStart: opStart,
          opTokenEnd: pos,
          operandStart: last.tokenStart,
          operandEnd: last.tokenEnd,
          font,
          fontSize,
          tz,
          streamIndex,
        });
        charCursor += text.length;
        break;
      }
      case "Tf": {
        const size = operands[operands.length - 1];
        const name = operands[operands.length - 2];
        if (size === undefined || size.type !== "num" || name === undefined || name.type !== "name") {
          throw namedError("pdf_replace_bad_operand");
        }
        font = resolveFont(name.value);
        fontSize = size.value;
        break;
      }
      case "Tz": {
        const pct = operands[operands.length - 1];
        if (pct === undefined || pct.type !== "num") throw namedError("pdf_replace_bad_operand");
        tz = pct.value;
        break;
      }
      case "BI":
        throw namedError("pdf_replace_inline_image");
      default:
        break;
    }
    operands = [];
  }
  return { segments };
}

// ─── alignment (pdfjs extraction ↔ operator decode, char-level) ──────────────

function pageRange(source: PdfSource, p: number): [number, number] {
  const start = p === 0 ? 0 : source.seams[p - 1]!;
  const end = p === source.pageCount - 1 ? source.joinedText.length : source.seams[p]!;
  return [start, end];
}

/** pdfjs page chars → operator text char (or -1 for inserted newlines).
 *  Any character-level divergence fails closed — the mode stays off and the
 *  caller falls back to burn/dual. */
export function alignPage(pdfChars: string, segments: readonly Segment[]): Int32Array {
  let cursor = 0;
  const opParts: string[] = [];
  for (const seg of segments) {
    seg.textStart = cursor;
    opParts.push(seg.text);
    cursor += seg.text.length;
  }
  const opText = opParts.join("");
  const map = new Int32Array(pdfChars.length).fill(-1);
  let i = 0;
  let j = 0;
  for (;;) {
    if (i < pdfChars.length && j < opText.length) {
      if (pdfChars[i] === opText[j]) {
        map[i] = j;
        i += 1;
        j += 1;
      } else if (pdfChars[i] === "\n") {
        i += 1; // pdfjs-inserted EOL char — not an operator char
      } else {
        throw namedError("pdf_replace_text_misalign");
      }
    } else if (i < pdfChars.length) {
      if (pdfChars[i] === "\n") i += 1;
      else throw namedError("pdf_replace_text_misalign");
    } else if (j < opText.length) {
      throw namedError("pdf_replace_text_misalign");
    } else {
      break;
    }
  }
  return map;
}

interface ChangePortion {
  opStart: number;
  opEnd: number;
  replacement: string;
  changeIdx: number;
}

function computePagePortions(
  source: PdfSource,
  page: number,
  sorted: readonly { start: number; end: number; replacement: string }[],
  map: Int32Array,
  discharged: Set<number>,
): ChangePortion[] {
  const [ps, pe] = pageRange(source, page);
  const out: ChangePortion[] = [];
  for (let idx = 0; idx < sorted.length; idx += 1) {
    const change = sorted[idx]!;
    if (change.end <= ps || change.start >= pe) continue;
    const ls = Math.max(change.start, ps) - ps;
    const le = Math.min(change.end, pe) - ps;
    let firstOp = -1;
    let lastOp = -1;
    for (let k = ls; k < le; k += 1) {
      const m = map[k]!;
      if (m >= 0) {
        if (firstOp < 0) firstOp = m;
        lastOp = m;
      }
    }
    if (firstOp < 0) continue; // portion covers only inserted page/EOL newlines
    out.push({
      opStart: firstOp,
      opEnd: lastOp + 1,
      replacement: discharged.has(idx) ? "" : change.replacement,
      changeIdx: idx,
    });
    discharged.add(idx);
  }
  return out;
}

interface SegEdit {
  /** Char offsets relative to the segment text. */
  start: number;
  end: number;
  replacement: string;
}

/** Assign portions to the segments they overlap (a portion may span segments
 *  or streams; the replacement lands on the first overlapping segment). */
function assignSegmentEdits(
  segments: readonly Segment[],
  portions: readonly ChangePortion[],
): Map<Segment, SegEdit[]> {
  const result = new Map<Segment, SegEdit[]>();
  for (const portion of portions) {
    let given = false;
    for (const seg of segments) {
      const segEnd = seg.textStart + seg.text.length;
      if (segEnd <= portion.opStart) continue;
      if (seg.textStart >= portion.opEnd) break;
      const start = Math.max(portion.opStart, seg.textStart) - seg.textStart;
      const end = Math.min(portion.opEnd, segEnd) - seg.textStart;
      const list = result.get(seg) ?? [];
      list.push({ start, end, replacement: given ? "" : portion.replacement });
      result.set(seg, list);
      given = true;
    }
  }
  for (const list of result.values()) list.sort((a, b) => a.start - b.start);
  return result;
}

// ─── replacement encoding + width re-fit (ticket 宽度/字距近似回配) ───────────

interface FallbackEncoder {
  /** Resource key of the added font in the page's /Font dict. */
  resourceName: string;
  /** Identity-H hex string for the replacement text (fails closed named on a
   *  char the font lacks — never a silent .notdef). */
  encode(text: string): string;
  /** Glyph advance sum in 1000-unit em space (undefined if undecodable). */
  widthSum(text: string): number | undefined;
}

function fmtNum(n: number): string {
  return String(Math.round(n * 100) / 100);
}

interface FitStats {
  widthFits: number;
  widthFitSkipped: number;
}

function sumWidths(lookup: WidthLookup | undefined, values: readonly number[]): number | undefined {
  if (lookup === undefined) return undefined;
  let sum = 0;
  for (const v of values) {
    const w = lookup(v);
    if (w === undefined) return undefined;
    sum += w;
  }
  return sum;
}

interface ReplacementPlan {
  hex: string;
  /** True when the rewrite must consume the show operator (Tz pair / Tf swap
   *  re-emit it). False → the plain token alone splices into place. */
  wrapNeeded: boolean;
  /** The self-contained operator sequence for the wrap case. */
  sequence: string;
}

function planReplacement(
  seg: Segment,
  coveredValues: readonly number[],
  replacement: string,
  fallback: FallbackEncoder | undefined,
  stats: FitStats,
): ReplacementPlan {
  const font = seg.font;
  if (replacement.length === 0) {
    return { hex: "", wrapNeeded: false, sequence: "" }; // pure deletion
  }
  const tier1 = [...replacement].every((ch) => font.maps.reverse.has(ch));
  let hex: string;
  let fb: FallbackEncoder | undefined;
  if (tier1) {
    hex = [...replacement]
      .map((ch) => {
        const entry = font.maps.reverse.get(ch)!;
        return entry.code.toString(16).padStart(entry.len * 2, "0").toUpperCase();
      })
      .join("");
  } else {
    if (fallback === undefined) {
      throw namedError(`pdf_replace_unencodable:${replacement.slice(0, 8)}`);
    }
    fb = fallback;
    hex = fb.encode(replacement);
  }

  // Width re-fit: match the original glyph advance approximately (Tz pair).
  const origWidth = sumWidths(font.width, coveredValues);
  const replWidth = fb !== undefined
    ? fb.widthSum(replacement)
    : sumWidths(font.width, [...replacement].map((ch) => font.maps.reverse.get(ch)!.code));
  let tzPrefix = "";
  let tzSuffix = "";
  if (origWidth === undefined || replWidth === undefined || replWidth === 0) {
    stats.widthFitSkipped += 1;
  } else {
    const ratio = origWidth / replWidth;
    if (Math.abs(ratio - 1) > TZ_FIT_EPSILON) {
      const newTz = seg.tz * ratio;
      if (newTz >= TZ_FIT_MIN && newTz <= TZ_FIT_MAX) {
        tzPrefix = `${fmtNum(newTz)} Tz `;
        tzSuffix = ` ${fmtNum(seg.tz)} Tz`;
        stats.widthFits += 1;
      } else {
        stats.widthFitSkipped += 1;
      }
    }
  }
  const swapPrefix = fb !== undefined ? `/${fb.resourceName} ${fmtNum(seg.fontSize)} Tf ` : "";
  const swapSuffix = fb !== undefined ? ` /${font.name} ${fmtNum(seg.fontSize)} Tf` : "";
  const wrapNeeded = tzPrefix !== "" || fb !== undefined;
  return {
    hex,
    wrapNeeded,
    sequence: `${tzPrefix}${swapPrefix}<${hex}> Tj${swapSuffix}${tzSuffix}`,
  };
}

// ─── segment rewrite (byte splices; untouched bytes survive verbatim) ────────

interface Splice {
  start: number;
  end: number;
  bytes: Uint8Array;
}

interface RewriteStats extends FitStats {
  stringsRewritten: number;
  kernsDropped: number;
}

function latin1(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "latin1"));
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Covered code range for [start,end) inside one string element. */
function coveredRange(
  el: StrElement,
  start: number,
  end: number,
): { codes: CodeSlot[]; firstByte: number; lastByteEnd: number } | undefined {
  const codes: CodeSlot[] = [];
  let firstByte = -1;
  let lastByteEnd = -1;
  for (const c of el.codes) {
    if (c.charStart + c.chars <= start) continue;
    if (c.charStart >= end) break;
    if (firstByte < 0) firstByte = c.rawStart;
    lastByteEnd = c.rawEnd;
    codes.push(c);
  }
  if (firstByte < 0) return undefined;
  return { codes, firstByte, lastByteEnd };
}

interface RewriteRegion {
  range: { firstByte: number; lastByteEnd: number; codes: CodeSlot[] };
  edit: SegEdit;
  plan: ReplacementPlan;
}

interface RunPiece {
  bytes: Uint8Array;
  /** True when the piece starts at a token/array boundary (its first byte is
   *  the string opener or array content start). */
  openAligned: boolean;
  /** True when the piece ends at a token boundary (closing delimiter incl). */
  closeAligned: boolean;
  openerChar: string;
  closerChar: string;
}

type RunItem =
  | { kind: "run"; pieces: RunPiece[] }
  | { kind: "seq"; bytes: Uint8Array };

function rewriteSegment(
  seg: Segment,
  streamBytes: Uint8Array,
  edits: readonly SegEdit[],
  fallback: FallbackEncoder | undefined,
  stats: RewriteStats,
): Splice[] {
  // Per-edit covered byte regions (regions may span TJ elements).
  const regions: (RewriteRegion & { singleElement: boolean })[] = [];
  for (const edit of edits) {
    let firstByte = -1;
    let lastByteEnd = -1;
    let elementCount = 0;
    const values: number[] = [];
    for (const el of seg.elements) {
      if (el.kind !== "str") continue;
      const range = coveredRange(el, edit.start - el.charStartRel, edit.end - el.charStartRel);
      if (range === undefined) continue;
      elementCount += 1;
      if (firstByte < 0) firstByte = range.firstByte;
      lastByteEnd = range.lastByteEnd;
      for (const c of range.codes) values.push(c.value);
    }
    if (firstByte < 0) continue;
    const plan = planReplacement(seg, values, edit.replacement, fallback, stats);
    regions.push({ range: { firstByte, lastByteEnd, codes: [] }, edit, plan, singleElement: elementCount === 1 });
  }
  if (regions.length === 0) return [];
  stats.stringsRewritten += 1;

  // Plain path: no Tz pair / Tf swap needed anywhere AND every region stays
  // inside one string token → splice the replacement bytes into the covered
  // regions; everything around survives verbatim.
  if (!regions.some((r) => r.plan.wrapNeeded) && regions.every((r) => r.singleElement)) {
    return regions.map((r) => ({
      start: r.range.firstByte,
      end: r.range.lastByteEnd,
      bytes: r.plan.hex.length === 0 ? new Uint8Array(0) : latin1(`<${r.plan.hex}>`),
    }));
  }

  // Operator-consuming path (width re-fit / fallback font): the operator
  // sequences cannot live inside a string token or a TJ array, so the
  // construct decomposes into aligned runs around the sequences:
  //   Tj:  <prefix> Tj  <fit> Tz <hex> Tj <orig> Tz  <suffix> Tj
  //   TJ:  [prefix] TJ  <seq>  [between] TJ  <seq>  [suffix] TJ
  // Every untouched byte survives inside a run; only the swallowed middles
  // (the replaced code bytes and the kern numbers fully inside a region) go.
  const emitted = new Set<number>();
  const items: RunItem[] = [];
  let current: RunPiece[] = [];
  let cursor = seg.op !== "TJ" ? (seg.elements[0] as StrElement).tokenStart : seg.operandStart + 1;

  const flushRun = (): void => {
    if (current.length > 0) {
      items.push({ kind: "run", pieces: current });
      current = [];
    }
  };

  for (const el of seg.elements) {
    if (el.kind === "num") {
      const inside = regions.some(
        (r) => el.tokenStart >= r.range.firstByte && el.tokenEnd <= r.range.lastByteEnd,
      );
      if (inside) {
        stats.kernsDropped += 1;
        continue; // swallowed by the region — its bytes vanish
      }
      // keep the gap up to the number plus the number itself (aligned both ends)
      current.push({
        bytes: streamBytes.subarray(cursor, el.tokenEnd),
        openAligned: true,
        closeAligned: true,
        openerChar: "(",
        closerChar: ")",
      });
      cursor = el.tokenEnd;
      continue;
    }
    // string element
    const opener = streamBytes[el.tokenStart] === 40 ? "(" : "<";
    const closer = opener === "(" ? ")" : ">";
    const covering = regions.filter(
      (r) => r.edit.start < el.charStartRel + el.text.length && r.edit.end > el.charStartRel,
    );
    if (covering.length === 0) {
      // untouched element — the gap before it plus the whole token survive
      current.push({
        bytes: streamBytes.subarray(cursor, el.tokenEnd),
        openAligned: true,
        closeAligned: true,
        openerChar: opener,
        closerChar: closer,
      });
      cursor = el.tokenEnd;
      continue;
    }
    for (const r of covering) {
      const idx = regions.indexOf(r);
      if (emitted.has(idx)) continue;
      if (r.range.firstByte > cursor) {
        current.push({
          bytes: streamBytes.subarray(cursor, r.range.firstByte),
          openAligned: cursor === el.tokenStart || cursor === seg.operandStart + 1,
          closeAligned: false,
          openerChar: opener,
          closerChar: closer,
        });
      }
      flushRun();
      items.push({ kind: "seq", bytes: latin1(r.plan.sequence) });
      emitted.add(idx);
      cursor = r.range.lastByteEnd;
    }
    if (cursor < el.tokenEnd) {
      // tail of a straddling element (region ended mid-string)
      current.push({
        bytes: streamBytes.subarray(cursor, el.tokenEnd),
        openAligned: false,
        closeAligned: true,
        openerChar: opener,
        closerChar: closer,
      });
      cursor = el.tokenEnd;
    }
  }
  // trailing array content after the last element (closing whitespace etc.)
  const contentEnd = seg.op !== "TJ" ? (seg.elements[0] as StrElement).tokenEnd : seg.operandEnd - 1;
  if (cursor < contentEnd) {
    current.push({
      bytes: streamBytes.subarray(cursor, contentEnd),
      openAligned: false,
      closeAligned: seg.op !== "TJ",
      openerChar: "(",
      closerChar: ")",
    });
  }
  flushRun();

  // Emit: Tj-style runs become string+Tj constructs; TJ-style runs become
  // array constructs. Alignment decides whether synthetic delimiters are
  // needed around a run's bytes.
  const isTj = seg.op === "TJ";
  const out: Uint8Array[] = [];
  for (const item of items) {
    if (item.kind === "seq") {
      out.push(item.bytes, latin1(" "));
      continue;
    }
    const bytes = concatBytes(item.pieces.map((p) => p.bytes));
    if (!hasContent(bytes)) continue;
    const first = item.pieces[0]!;
    const lastPiece = item.pieces[item.pieces.length - 1]!;
    const body = concatBytes([
      ...(first.openAligned ? [] : [latin1(first.openerChar)]),
      bytes,
      ...(lastPiece.closeAligned ? [] : [latin1(lastPiece.closerChar)]),
    ]);
    out.push(isTj ? concatBytes([latin1("["), body, latin1("] TJ ")]) : concatBytes([body, latin1(" Tj ")]));
  }
  // drop the trailing space of the last emission for byte tidiness
  const composed = concatBytes(out);
  return [{ start: seg.operandStart, end: seg.opTokenEnd, bytes: composed }];
}

function hasContent(bytes: Uint8Array): boolean {
  for (const b of bytes) if (!WS.has(b)) return true;
  return false;
}

// ─── fallback font (chars the source font cannot encode) ─────────────────────

async function makeFallbackEncoder(doc: PDFDocument, page: PDFPage): Promise<FallbackEncoder> {
  const fontSource = await resolvePdfFontBytes(); // PdfFontAbsentError propagates (票F7 posture)
  // subset:true so the embedder records the glyphs encodeText registers — the
  // saved ToUnicode then maps each written code back to EXACTLY the requested
  // character. (A hand-derived fontkit glyph id drifts on shared-glyph
  // unification: 身 and the Kangxi radical ⼿ share one glyph, and the CMap's
  // dedup picks the radical as the dst.)
  const pdfFont = await doc.embedFont(fontSource.bytes, { subset: true });
  // fontkit stays as the honest presence guard: a char the font lacks must
  // fail closed named, never silently become .notdef.
  const fkFont = fontkit.create(new Uint8Array(fontSource.bytes)) as fontkit.Font;
  const resources = page.node.Resources();
  if (resources === undefined) throw namedError("pdf_replace_no_font_resource");
  let fontsDict = lookupMaybeDict(resources, "Font");
  if (fontsDict === undefined) {
    resources.set(PDFName.of("Font"), doc.context.obj({}));
    fontsDict = lookupMaybeDict(resources, "Font");
  }
  if (fontsDict === undefined) throw namedError("pdf_replace_no_font_resource");
  const taken = new Set([...fontsDict.keys()].map((k) => nameText(k)));
  let name = "LCARFallback";
  for (let n = 1; taken.has(name); n += 1) name = `LCARFallback${n}`;
  fontsDict.set(PDFName.of(name), pdfFont.ref);
  return {
    resourceName: name,
    encode(text: string): string {
      for (const ch of text) {
        const glyph = fkFont.glyphForCodePoint(ch.codePointAt(0)!);
        if (glyph === null || glyph.id === 0) throw namedError(`pdf_replace_unencodable:${ch}`);
      }
      return pdfFont.encodeText(text).asString();
    },
    widthSum(text: string): number | undefined {
      // measured at size 1000 → the value is in 1000-unit em space, the same
      // scale the source font's /W widths use for the fit ratio.
      return pdfFont.widthOfTextAtSize(text, 1000);
    },
  };
}


// ─── orchestration: page streams → segments → edits → in-place splices ───────

function lookupMaybeDict(parent: PDFDict, name: string): PDFDict | undefined {
  const ref = parent.get(PDFName.of(name));
  if (ref === undefined) return undefined;
  const obj = parent.context.lookup(ref);
  return obj instanceof PDFDict ? obj : undefined;
}

/** PDFName.asString() keeps the leading slash — compare names unslashed. */
function nameText(obj: PDFName): string {
  const s = obj.asString();
  return s.startsWith("/") ? s.slice(1) : s;
}

function pageStreamObjects(doc: PDFDocument, page: PDFPage): PDFRawStream[] {
  const ref = page.node.get(PDFName.of("Contents"));
  if (ref === undefined) return [];
  const resolved = doc.context.lookup(ref);
  if (resolved instanceof PDFRawStream) return [resolved];
  if (resolved instanceof PDFArray) {
    const out: PDFRawStream[] = [];
    for (let i = 0; i < resolved.size(); i += 1) {
      const s = doc.context.lookup(resolved.get(i));
      if (!(s instanceof PDFRawStream)) throw namedError("pdf_replace_stream_unreadable");
      out.push(s);
    }
    return out;
  }
  throw namedError("pdf_replace_stream_unreadable");
}

/** Decoded content bytes; re-encodeable shapes only (single FlateDecode or
 *  unfiltered — anything else fails closed named). */
function streamDecodedBytes(doc: PDFDocument, stream: PDFRawStream): Uint8Array {
  const filterRef = stream.dict.get(PDFName.of("Filter"));
  if (filterRef === undefined) return stream.contents;
  const filter = doc.context.lookup(filterRef);
  const isFlateName = filter instanceof PDFName && nameText(filter) === "FlateDecode";
  const flateInner =
    filter instanceof PDFArray && filter.size() === 1
      ? doc.context.lookup(filter.get(0))
      : undefined;
  const isFlateSingle = flateInner instanceof PDFName && nameText(flateInner) === "FlateDecode";
  if (!isFlateName && !isFlateSingle) throw namedError("pdf_replace_stream_filter");
  if (stream.dict.get(PDFName.of("DecodeParms")) !== undefined) {
    throw namedError("pdf_replace_stream_predictor");
  }
  return decodePDFRawStream(stream).decode();
}

/** Mutate the stream object in place — no clone (a clone would orphan the
 *  original object and leak the original bytes into the saved file). */
function reencodeStream(stream: PDFRawStream, bytes: Uint8Array): void {
  const filtered = stream.dict.get(PDFName.of("Filter")) !== undefined;
  stream.updateContents(filtered ? new Uint8Array(zlib.deflateSync(bytes)) : bytes);
}

function fontResolverFor(doc: PDFDocument, page: PDFPage): (name: string) => FontSurface {
  const cache = new Map<string, FontSurface>();
  return (name: string): FontSurface => {
    const hit = cache.get(name);
    if (hit !== undefined) return hit;
    const resources = page.node.Resources();
    if (resources === undefined) throw namedError(`pdf_replace_font_missing:${name}`);
    const fontsDict = lookupMaybeDict(resources, "Font");
    if (fontsDict === undefined) throw namedError(`pdf_replace_font_missing:${name}`);
    const ref = fontsDict.get(PDFName.of(name));
    if (ref === undefined) throw namedError(`pdf_replace_font_missing:${name}`);
    let fdict: PDFDict;
    try {
      fdict = doc.context.lookup(ref, PDFDict);
    } catch {
      throw namedError(`pdf_replace_font_missing:${name}`);
    }
    const toUniRef = fdict.get(PDFName.of("ToUnicode"));
    if (toUniRef === undefined) throw namedError(`pdf_replace_no_tounicode:${name}`);
    const toUni = doc.context.lookup(toUniRef);
    if (!(toUni instanceof PDFRawStream)) throw namedError(`pdf_replace_no_tounicode:${name}`);
    let raw: Uint8Array;
    try {
      raw = decodePDFRawStream(toUni).decode();
    } catch {
      throw namedError(`pdf_replace_no_tounicode:${name}`);
    }
    const maps = parseToUnicode(raw);
    if (maps.forward.size === 0) throw namedError(`pdf_replace_no_tounicode:${name}`);
    const surface: FontSurface = { name, maps, width: buildWidthLookup(doc, fdict) };
    cache.set(name, surface);
    return surface;
  };
}

/** Rewrite the changed Tj/TJ/'/" operands across the document, in place, on
 *  the loaded doc. Only pages/streams touched by changes are parsed and
 *  re-encoded; everything else keeps its original bytes. */
export async function rewritePdfContentStreams(
  doc: PDFDocument,
  source: PdfSource,
  changes: readonly { start: number; end: number; replacement: string }[],
  options: { password?: string } = {},
): Promise<PdfReplaceDetail> {
  const stats: RewriteStats = { widthFits: 0, widthFitSkipped: 0, stringsRewritten: 0, kernsDropped: 0 };
  let fallbackFontPages = 0;
  const editedStreams = new Set<PDFRawStream>();

  if (changes.length === 0) {
    return {
      editsApplied: 0,
      stringsRewritten: 0,
      streamsRewritten: 0,
      untouchedStreams: totalContentStreams(doc),
      kernsDropped: 0,
      widthFits: 0,
      widthFitSkipped: 0,
      fallbackFontPages: 0,
      passthrough: true,
    };
  }
  void options.password; // encryption is rejected by the caller (pdf.ts) before this point

  const sorted = [...changes].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.start < sorted[i - 1]!.end) throw namedError("pdf_replace_overlapping_changes");
  }
  // The fallback-font embed needs a fontkit instance; a loaded doc (this
  // module's entry) never carries one — register ours (idempotent).
  doc.registerFontkit(fontkit);
  const discharged = new Set<number>();

  for (let p = 0; p < source.pageCount; p += 1) {
    const [ps, pe] = pageRange(source, p);
    if (!sorted.some((c) => c.end > ps && c.start < pe)) continue;
    const page = doc.getPage(p);
    const streams = pageStreamObjects(doc, page);
    if (streams.length === 0) throw namedError("pdf_replace_no_content");
    const resolveFont = fontResolverFor(doc, page);
    const streamBytes = new Map<PDFRawStream, Uint8Array>();
    const segments: Segment[] = [];
    const segmentsByStream = new Map<PDFRawStream, Segment[]>();
    for (const stream of streams) {
      const bytes = streamDecodedBytes(doc, stream);
      streamBytes.set(stream, bytes);
      const parsed = parseStream(bytes, 0, resolveFont); // streamIndex fixed up below
      segmentsByStream.set(stream, parsed.segments);
      segments.push(...parsed.segments);
    }
    // fix streamIndex after per-stream parse (they were all parsed as 0)
    {
      let index = 0;
      for (const stream of streams) {
        for (const seg of segmentsByStream.get(stream)!) seg.streamIndex = index;
        index += 1;
      }
    }

    const pdfChars = source.joinedText.slice(ps, pe);
    const map = alignPage(pdfChars, segments);
    const portions = computePagePortions(source, p, sorted, map, discharged);
    const segEdits = assignSegmentEdits(segments, portions);
    if (segEdits.size === 0) continue;

    // encodability pre-pass: ONE fallback font per page when any replacement
    // char is missing from its segment font
    let pageNeedsFallback = false;
    for (const [seg, edits] of segEdits) {
      for (const edit of edits) {
        if (edit.replacement.length === 0) continue;
        if (![...edit.replacement].every((ch) => seg.font.maps.reverse.has(ch))) pageNeedsFallback = true;
      }
    }
    let fallback: FallbackEncoder | undefined;
    if (pageNeedsFallback) {
      fallback = await makeFallbackEncoder(doc, page);
      fallbackFontPages += 1;
    }

    const splicesByStream = new Map<PDFRawStream, Splice[]>();
    for (const [seg, edits] of segEdits) {
      const stream = streams[seg.streamIndex]!;
      const splices = rewriteSegment(seg, streamBytes.get(stream)!, edits, fallback, stats);
      if (splices.length === 0) continue;
      const list = splicesByStream.get(stream) ?? [];
      list.push(...splices);
      splicesByStream.set(stream, list);
    }
    for (const [stream, splices] of splicesByStream) {
      const original = streamBytes.get(stream)!;
      let bytes = original;
      for (const sp of [...splices].sort((a, b) => b.start - a.start)) {
        if (sp.start < 0 || sp.end > original.length || sp.start > sp.end) {
          throw namedError("pdf_replace_splice_out_of_bounds");
        }
        bytes = concatBytes([
          bytes.subarray(0, sp.start),
          sp.bytes,
          bytes.subarray(sp.end),
        ]);
      }
      reencodeStream(stream, bytes);
      editedStreams.add(stream);
    }
  }
  if (discharged.size === 0) throw namedError("pdf_replace_no_edits");

  return {
    editsApplied: discharged.size,
    stringsRewritten: stats.stringsRewritten,
    streamsRewritten: editedStreams.size,
    untouchedStreams: totalContentStreams(doc) - editedStreams.size,
    kernsDropped: stats.kernsDropped,
    widthFits: stats.widthFits,
    widthFitSkipped: stats.widthFitSkipped,
    fallbackFontPages,
    passthrough: false,
  };
}

function totalContentStreams(doc: PDFDocument): number {
  let total = 0;
  for (let p = 0; p < doc.getPageCount(); p += 1) {
    total += pageStreamObjects(doc, doc.getPage(p)).length;
  }
  return total;
}
