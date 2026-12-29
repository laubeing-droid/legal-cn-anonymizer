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
//   - character/paragraph FKP coordinates and BTE page numbers relocate with
//     the text; section CP/SEPX references relocate as well. Page alignment
//     is preserved by whole-page growth and zero padding after shorter text.
//     Other table structures retain their bytes; their semantic coverage must
//     be validated separately before a production delivery claim.
//   - encrypted documents (FIB fEncrypted) are a named error straight to
//     human review — there is no password handling here by construction.
//   - compressed pieces are Windows-1252 bytes (the ANSI piece encoding);
//     a sanitized piece that no longer fits cp1252 is re-emitted as an
//     uncompressed UTF-16 piece (piece count and CP domain stay stable).

import { Buffer } from "node:buffer";

import { parseCfb, rootStream, writeCfb, type CfbNode } from "./cfb.ts";
import { physicalEdits } from "./gaps.ts";
import { countSurfaceResiduals, outputEditsFromSpans, renderMask, spliceChanges, type OutputEdit, type TextChange } from "./text.ts";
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

/** Validate FIB table ranges; BTE/FKP structures are parsed and relocated
 * separately rather than assuming a table-resident pointer makes them safe. */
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
  storiesProcessed?: {main:number;footnote:number;header:number;annotation:number;endnote:number;textbox:number;headerTextbox:number};
  cpBeyondMain: number;
  unprocessedStoryChars: number;
  changesApplied: number;
  /** FIB fields patched (fcMac, ccpText, cbMac — fcMin never moves). */
  fibPatched: string[];
  structurePreserved: boolean;
  formattingRelocated?: { characterPages:number; paragraphPages:number; sectionRanges:number; suffixShift:number };
  residualHits: number;
  coverage: string;
  metadataRemoved: {propertyStreams:number;strings:number;commentInitials:number;bookmarkNames:number};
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
  assertWritebackSafe(wordDoc, fib, table.length);
  const metadata=sanitizeDocMetadata(cfb.root,wordDoc,table,fib,tblName);
  if (fib.lw.length <= CP_TEXT) throw new Error("doc97_fib_layout_unsupported");
  const mainChars=fib.lw[CP_TEXT]!;
  const clx=parseClx(table,fib.fcClx,fib.lcbClx);
  const storyIndexes=[CP_TEXT,CP_FTN,CP_HDD,CP_MCR,CP_ATN,CP_EDN,CP_TXBX,CP_HDR_TXBX];
  const storyLengths=storyIndexes.map(index=>fib.lw[index]??0),storyStarts:number[]=[];
  let ccpText=0;for(const count of storyLengths){storyStarts.push(ccpText);ccpText+=count;}
  if(storyLengths[3]!==0)throw new Error("doc97_macro_story_unsupported");
  if(ccpText>clx.cpTotal)throw new Error("doc97_story_length_out_of_range");
  const doc=extractDocText(wordDoc,clx,ccpText);
  if(doc.cpBeyondMain>0){
    const all=extractDocText(wordDoc,clx,ccpText+doc.cpBeyondMain);
    if(doc.cpBeyondMain!==1||all.text.charCodeAt(ccpText)!==13)throw new Error("doc97_unmapped_story_cp");
  }
  const ledger=options.ledger??new CodeLedger(),changes:TextChange[]=[],edits:OutputEdit[]=[],fragmentOfStory:number[]=[],newStoryLengths:number[]=[],sanitizedStories:string[]=[];
  for(let index=0;index<storyIndexes.length;index++){
    const start=storyStarts[index]!,length=storyLengths[index]!;
    if(length===0){newStoryLengths.push(0);sanitizedStories.push("");fragmentOfStory.push(-1);continue;}
    fragmentOfStory.push(fragmentOfStory.filter((ordinal)=>ordinal>=0).length);
    const original=doc.text.slice(start,start+length),result=await engine.scrubText(original,{ledger});
    newStoryLengths.push(result.text.length);sanitizedStories.push(result.text);
    for(const span of result.receipt.spans){if(span.action==="keep")continue;const surface=original.slice(span.start,span.end);let replacement:string;if(span.action==="code"){if(span.code===undefined)throw new Error("doc97_span_missing_code");replacement=span.code;}else replacement=renderMask(span.action,span.type,surface);changes.push(...physicalEdits(start+span.start,surface,replacement));}
    // 票44: every dispositioned range of the story joins the edit map (kept
    // homographs included), so the leftover count is per occurrence.
    for(const edit of outputEditsFromSpans(original,result.receipt.spans))edits.push({...edit,start:start+edit.start,end:start+edit.end});
  }
  const scrub={text:sanitizedStories.join("")};
  const storiesProcessed={main:storyLengths[0]!,footnote:storyLengths[1]!,header:storyLengths[2]!,annotation:storyLengths[4]!,endnote:storyLengths[5]!,textbox:storyLengths[6]!,headerTextbox:storyLengths[7]!};

  if (changes.length === 0) {
    return {
      doc: metadata.changed ? writeCfb(replaceStreamNode(metadata.root,table,metadata.table)) : input,
      text: doc.text,
      writeback: {
        strategy: "unchanged",
        pieces: clx.pieces.length,
        compressedPieces: clx.pieces.filter((p) => p.compressed).length,
        ccpTextIn: mainChars,
        ccpTextOut: mainChars,
        storiesProcessed,
        cpBeyondMain: ccpText-mainChars,
        unprocessedStoryChars: 0,
        changesApplied: 0,
        fibPatched: [],
        structurePreserved: true,
        residualHits: 0,
        metadataRemoved: metadata.receipt,
        coverage:
          "document stories scanned; identity metadata removed where present",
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

  const outWordDoc = rebuildWordDocument(wordDoc, fib, clx, newTexts, newStoryLengths[0]!);
  for(let index=1;index<storyIndexes.length;index++)w32(outWordDoc,fib.lwOffset+storyIndexes[index]!*4,newStoryLengths[index]!);
  const outTable = rebuildTable(metadata.table, fib.fcMin, clx, newPieceCpLens, newPieceByteLens);
  const relocated = relocateFormatting(wordDoc, outWordDoc, table, outTable, fib, clx, changes, storyStarts);

  // Verify before handing the output on.
  const outFib = parseFib(outWordDoc, outTable.length);
  const outClx = parseClx(outTable, outFib.fcClx, outFib.lcbClx);
  const outExtract = extractDocText(outWordDoc, outClx, newStoryLengths.reduce((a,b)=>a+b,0));
  if (outExtract.text !== scrub.text) {
    throw new Error("doc97_verify_text_roundtrip");
  }
  if (outFib.fcMin !== fib.fcMin) throw new Error("doc97_verify_fcmin_moved");
  // Byte identity outside the rebuilt regions.
  const fibEnd = fib.fcLcbOffset + fib.cbRgFcLcb * 8;
  if (!bytesEqual(wordDoc.subarray(fibEnd, fib.fcMin), outWordDoc.subarray(fibEnd, fib.fcMin))) {
    throw new Error("doc97_verify_prefix_altered");
  }
  for(let p=fib.fcMac;p<wordDoc.length;p++){if(!relocated.word.has(p+relocated.shift) && wordDoc[p]!==outWordDoc[p+relocated.shift])throw new Error("doc97_verify_suffix_altered");}
  for(let p=0;p<table.length;p++){if(p>=fib.fcClx&&p<fib.fcClx+fib.lcbClx)continue;if(!relocated.table.has(p)&&!metadata.touched.has(p)&&table[p]!==outTable[p])throw new Error("doc97_verify_table_altered");}

  const outText = outExtract.text;
  // 票44: the same occurrence-aware counter as the DOCX writer — a kept
  // homograph or a rendering this run wrote is not a leftover; an
  // undispositioned occurrence (beyond-main-domain text keeps its characters)
  // still counts. Leftover offsets are mapped back to the reviewed story.
  const residuals = countSurfaceResiduals(doc.text, edits, outText);
  const residualRanges = residuals.ranges.flatMap((range) => {
    const story = storyIndexes.findIndex((_, i) => fragmentOfStory[i]! >= 0 && range.start >= storyStarts[i]! && range.start < storyStarts[i]! + storyLengths[i]!);
    return story < 0 ? [] : [{ fragment: fragmentOfStory[story]!, start: range.start - storyStarts[story]!, end: range.end - storyStarts[story]! }];
  });

  let outRoot: CfbNode = metadata.root;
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
      ccpTextIn: mainChars,
      ccpTextOut: outFib.lw[CP_TEXT]!,
      storiesProcessed,
      cpBeyondMain: ccpText-mainChars,
      unprocessedStoryChars: 0,
      changesApplied: changes.length,
      fibPatched: ["fcMac", "ccpText", "ccpFtn", "ccpHdd", "ccpAtn", "ccpEdn", "ccpTxbx", "ccpHdrTxbx", "cbMac"],
      structurePreserved: true,
      formattingRelocated: {characterPages:relocated.characterPages,paragraphPages:relocated.paragraphPages,sectionRanges:relocated.sectionRanges,suffixShift:relocated.shift},
      residualHits: residuals.hits,
      ...(residualRanges.length > 0 ? { residualRanges } : {}),
      metadataRemoved: metadata.receipt,
      coverage:
        "document stories via the CLX piece table; text region rebuilt, FIB fcMac/ccpText/cbMac patched, CLX patched in place at original size; character/paragraph FKP FCs and BTE page numbers relocated; section CPs/SEPX offsets relocated; other table structures retained byte-exact",
    },
    ledger,
  };
}

