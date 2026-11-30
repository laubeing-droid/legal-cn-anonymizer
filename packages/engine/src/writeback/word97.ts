// Legacy Word 97-2003 binary document (.doc) — direct binary read and
// text-region writeback (station 5, aggregated ledger rows B1/B2 note: the
// reference mechanism reads legacy formats itself — word97/excel97/cfb family
// — never via a document converter). TS self-implemented per the public
// MS-DOC structure model: FIB + CLX piece table over the WordDocument stream.
//
// Pipeline shape (mirrors the docx module's dual-path contract, translated to
// the binary world): parse CFB -> WordDocument + table stream -> FIB/CLX
// piece parse -> document text extraction (piece table, compressed and
// uncompressed pieces) -> one engine scrub over the document text -> piece
// re-emission (text region rebuilt, FIB ccpText/fcMac/cbMac patched, CLX
// patched in place at its original size) -> verify (re-parse round trip +
// byte-identity outside the rebuilt regions) -> container re-emitted with
// every other stream byte-exact.
//
// Scope honesty (V1, fail-closed where the layout is out of reach):
//   - text EXTRACTION supports the general piece table (multiple pieces,
//     compressed/uncompressed widths, main document CP domain).
//   - text WRITEBACK supports documents whose WordDocument stream carries no
//     FC-referencing structures beyond the text (no character/paragraph FKP
//     tables, etc.): any FIB fc/lcb pair that does not resolve inside the
//     table stream fails closed (named). Uniform-format documents (the
//     layout real producers emit when no direct formatting exists) pass;
//     richer documents are refused instead of silently breaking their
//     formatting references. Full FKP-aware relocation is out of V1 scope.
//   - encrypted documents (FIB fEncrypted) are a named error straight to
//     human review — there is no password handling here by construction.
//   - compressed pieces are Windows-1252 bytes (the ANSI piece encoding);
//     a sanitized piece that no longer fits cp1252 is re-emitted as an
//     uncompressed UTF-16 piece (piece count and CP domain stay stable).

import { Buffer } from "node:buffer";

import { parseCfb, rootStream, writeCfb, type CfbNode } from "./cfb.ts";
import { renderMask, spliceChanges, type TextChange } from "./text.ts";
import { CodeLedger } from "../ledger/ledger.ts";
import type { WritebackSpan } from "./docx.ts";

// ─── engine seam (same shape as the docx/xlsx modules) ───────────────────────

export interface Doc97SpanSource {
  scrubText(
    text: string,
    options?: { ledger?: CodeLedger },
  ): Promise<{
    text: string;
    receipt: { spans: WritebackSpan[]; mode: string };
    ledger: CodeLedger;
  }>;
}

// ─── cp1252 (the compressed-piece ANSI encoding) ─────────────────────────────

const CP1252_HIGH: string[] = [
  "\u20ac", "\u0081", "\u201a", "\u0192", "\u201e", "\u2026", "\u2020", "\u2021",
  "\u02c6", "\u2030", "\u0160", "\u2039", "\u0152", "\u008d", "\u017d", "\u008f",
  "\u0090", "\u2018", "\u2019", "\u201c", "\u201d", "\u2022", "\u2013", "\u2014",
  "\u02dc", "\u2122", "\u0161", "\u203a", "\u0153", "\u009d", "\u017e", "\u0178",
];

function cp1252Decode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    out += b >= 0x80 && b <= 0x9f ? CP1252_HIGH[b - 0x80]! : String.fromCharCode(b);
  }
  return out;
}

const CP1252_ENCODE = new Map<string, number>(
  CP1252_HIGH.map((ch, i) => [ch, 0x80 + i]),
);

function cp1252EncodeChar(ch: string): number | null {
  const code = ch.charCodeAt(0);
  if (code <= 0xff) return code;
  return CP1252_ENCODE.get(ch) ?? null;
}

// ─── FIB ─────────────────────────────────────────────────────────────────────

const W_IDENT = 0xa5ec;
const FLAG_ENC = 0x0100; // flags bit 8: fEncrypted
const FLAG_TBL = 0x0200; // flags bit 9: fWhichTblStm (1 = "1Table")
const FC_LCB_CLX = 33; // rgFcLcb97 pair index of fcClx/lcbClx (spec + probe)