/** Identity-only strings retain their allocated sizes and indexes. Nothing
 * opaque is accepted as an already-sanitized document payload. */
function sanitizeDocMetadata(root:CfbNode,word:Uint8Array,table:Uint8Array,fib:FibLayout,tblName:string){
 const out=table.slice(),touched=new Set<number>(),receipt={propertyStreams:0,strings:0,commentInitials:0,bookmarkNames:0};
 // Allow table (票31 裁并表): 60/73/74 are position-independent table-resident
 // items retained byte-exact (verified byte-by-byte outside the rebuilt CLX,
 // relocated PLC/FKP ranges and the cleaning touches below); 72/91 pass the
 // gate only to join the Sttb cleaning loop, which still fails closed on a
 // malformed table.
 const allowed=new Set([0,1,2,3,4,5,6,11,12,13,15,16,17,18,19,21,22,23,24,30,31,32,33,36,37,40,41,42,43,46,47,48,50,51,56,57,58,59,60,71,72,73,74,75,76,91,112,113]);
 for(let pair=0;pair<fib.cbRgFcLcb;pair++)if(u32(word,fib.fcLcbOffset+pair*8+4)>0&&!allowed.has(pair))throw new Error("legacy_doc_feature_unsupported:"+pair);
 const children=(root.children??[]).filter(node=>{
  if(node.kind!=="stream")throw new Error("doc97_embedded_storage_manual_review");
  if(node.name==="\u0005SummaryInformation"||node.name==="\u0005DocumentSummaryInformation"||node.name.endsWith("CustomData")){receipt.propertyStreams++;return false;}
  if(node.name==="Data"){if(node.data?.length)throw new Error("doc97_binary_payload_manual_review");return true;}
  if(node.name!=="WordDocument"&&node.name!==tblName)throw new Error("doc97_unknown_stream_manual_review");
  return true;
 });
 const range=(pair:number):[number,number]=>pair<fib.cbRgFcLcb?[u32(word,fib.fcLcbOffset+pair*8),u32(word,fib.fcLcbOffset+pair*8+4)]:[0,0];
 if(range(21)[1]&&[16,17,18,19,48,57,59].some(pair=>range(pair)[1]>0))throw new Error("doc97_bookmark_field_reference_manual_review");
 const mark=(a:number,b:number)=>{for(let p=a;p<b;p++)touched.add(p);};
 // 72 (external file names) and 91 join the identity-string cleaning loop
 // (票31 裁并表 ②): same-length filler keeps every offset and the Sttb size
 // stable; malformed tables fail closed below.
 for(const pair of [21,32,51,71,72,91]){
  const [at,size]=range(pair);if(!size)continue;
  if(size<6||u16(table,at)!==0xffff||u16(table,at+4)!==0)throw new Error("doc97_metadata_sttb_invalid:"+pair);
  const count=u16(table,at+2);let p=at+6;
  for(let i=0;i<count;i++){
   if(p+2>at+size)throw new Error("doc97_metadata_sttb_invalid:"+pair);const len=u16(table,p);p+=2;
   if(p+len*2>at+size)throw new Error("doc97_metadata_sttb_invalid:"+pair);
   if(len){
    if(pair===51&&i===0){if(Buffer.from(table.subarray(p,p+len*2)).toString("utf16le")!=="Unknown")throw new Error("doc97_revision_author_table_invalid");}
    else{let text:string;if(pair===21){if(len>40||i>0x3ffb)throw new Error("doc97_bookmark_name_invalid");const hidden=u16(table,p)===95;text=hidden&&len>1?"_"+String.fromCharCode(0x4e00+i)+"_".repeat(len-2):hidden?"_":String.fromCharCode(0x4e00+i)+"_".repeat(len-1);receipt.bookmarkNames++;}else{text=(pair===32||pair===72||pair===91?" ":"R").repeat(len);receipt.strings++;}out.set(Buffer.from(text,"utf16le"),p);mark(p,p+len*2);}
   }
   p+=len*2;
  }
  if(p!==at+size)throw new Error("doc97_metadata_sttb_trailing:"+pair);
 }
 const [owners,ownersSize]=range(36);let cursor=owners;
 while(cursor<owners+ownersSize){if(cursor+2>owners+ownersSize)throw new Error("doc97_comment_owner_invalid");const count=u16(table,cursor);cursor+=2;if(count<1||count>=56||cursor+count*2>owners+ownersSize)throw new Error("doc97_comment_owner_invalid");out.set(Buffer.from("R".repeat(count),"utf16le"),cursor);mark(cursor,cursor+count*2);receipt.strings++;cursor+=count*2;}
 const [comments,commentsSize]=range(4);
 if(commentsSize){if(commentsSize<4||(commentsSize-4)%34!==0)throw new Error("doc97_comment_reference_invalid");const count=(commentsSize-4)/34;for(let i=0;i<count;i++){const at=comments+(count+1)*4+i*30;if(u16(table,at)>9)throw new Error("doc97_comment_initials_invalid");out.fill(0,at,at+20);w16(out,at,1);w16(out,at+2,82);mark(at,at+20);receipt.commentInitials++;}}
 // Drawing containers may contain text-box geometry, but picture blips and
 // embedded image stores require their own visual redaction path.
 const [drawings,drawingsSize]=range(50);
 const inspectArt=(start:number,end:number,depth:number):void=>{if(depth>32)throw new Error("doc97_drawing_depth");let p=start;while(p<end){if(p+8>end)throw new Error("doc97_drawing_record_invalid");const type=u16(table,p+2),size=u32(table,p+4),next=p+8+size;if(next>end)throw new Error("doc97_drawing_record_invalid");if((type===0xf001&&size>0)||type===0xf007||(type>=0xf018&&type<=0xf02a))throw new Error("doc97_picture_manual_review");if((u16(table,p)&15)===15)inspectArt(p+8,next,depth+1);p=next;}};
 if(drawingsSize){
  const end=drawings+drawingsSize,groupEnd=drawings+8+u32(table,drawings+4);
  if(drawingsSize<8||u16(table,drawings+2)!==0xf000||groupEnd>end)throw new Error("doc97_drawing_group_invalid");
  inspectArt(drawings,groupEnd,0);let at=groupEnd;
  while(at<end){if(table[at]!>1||at+9>end)throw new Error("doc97_drawing_label_invalid");at++;const next=at+8+u32(table,at+4);if(u16(table,at+2)!==0xf002||next>end)throw new Error("doc97_drawing_group_invalid");inspectArt(at,next,0);at=next;}
 }
 return{root:{...root,children},table:out,touched,receipt,changed:receipt.propertyStreams>0||touched.size>0};
}