export const CP_TEXT = 3; // FibRgLw97 index of ccpText
const CP_FTN = 4;
const CP_HDD = 5;
const CP_MCR = 6;
const CP_ATN = 7;
const CP_EDN = 8;
const CP_TXBX = 9;
const CP_HDR_TXBX = 10;
const LW_CB_MAC = 0; // FibRgLw97 index of cbMac

const u16 = (b: Uint8Array, o: number): number => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number): number =>
  (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
const w16 = (b: Uint8Array, o: number, v: number): void => {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
};
const w32 = (b: Uint8Array, o: number, v: number): void => {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
};

export interface FibLayout {
  flags: number;
  encrypted: boolean;
  fcMin: number;
  fcMac: number;
  lwOffset: number;
  lw: number[];
  cbRgFcLcb: number;
  fcLcbOffset: number;
  fcClx: number;
  lcbClx: number;
}

export function parseFib(wordDoc: Uint8Array, tableStreamLen: number): FibLayout {
  if (wordDoc.length < 0x22) throw new Error("doc97_fib_too_short");
  const wIdent = u16(wordDoc, 0x00);
  if (wIdent !== W_IDENT) throw new Error(`doc97_not_word_binary:0x${wIdent.toString(16)}`);
  const flags = u16(wordDoc, 0x0a);
  const fcMin = u32(wordDoc, 0x18);
  const fcMac = u32(wordDoc, 0x1c);
  const csw = u16(wordDoc, 0x20);
  const lwOffset = 0x22 + csw * 2 + 2;
  if (wordDoc.length < lwOffset + 4) throw new Error("doc97_fib_too_short");
  const cslw = u16(wordDoc, 0x22 + csw * 2);
  const lw: number[] = [];
  for (let i = 0; i < cslw; i += 1) lw.push(u32(wordDoc, lwOffset + i * 4));
  const cbRgFcLcbOffset = lwOffset + cslw * 4;
  if (wordDoc.length < cbRgFcLcbOffset + 2) throw new Error("doc97_fib_too_short");
  const cbRgFcLcb = u16(wordDoc, cbRgFcLcbOffset);
  const fcLcbOffset = cbRgFcLcbOffset + 2;
  if (cbRgFcLcb <= FC_LCB_CLX) throw new Error("doc97_fib_layout_unsupported");
  const fibEnd = fcLcbOffset + cbRgFcLcb * 8;
  if (wordDoc.length < fibEnd) throw new Error("doc97_fib_layout_unsupported");
  const fcClx = u32(wordDoc, fcLcbOffset + FC_LCB_CLX * 8);
  const lcbClx = u32(wordDoc, fcLcbOffset + FC_LCB_CLX * 8 + 4);
  if (fcClx + lcbClx > tableStreamLen) {
    throw new Error("doc97_fib_layout_unsupported");
  }
  return {
    flags,
    encrypted: (flags & FLAG_ENC) !== 0,
    fcMin,
    fcMac,
    lwOffset,
    lw,
    cbRgFcLcb,
    fcLcbOffset,
    fcClx,
    lcbClx,
  };
}

// ─── CLX / piece table ───────────────────────────────────────────────────────

export interface Piece {
  /** Character range over the document CP domain. */
  cpStart: number;
  cpEnd: number;
  compressed: boolean;
  /** Byte offset of the piece text inside the WordDocument stream. */
  byteOffset: number;
  /** Raw fc field (kept for the CLX re-emission flags/prm preservation). */
  flags: number;
  prm: number;
  byteLen: number;
}

export interface ClxParse {
  /** Prc bytes preceding the Pcdt (byte-exact through the rebuild). */
  prcs: Uint8Array;
  pcdtOffset: number;
  pcdtLen: number;
  pieces: Piece[];
  cpTotal: number;
}

/** Parse the CLX: a sequence of Prc (clxt=0x01) then the Pcdt (clxt=0x02,
 *  4-byte lcb per the MS-DOC spec) carrying the PlcPcd piece table. */
export function parseClx(table: Uint8Array, fcClx: number, lcbClx: number): ClxParse {
  const end = fcClx + lcbClx;
  if (lcbClx < 5 || end > table.length) throw new Error("doc97_clx_unparsable");
  let p = fcClx;
  while (p < end) {
    const clxt = table[p]!;
    if (clxt === 0x01) {
      if (p + 3 > end) throw new Error("doc97_clx_unparsable");
      p += 3 + u16(table, p + 1);
      continue;
    }
    if (clxt === 0x02) {
      if (p + 5 > end) throw new Error("doc97_clx_unparsable");
      const lcb = u32(table, p + 1);
      const plcStart = p + 5;
      if (plcStart + lcb !== end) throw new Error("doc97_clx_unparsable");
      if (lcb < 16 || (lcb - 4) % 12 !== 0) throw new Error("doc97_clx_unparsable");
      const n = (lcb - 4) / 12;
      const pieces: Piece[] = [];
      let cpTotal = 0;
      for (let k = 0; k < n; k += 1) {
        const cpStart = u32(table, plcStart + k * 4);
        const cpEnd = u32(table, plcStart + (k + 1) * 4);
        const pcdOffset = plcStart + (n + 1) * 4 + k * 8;
        const flags = u16(table, pcdOffset);
        const fcRaw = u32(table, pcdOffset + 2);
        const prm = u16(table, pcdOffset + 6);
        const compressed = (fcRaw & 0x40000000) !== 0;
        const byteOffset = compressed
          ? (fcRaw & 0x3fffffff) >> 1
          : fcRaw & 0x3fffffff;
        const cpCount = cpEnd - cpStart;
        if (cpCount < 0 || cpStart !== cpTotal) throw new Error("doc97_clx_cp_gap");
        pieces.push({
          cpStart,
          cpEnd,
          compressed,
          byteOffset,
          flags,
          prm,
          byteLen: cpCount * (compressed ? 1 : 2),
        });
        cpTotal = cpEnd;
      }
      return {
        prcs: table.subarray(fcClx, p),
        pcdtOffset: p,
        pcdtLen: end - p,
        pieces,
        cpTotal,
      };
    }
    throw new Error(`doc97_clx_bad_entry:0x${clxt.toString(16)}`);
  }
  throw new Error("doc97_clx_unparsable");
}

// ─── extraction ──────────────────────────────────────────────────────────────

export interface DocText {
  /** Main document domain text (CP < ccpText), pieces concatenated. */
  text: string;
  /** CP counts beyond the main domain (footnotes/headers/etc.) preserved
   *  byte-exact by the writeback; not extracted into `text`. */
  cpBeyondMain: number;
}

export function extractDocText(
  wordDoc: Uint8Array,
  clx: ClxParse,
  ccpText: number,
): DocText {
  const parts: string[] = [];
  let cpBeyond = 0;
  for (const piece of clx.pieces) {
    const takeEnd = Math.min(piece.cpEnd, ccpText);
    const takeStart = Math.min(piece.cpStart, ccpText);
    if (piece.cpStart >= ccpText) {
      cpBeyond += piece.cpEnd - piece.cpStart;
      continue;
    }
    const count = takeEnd - takeStart;
    const bytes = wordDoc.subarray(piece.byteOffset, piece.byteOffset + count * (piece.compressed ? 1 : 2));
    if (bytes.length < count * (piece.compressed ? 1 : 2)) {
      throw new Error("doc97_piece_out_of_range");
    }
    parts.push(piece.compressed ? cp1252Decode(bytes) : Buffer.from(bytes).toString("utf16le"));
    if (piece.cpEnd > ccpText) cpBeyond += piece.cpEnd - ccpText;
  }
  return { text: parts.join(""), cpBeyondMain: cpBeyond };
}

// ─── structure gate (writeback safety) ───────────────────────────────────────

/** Every FIB fc/lcb pair except the CLX must resolve inside the table stream;
 *  anything else means WordDocument-stream-resident structures (FKP
 *  character/paragraph formatting tables and friends) whose text FCs would
 *  dangle after a text-region rebuild — refuse instead of breaking them. */
function assertWritebackSafe(
  wordDoc: Uint8Array,
  fib: FibLayout,
  tableLen: number,
): void {
  for (let i = 0; i < fib.cbRgFcLcb; i += 1) {
    if (i === FC_LCB_CLX) continue;
    const fc = u32(wordDoc, fib.fcLcbOffset + i * 8);
    const lcb = u32(wordDoc, fib.fcLcbOffset + i * 8 + 4);
    if (lcb === 0) continue;
    if (fc + lcb <= tableLen) continue; // table-stream resident — safe
    if (fc + lcb <= wordDoc.length) {
      throw new Error("doc97_worddoc_structure_present");
    }
    throw new Error("doc97_structure_unsupported");
  }
}

// ─── receipts ────────────────────────────────────────────────────────────────

export interface Doc97WritebackReceipt {
  strategy: "text_region_rebuild" | "unchanged";
  pieces: number;
  compressedPieces: number;
  ccpTextIn: number;
  ccpTextOut: number;
  cpBeyondMain: number;
  changesApplied: number;
  /** FIB fields patched (fcMac, ccpText, cbMac — fcMin never moves). */
  fibPatched: string[];
  structurePreserved: boolean;
  residualHits: number;
  coverage: string;
}

export interface ScrubDoc97Result {
  doc: Uint8Array;
  /** Sanitized document text (main CP domain). */
  text: string;
  writeback: Doc97WritebackReceipt;
  ledger: CodeLedger;
}

export interface ScrubDoc97Options {
  ledger?: CodeLedger;
  file?: string;
}

// ─── scrub + text-region rebuild ─────────────────────────────────────────────

export async function scrubDoc97Buffer(
  input: Uint8Array,
  engine: Doc97SpanSource,
  options: ScrubDoc97Options = {},
): Promise<ScrubDoc97Result> {
  const cfb = parseCfb(input);
  const wordDoc = rootStream(cfb.root, "WordDocument");
  if (wordDoc === null) throw new Error("doc97_stream_not_found");
  const fibPre = parseFib(wordDoc, Number.MAX_SAFE_INTEGER);
  if (fibPre.encrypted) throw new Error("doc97_encrypted_manual_review");
  const tblName = (fibPre.flags & FLAG_TBL) !== 0 ? "1Table" : "0Table";
  const table = rootStream(cfb.root, tblName, "1Table", "0Table");
  if (table === null) throw new Error("doc97_table_stream_not_found");
  const fib = parseFib(wordDoc, table.length);
  if (fib.lw.length <= CP_TEXT) throw new Error("doc97_fib_layout_unsupported");
  const ccpText = fib.lw[CP_TEXT]!;
  const clx = parseClx(table, fib.fcClx, fib.lcbClx);
  const doc = extractDocText(wordDoc, clx, ccpText);

  const ledger = options.ledger ?? new CodeLedger();
  const scrub = await engine.scrubText(doc.text, { ledger });
  const changes: TextChange[] = [];
  const surfaces: string[] = [];
  for (const span of scrub.receipt.spans) {
    if (span.action === "keep") continue;
    if (span.action === "code") {
      if (span.code === undefined) throw new Error("doc97_span_missing_code");
      changes.push({ start: span.start, end: span.end, replacement: span.code });
    } else {
      const surface = doc.text.slice(span.start, span.end);
      changes.push({
        start: span.start,
        end: span.end,
        replacement: renderMask(span.action, span.type, surface),
      });
    }
    surfaces.push(doc.text.slice(span.start, span.end));
  }

  if (changes.length === 0) {
    return {
      doc: input,
      text: doc.text,
      writeback: {
        strategy: "unchanged",
        pieces: clx.pieces.length,
        compressedPieces: clx.pieces.filter((p) => p.compressed).length,
        ccpTextIn: ccpText,
        ccpTextOut: ccpText,
        cpBeyondMain: doc.cpBeyondMain,
        changesApplied: 0,
        fibPatched: [],
        structurePreserved: true,
        residualHits: 0,
        coverage:
          "no detected surfaces in the document text; container passed through byte-exact",
      },
      ledger,
    };
  }

  // Writeback safety gate: no WordDocument-resident structures may exist.
  assertWritebackSafe(wordDoc, fib, table.length);

  // New layout: every piece re-emitted as uncompressed UTF-16, sequential
  // from fcMin. Beyond-main-domain text (footnotes/headers/etc.) keeps its
  // original characters; a piece straddling the main-domain boundary keeps
  // its sanitized head and its original tail.
  interface PiecePlan {
    newFullText: string;
    /** Characters of this piece belonging to the main document domain. */
    newMainLen: number;
  }
  const plans: PiecePlan[] = [];
  {
    let docCursor = 0; // position in the concatenated main text
    for (const piece of clx.pieces) {
      if (piece.cpStart >= ccpText) {
        const bytes = wordDoc.subarray(piece.byteOffset, piece.byteOffset + piece.byteLen);
        if (bytes.length < piece.byteLen) throw new Error("doc97_piece_out_of_range");
        const text = piece.compressed
          ? cp1252Decode(bytes)
          : Buffer.from(bytes).toString("utf16le");
        plans.push({ newFullText: text, newMainLen: 0 });
        continue;
      }
      const mainCount = Math.min(piece.cpEnd, ccpText) - piece.cpStart;
      const sliceStart = docCursor;
      const sliceEnd = sliceStart + mainCount;
      const slice = doc.text.slice(sliceStart, sliceEnd);
      // Straddling changes (a surface crossing the piece boundary — possible
      // in genuinely edited documents): the replacement rides the piece that
      // contains the change's start; continuation fragments in later pieces
      // clip to deletions, so the joined text still equals scrub.text exactly.
      const inSlice = changes
        .filter((c) => c.start < sliceEnd && c.end > sliceStart)
        .map((c) => ({
          start: Math.max(0, c.start - sliceStart),
          end: Math.min(sliceEnd - sliceStart, c.end - sliceStart),
          replacement: c.start >= sliceStart ? c.replacement : "",
        }));
      const mainText = inSlice.length > 0 ? spliceChanges(slice, inSlice) : slice;
      docCursor = sliceEnd;
      let full = mainText;
      if (piece.cpEnd > ccpText) {
        const tailCount = piece.cpEnd - ccpText;
        const width = piece.compressed ? 1 : 2;
        const tailBytes = wordDoc.subarray(
          piece.byteOffset + mainCount * width,
          piece.byteOffset + piece.byteLen,
        );
        const tail = piece.compressed
          ? cp1252Decode(tailBytes)
          : Buffer.from(tailBytes).toString("utf16le");
        if (tail.length !== tailCount) throw new Error("doc97_piece_out_of_range");
        full = mainText + tail;
      }
      plans.push({ newFullText: full, newMainLen: mainText.length });
    }
  }
  const newTexts = plans.map((p) => p.newFullText);
  const newPieceCpLens = plans.map((p) => p.newFullText.length);
  const newPieceByteLens = newPieceCpLens.map((l) => l * 2);
  const ccpTextOut = plans.reduce((a, p) => a + p.newMainLen, 0);
  const cpBeyondOut = plans.reduce((a, p) => a + (p.newFullText.length - p.newMainLen), 0);
  if (cpBeyondOut !== doc.cpBeyondMain) throw new Error("doc97_cp_domain_drift");

  const outWordDoc = rebuildWordDocument(wordDoc, fib, clx, newTexts, ccpTextOut);
  const outTable = rebuildTable(table, fib.fcMin, clx, newPieceCpLens, newPieceByteLens);

  // Verify before handing the output on.
  const outFib = parseFib(outWordDoc, outTable.length);
  const outClx = parseClx(outTable, outFib.fcClx, outFib.lcbClx);
  const outExtract = extractDocText(outWordDoc, outClx, outFib.lw[CP_TEXT]!);
  if (outExtract.text !== scrub.text) {
    throw new Error("doc97_verify_text_roundtrip");
  }
  if (outFib.fcMin !== fib.fcMin) throw new Error("doc97_verify_fcmin_moved");
  // Byte identity outside the rebuilt regions.
  const fibEnd = fib.fcLcbOffset + fib.cbRgFcLcb * 8;
  if (!bytesEqual(wordDoc.subarray(fibEnd, fib.fcMin), outWordDoc.subarray(fibEnd, fib.fcMin))) {
    throw new Error("doc97_verify_prefix_altered");
  }
  if (!bytesEqual(wordDoc.subarray(fib.fcMac), outWordDoc.subarray(outFib.fcMac))) {
    throw new Error("doc97_verify_suffix_altered");
  }
  if (
    !bytesEqual(
      table.subarray(0, fib.fcClx),
      outTable.subarray(0, outFib.fcClx),
    ) ||
    !bytesEqual(
      table.subarray(fib.fcClx + fib.lcbClx),
      outTable.subarray(outFib.fcClx + outFib.lcbClx),
    )
  ) {
    throw new Error("doc97_verify_table_altered");
  }

  const outText = outExtract.text;
  let residualHits = 0;
  for (const surface of surfaces) {
    if (surface.length > 0 && outText.includes(surface)) residualHits += 1;
  }

  let outRoot: CfbNode = cfb.root;
  outRoot = replaceStreamNode(outRoot, wordDoc, outWordDoc);
  outRoot = replaceStreamNode(outRoot, table, outTable);
  const docOut = writeCfb(outRoot);
  const reparsed = parseCfb(docOut);
  const wdCheck = rootStream(reparsed.root, "WordDocument");
  const tblCheck = rootStream(reparsed.root, tblName, "1Table", "0Table");
  if (wdCheck === null || !bytesEqual(wdCheck, outWordDoc)) {
    throw new Error("doc97_container_roundtrip_failed");
  }
  if (tblCheck === null || !bytesEqual(tblCheck, outTable)) {
    throw new Error("doc97_container_roundtrip_failed");
  }

  return {
    doc: docOut,
    text: outText,
    writeback: {
      strategy: "text_region_rebuild",
      pieces: clx.pieces.length,
      compressedPieces: clx.pieces.filter((p) => p.compressed).length,
      ccpTextIn: ccpText,
      ccpTextOut: outFib.lw[CP_TEXT]!,
      cpBeyondMain: doc.cpBeyondMain,
      changesApplied: changes.length,
      fibPatched: ["fcMac", "ccpText", "cbMac"],
      structurePreserved: true,
      residualHits,
      coverage:
        "document text via the CLX piece table (main CP domain); text region rebuilt, FIB fcMac/ccpText/cbMac patched, CLX patched in place at original size; WordDocument-resident formatting structures (FKP family) refused by named fail-closed gate",
    },
    ledger,
  };
}

function rebuildWordDocument(
  wordDoc: Uint8Array,
  fib: FibLayout,
  clx: ClxParse,
  newTexts: readonly string[],
  ccpTextOut: number,
): Uint8Array {
  // Pieces must tile [fcMin, fcMac].
  const minOff = Math.min(...clx.pieces.map((p) => p.byteOffset));
  const maxEnd = Math.max(...clx.pieces.map((p) => p.byteOffset + p.byteLen));
  if (minOff !== fib.fcMin || maxEnd !== fib.fcMac) {
    throw new Error("doc97_piece_region_mismatch");
  }
  const textBytes = Buffer.from(newTexts.join(""), "utf16le");
  const newFcMac = fib.fcMin + textBytes.length;
  const out = new Uint8Array(fib.fcMin + textBytes.length + (wordDoc.length - fib.fcMac));
  out.set(wordDoc.subarray(0, fib.fcMin), 0);
  out.set(textBytes, fib.fcMin);
  out.set(wordDoc.subarray(fib.fcMac), fib.fcMin + textBytes.length);
  // FIB patches: fcMac, ccpText, cbMac.
  w32(out, 0x1c, newFcMac);
  w32(out, fib.lwOffset + CP_TEXT * 4, ccpTextOut);
  w32(out, fib.lwOffset + LW_CB_MAC * 4, out.length);
  return out;
}

function rebuildTable(
  table: Uint8Array,
  fcMin: number,
  clx: ClxParse,
  newPieceCpLens: readonly number[],
  newPieceByteLens: readonly number[],
): Uint8Array {
  const n = clx.pieces.length;
  const plcLen = (n + 1) * 4 + n * 8;
  const newPcdt = new Uint8Array(5 + plcLen);
  newPcdt[0] = 0x02;
  w32(newPcdt, 1, plcLen);
  let cp = 0;
  for (let k = 0; k < n; k += 1) {
    w32(newPcdt, 5 + k * 4, cp);
    cp += newPieceCpLens[k]!;
  }
  w32(newPcdt, 5 + n * 4, cp);
  let byteCursor = fcMin; // piece fc values are absolute WordDocument offsets
  for (let k = 0; k < n; k += 1) {
    const o = 5 + (n + 1) * 4 + k * 8;
    w16(newPcdt, o, clx.pieces[k]!.flags);
    w32(newPcdt, o + 2, byteCursor);
    w16(newPcdt, o + 6, clx.pieces[k]!.prm);
    byteCursor += newPieceByteLens[k]!;
  }
  if (newPcdt.length !== clx.pcdtLen) throw new Error("doc97_clx_resize");
  const out = new Uint8Array(table.length);
  out.set(table.subarray(0, clx.pcdtOffset), 0);
  out.set(newPcdt, clx.pcdtOffset);
  out.set(
    table.subarray(clx.pcdtOffset + clx.pcdtLen),
    clx.pcdtOffset + newPcdt.length,
  );
  return out;
}

function replaceStreamNode(root: CfbNode, target: Uint8Array, data: Uint8Array): CfbNode {
  if (root.kind === "stream" && root.data === target) {
    return { ...root, data };
  }
  if (root.children) {
    return { ...root, children: root.children.map((c) => replaceStreamNode(c, target, data)) };
  }
  return root;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