/** BTE page numbers stay 512-aligned; only CP/FC coordinates are relocated.
 * Property payloads and unrelated bytes retain their original representation. */
function relocateFormatting(original:Uint8Array,out:Uint8Array,table:Uint8Array,outTable:Uint8Array,fib:FibLayout,clx:ClxParse,changes:TextChange[],storyStarts:number[]):{word:Set<number>;table:Set<number>;shift:number;characterPages:number;paragraphPages:number;sectionRanges:number}{
 const wordChanges=new Set<number>(),tableChanges=new Set<number>(),shift=out.length-original.length;
 let characterPages=0,paragraphPages=0,sectionRanges=0;
 const cp=(position:number):number=>{let delta=0;for(const change of changes){if(position>=change.end)delta+=change.replacement.length-(change.end-change.start);else if(position>change.start)return change.start+delta;else break;}return position+delta;};
 const fc=(position:number):number=>{for(const piece of clx.pieces){if(position>=piece.byteOffset&&position<=piece.byteOffset+piece.byteLen){const oldCp=piece.cpStart+(position-piece.byteOffset)/(piece.compressed?1:2);if(!Number.isInteger(oldCp))throw new Error("doc97_fkp_character_boundary");return fib.fcMin+cp(oldCp)*2;}}throw new Error("doc97_fkp_fc_out_of_range");};
 const put=(bytes:Uint8Array,offset:number,value:number,allowed:Set<number>)=>{w32(bytes,offset,value);for(let j=0;j<4;j++)allowed.add(offset+j);};
 for(const pair of [12,13]){
  if(pair>=fib.cbRgFcLcb)continue;const entry=fib.fcLcbOffset+pair*8,start=u32(original,entry),length=u32(original,entry+4);if(length===0)continue;
  if(length<4||(length-4)%8!==0||start+length>table.length)throw new Error("doc97_bte_invalid");const pages=(length-4)/8;if(pair===12)characterPages=pages;else paragraphPages=pages;
  for(let i=0;i<=pages;i++)put(outTable,start+i*4,fc(u32(table,start+i*4)),tableChanges);
  for(let i=0;i<pages;i++){
   const bte=start+(pages+1)*4+i*4,pn=u32(table,bte)&0x3fffff,oldPage=pn*512,newPage=oldPage+shift;
   if(oldPage<fib.fcMac||oldPage+512>original.length)throw new Error("doc97_fkp_page_out_of_range");
   put(outTable,bte,pn+shift/512,tableChanges);
   const count=original[oldPage+511]!,propertyWidth=pair===12?1:13;
   if(count<1||(count+1)*4+count*propertyWidth>511)throw new Error("doc97_fkp_run_count");
   const runs:{start:number;end:number;property:Uint8Array}[]=[];
   for(let j=0;j<count;j++){
    const a=fc(u32(original,oldPage+j*4)),b=fc(u32(original,oldPage+(j+1)*4));if(b<a)throw new Error("doc97_fkp_nonmonotonic");
    const property=original.slice(oldPage+(count+1)*4+j*propertyWidth,oldPage+(count+1)*4+(j+1)*propertyWidth);
    const propertyOffset=property[0]!*2;
    if(propertyOffset){
      const headerEnd=(count+1)*4+count*propertyWidth;
      if(propertyOffset<headerEnd||propertyOffset>=511)throw new Error("doc97_fkp_property_offset");
      const size=original[oldPage+propertyOffset]!;
      const length=pair===12?1+size:size===0?2+2*original[oldPage+propertyOffset+1]!:2*size;
      if(propertyOffset+length>511)throw new Error("doc97_fkp_property_truncated");
    }
    if(b>a)runs.push({start:a,end:b,property});
   }
   if(runs.length===0)throw new Error("doc97_fkp_empty_after_edit");
   const headerLength=(count+1)*4+count*propertyWidth;for(let j=0;j<headerLength;j++){out[newPage+j]=0;wordChanges.add(newPage+j);}
   for(let j=0;j<runs.length;j++){put(out,newPage+j*4,runs[j]!.start,wordChanges);out.set(runs[j]!.property,newPage+(runs.length+1)*4+j*propertyWidth);}
   put(out,newPage+runs.length*4,runs.at(-1)!.end,wordChanges);out[newPage+511]=runs.length;wordChanges.add(newPage+511);
  }
 }
 // Section PLC: CP boundaries and SEPX offsets (the property bytes stay intact).
 const section=fib.fcLcbOffset+6*8,start=u32(original,section),length=u32(original,section+4);
 if(length){if(length<4||(length-4)%16!==0||start+length>table.length)throw new Error("doc97_section_plc_invalid");const n=(length-4)/16;sectionRanges=n;for(let i=0;i<=n;i++)put(outTable,start+i*4,cp(u32(table,start+i*4)),tableChanges);for(let i=0;i<n;i++){const at=start+(n+1)*4+i*12+2,oldFc=u32(table,at);if(oldFc!==0xffffffff){if(oldFc<fib.fcMac||oldFc>=original.length)throw new Error("doc97_sepx_out_of_range");put(outTable,at,oldFc+shift,tableChanges);}}}
 const plc=(pair:number,width:number,story:number):void=>{
  if(pair>=fib.cbRgFcLcb)return;const entry=fib.fcLcbOffset+pair*8,at=u32(original,entry),size=u32(original,entry+4);if(!size)return;
  if(size<4||(size-4)%(4+width)!==0||at+size>table.length)throw new Error("doc97_story_plc_invalid:"+pair);
  const n=(size-4)/(4+width),base=story<0?0:storyStarts[story]!;
  for(let i=0;i<=n;i++){const old=u32(table,at+i*4);if(old===0x7fffffff||old===0xffffffff)continue;put(outTable,at+i*4,cp(base+old)-cp(base),tableChanges);}
 };
 // Public MS-DOC PLC record widths; per-story coordinates stay relative.
 for(const [pair,width,story]of [[2,2,0],[3,0,1],[4,30,0],[5,0,4],[11,0,2],[16,2,0],[17,2,2],[18,2,1],[19,2,4],[22,4,-1],[23,0,-1],[40,26,0],[41,26,2],[42,4,-1],[43,0,-1],[46,2,0],[47,0,5],[48,2,5],[56,22,6],[57,2,6],[58,22,7],[59,2,7],[75,6,6],[76,6,7]])plc(pair!,width!,story!);
 return{word:wordChanges,table:tableChanges,shift,characterPages,paragraphPages,sectionRanges};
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
  const suffixShift = Math.ceil(Math.max(0,newFcMac-fib.fcMac)/512)*512;
  const out = new Uint8Array(wordDoc.length+suffixShift);
  out.set(wordDoc.subarray(0, fib.fcMin), 0);
  out.set(textBytes, fib.fcMin);
  out.set(wordDoc.subarray(fib.fcMac), fib.fcMac+suffixShift);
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
