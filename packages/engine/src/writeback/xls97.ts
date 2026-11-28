// Legacy Excel 97-2003 binary workbook (.xls, BIFF8) — direct binary read
// and record-level writeback (station 5, aggregated ledger rows B1/B6 note:
// the reference mechanism parses legacy formats itself, never via a document
// converter). TS self-implemented per the public MS-XLS record model.
//
// Pipeline shape (mirrors the xlsx module's dual-path contract, translated to
// the record world): parse CFB -> "Workbook"/"Book" stream -> BIFF record
// walk (globals + sheet substreams) -> per-string engine scrub under one
// workbook ledger (the same surface gets the same code in every sheet) ->
// stream re-emission with patched records -> verify (record-level structure
// diff + text round trip) -> container re-emitted with every other stream
// byte-exact.
//
// Scope honesty (V1):
//   - shared strings (SST) in a single record; SST split across CONTINUE
//     records fails closed (named); a rebuilt SST larger than the 8224-byte
//     record limit fails closed (named) — no CONTINUE synthesis.
//   - rich-text / extended strings in the SST are left untouched and counted
//     (the residual check then holds the delivery, like the xlsx fallback's
//     inline-strings-left honesty).
//   - BIFF8 only (BOF version 0x0600); encrypted workbooks (FilePass) are a
//     named error straight to human review — there is no password handling
//     here by construction, ever.
//   - EXTSST (the SST acceleration index) is dropped on writeback — a derived
//     index the application rebuilds, same standing as the xlsx calcChain.

import { Buffer } from "node:buffer";

import { parseCfb, rootStream, writeCfb, type CfbFile, type CfbNode } from "./cfb.ts";
import { renderMask, spliceChanges, type TextChange } from "./text.ts";
import { CodeLedger } from "../ledger/ledger.ts";
import type { WritebackSpan } from "./docx.ts";

// ─── engine seam (same shape as the xlsx module's) ───────────────────────────

export interface Xls97SpanSource {
  scrubText(
    text: string,
    options?: { ledger?: CodeLedger },
  ): Promise<{
    text: string;
    receipt: { spans: WritebackSpan[]; mode: string };
    ledger: CodeLedger;
  }>;
  /** Detection-only pass (no rendering, no ledger booking). Used for strings
   *  this module deliberately leaves untouched (rich/extended SST strings):
   *  their detected surfaces still count toward the residual check — never a
   *  silent pass on something the module refused to rewrite. */
  detectText?(text: string): Promise<{ spans: Array<{ start: number; end: number }> }>;
}

// ─── BIFF record model ───────────────────────────────────────────────────────

const BOF = 0x0809;
const EOF = 0x000a;
const CONTINUE = 0x003c;
const FILEPASS = 0x002f;
const BOUNDSHEET = 0x0085;
const SST = 0x00fc;
const LABELSST = 0x00fd;
const LABEL = 0x0204;
const FORMULA = 0x0006;
const FORMULA_STRING = 0x0207;
const EXTSST = 0x00ff;
const BIFF8_VERSION = 0x0600;
const DT_GLOBALS = 0x0005;
const RECORD_BODY_MAX = 8224;

interface RawRecord {
  id: number;
  body: Uint8Array;
  /** Offset of the record header inside the Workbook stream. */
  offset: number;
}

interface BiffWalk {
  records: RawRecord[];
  /** Records are walked as one byte stream; substream boundaries are the
   *  BOF offsets (globals BOF first, then one BOF per sheet). */
  bofOffsets: number[];
}

function walkRecords(stream: Uint8Array): BiffWalk {
  const records: RawRecord[] = [];
  const bofOffsets: number[] = [];
  let p = 0;
  while (p + 4 <= stream.length) {
    const id = stream[p]! | (stream[p + 1]! << 8);
    const len = stream[p + 2]! | (stream[p + 3]! << 8);
    if (p + 4 + len > stream.length) throw new Error("xls97_record_truncated");
    const body = stream.subarray(p + 4, p + 4 + len);
    if (id === BOF) bofOffsets.push(p);
    records.push({ id, body, offset: p });
    p += 4 + len;
  }
  if (p !== stream.length) throw new Error("xls97_record_truncated");
  return { records, bofOffsets };
}

const r16 = (b: Uint8Array, o: number): number => b[o]! | (b[o + 1]! << 8);
const r32 = (b: Uint8Array, o: number): number =>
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

// ─── string decoding (XLUnicodeRichExtendedString / XLUnicodeString) ─────────

interface SstString {
  text: string;
  /** Byte offset of this string inside the SST record body. */
  offset: number;
  /** Byte length of this string inside the record body. */
  byteLen: number;
  highByte: boolean;
  rich: boolean;
  ext: boolean;
}

function decodeSstString(body: Uint8Array, o: number): SstString {
  const cch = r16(body, o);
  const flags = body[o + 2]!;
  const highByte = (flags & 0x01) !== 0;
  const rich = (flags & 0x08) !== 0;
  const ext = (flags & 0x04) !== 0;
  let p = o + 3;
  let cRun = 0;
  let cbExtRst = 0;
  if (rich) {
    cRun = r16(body, p);
    p += 2;
  }
  if (ext) {
    cbExtRst = r32(body, p);
    p += 4;
  }
  const charBytes = cch * (highByte ? 2 : 1);
  const text = highByte
    ? Buffer.from(body.subarray(p, p + charBytes)).toString("utf16le")
    : latin1(body.subarray(p, p + charBytes));
  p += charBytes;
  if (rich) p += cRun * 4;
  if (ext) p += cbExtRst;
  if (p > body.length) throw new Error("xls97_sst_string_truncated");
  return { text, offset: o, byteLen: p - o, highByte, rich, ext };
}

function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]!);
  return out;
}

function hasHighByte(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0xff) return true;
  }
  return false;
}

/** Re-encode a (possibly sanitized) string in the SST form. The high-byte
 *  flag widens when the sanitized text needs UTF-16 — never narrows. */
function encodeSstString(text: string, wasHighByte: boolean): Uint8Array {
  const highByte = wasHighByte || hasHighByte(text);
  const out = new Uint8Array(3 + text.length * (highByte ? 2 : 1));
  w16(out, 0, text.length);
  out[2] = highByte ? 0x01 : 0x00;
  if (highByte) {
    out.set(Buffer.from(text, "utf16le"), 3);
  } else {
    for (let i = 0; i < text.length; i += 1) out[3 + i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

function decodeShortString(body: Uint8Array, o: number): { text: string; byteLen: number } {
  // ShortXLUnicodeString (BOUNDSHEET sheet names): 1-byte cch + 1-byte flags.
  const cch = body[o]!;
  const flags = body[o + 1]!;
  const charBytes = cch * ((flags & 0x01) !== 0 ? 2 : 1);
  const text = (flags & 0x01) !== 0
    ? Buffer.from(body.subarray(o + 2, o + 2 + charBytes)).toString("utf16le")
    : latin1(body.subarray(o + 2, o + 2 + charBytes));
  return { text, byteLen: 2 + charBytes };
}

function decodeXlUnicodeString(body: Uint8Array, o: number): { text: string; byteLen: number } {
  // XLUnicodeString (LABEL/STRING records): 2-byte cch + 1-byte flags.
  const cch = r16(body, o);
  const flags = body[o + 2]!;
  const charBytes = cch * ((flags & 0x01) !== 0 ? 2 : 1);
  const text = (flags & 0x01) !== 0
    ? Buffer.from(body.subarray(o + 3, o + 3 + charBytes)).toString("utf16le")
    : latin1(body.subarray(o + 3, o + 3 + charBytes));
  return { text, byteLen: 3 + charBytes };
}

function encodeXlUnicodeString(text: string): Uint8Array {
  // LABEL/STRING record string form: 2-byte cch + 1-byte flags + chars.
  const highByte = hasHighByte(text);
  const out = new Uint8Array(3 + text.length * (highByte ? 2 : 1));
  w16(out, 0, text.length);
  out[2] = highByte ? 0x01 : 0x00;
  if (highByte) {
    out.set(Buffer.from(text, "utf16le"), 3);
  } else {
    for (let i = 0; i < text.length; i += 1) out[3 + i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

// ─── parse globals ───────────────────────────────────────────────────────────

export interface BiffSheet {
  name: string;
  /** Original lbPlyPos (sheet BOF offset) in the input stream. */
  plyPos: number;
  /** Record id of the sheet BOF record in the walk (index into records). */
  visible: boolean;
}

export interface BiffGlobals {
  version: number;
  sheets: BiffSheet[];
  /** Original record indexes of the BOUNDSHEET records (sheet order). */
  boundsheetIndexes: number[];
  /** SST record (undefined when the workbook carries no shared strings). */
  sst?: { recordIndex: number; total: number; strings: SstString[] };
  hasFilePass: boolean;
  extsstCount: number;
}

export function parseBiffGlobals(stream: Uint8Array): BiffGlobals {
  const { records } = walkRecords(stream);
  const bof = records[0];
  if (bof === undefined || bof.id !== BOF) throw new Error("xls97_no_bof");
  const version = r16(bof.body, 0);
  if (version !== BIFF8_VERSION) throw new Error(`xls97_not_biff8:0x${version.toString(16)}`);
  const dt = r16(bof.body, 2);
  if (dt !== DT_GLOBALS) throw new Error(`xls97_not_globals:0x${dt.toString(16)}`);

  const globals: BiffGlobals = {
    version,
    sheets: [],
    boundsheetIndexes: [],
    hasFilePass: false,
    extsstCount: 0,
  };
  let sstRecordIndex = -1;
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]!;
    switch (rec.id) {
      case FILEPASS:
        globals.hasFilePass = true;
        break;
      case BOUNDSHEET: {
        const plyPos = r32(rec.body, 0);
        const grbit = r16(rec.body, 4);
        const shortStr = decodeShortString(rec.body, 6);
        globals.sheets.push({
          name: shortStr.text,
          plyPos,
          visible: (grbit & 0x0003) === 0,
        });
        globals.boundsheetIndexes.push(i);
        break;
      }
      case SST: {
        if (sstRecordIndex !== -1) throw new Error("xls97_multiple_sst");
        sstRecordIndex = i;
        const next = records[i + 1];
        if (next !== undefined && next.id === CONTINUE) {
          throw new Error("xls97_sst_continue_unsupported");
        }
        const total = r32(rec.body, 0);
        const unique = r32(rec.body, 4);
        const strings: SstString[] = [];
        let p = 8;
        for (let k = 0; k < unique; k += 1) {
          const s = decodeSstString(rec.body, p);
          strings.push(s);
          p += s.byteLen;
        }
        if (p !== rec.body.length) throw new Error("xls97_sst_trailing_bytes");
        globals.sst = { recordIndex: i, total, strings };
        break;
      }
      case EXTSST:
        globals.extsstCount += 1;
        break;
      default:
        break;
    }
  }
  if (sstRecordIndex !== -1 && globals.sst === undefined) {
    throw new Error("xls97_sst_parse_failed");
  }
  return globals;
}

// ─── receipts ────────────────────────────────────────────────────────────────

export interface Xls97WritebackReceipt {
  strategy: "record_rebuild" | "unchanged";
  biffVersion: number;
  sheets: number;
  sheetNames: string[];
  sharedStringsTotal: number;
  sharedStringsReplaced: number;
  /** Rich/extended SST strings left untouched (counted, never claimed). */
  richStringsLeft: number;
  inlineLabelsEdited: number;
  cachedStringsSanitized: number;
  changesApplied: number;
  extsstDropped: number;
  recordsTotal: number;
  recordsPatched: number;
  structurePreserved: boolean;
  /** Detected surfaces still present in the output cell texts. */
  residualHits: number;
  coverage: string;
}

export interface ScrubXls97Result {
  xls: Uint8Array;
  /** Cell texts extracted from the sanitized workbook (sheet-major, \n seams). */
  text: string;
  writeback: Xls97WritebackReceipt;
  ledger: CodeLedger;
}

export interface ScrubXls97Options {
  /** Workbook-scoped ledger; default a fresh one. Pass a shared one for
   *  project-level cross-file consistency. */
  ledger?: CodeLedger;
  /** File label for ledger occurrence bookkeeping. */
  file?: string;
}

// ─── scrub + record rebuild ──────────────────────────────────────────────────

interface CellEdit {
  /** Byte range in the ORIGINAL stream this edit rewrites (whole record body
   *  re-emitted): header offset, full record length, new record bytes. */
  recordOffset: number;
  newRecord: Uint8Array;
  /** Surfaces replaced inside this record (residual bookkeeping). */
  surfaces: string[];
  changes: number;
}

export async function scrubXls97Buffer(
  input: Uint8Array,
  engine: Xls97SpanSource,
  options: ScrubXls97Options = {},
): Promise<ScrubXls97Result> {
  const cfb = parseCfb(input);
  const stream = rootStream(cfb.root, "Workbook", "Book");
  if (stream === null) throw new Error("xls97_stream_not_found");
  const globals = parseBiffGlobals(stream);
  if (globals.hasFilePass) throw new Error("xls97_encrypted_manual_review");
  const { records } = walkRecords(stream);

  const ledger = options.ledger ?? new CodeLedger();
  const surfaces: string[] = [];
  const edits = new Map<number, CellEdit>(); // records index -> edit

  const scrubOne = async (text: string): Promise<TextChange[]> => {
    const result = await engine.scrubText(text, { ledger });
    const spans = result.receipt.spans;
    const changes: TextChange[] = [];
    for (const span of spans) {
      if (span.action === "keep") continue;
      if (span.action === "code") {
        if (span.code === undefined) throw new Error("xls97_span_missing_code");
        changes.push({ start: span.start, end: span.end, replacement: span.code });
      } else {
        const surface = text.slice(span.start, span.end);
        const replacement = renderMask(span.action, span.type, surface);
        changes.push({ start: span.start, end: span.end, replacement });
      }
      surfaces.push(text.slice(span.start, span.end));
    }
    return changes;
  };

  // Shared strings: one engine pass per distinct string under the workbook
  // ledger (unified mapping — same surface, same code, every sheet). Untouched
  // strings keep their original bytes exactly.
  let sharedStringsReplaced = 0;
  let richStringsLeft = 0;
  let changesApplied = 0;
  interface SstPiece {
    bytes: Uint8Array;
    text: string;
  }
  let sstPieces: SstPiece[] | null = null;
  if (globals.sst !== undefined) {
    const sstRecord = records[globals.sst.recordIndex]!;
    sstPieces = [];
    for (const s of globals.sst.strings) {
      if (s.rich || s.ext) {
        richStringsLeft += 1;
        sstPieces.push({ bytes: sstRecord.body.subarray(s.offset, s.offset + s.byteLen), text: s.text });
        // Detection-only: the string is refused for rewrite, but its detected
        // surfaces still count toward the residual check (no silent pass).
        if (engine.detectText !== undefined) {
          const detected = await engine.detectText(s.text);
          for (const span of detected.spans) {
            surfaces.push(s.text.slice(span.start, span.end));
          }
        }
        continue;
      }
      const changes = await scrubOne(s.text);
      if (changes.length > 0) {
        const sanitized = spliceChanges(s.text, changes);
        sstPieces.push({ bytes: encodeSstString(sanitized, s.highByte), text: sanitized });
        sharedStringsReplaced += 1;
        changesApplied += changes.length;
      } else {
        sstPieces.push({ bytes: sstRecord.body.subarray(s.offset, s.offset + s.byteLen), text: s.text });
      }
    }
    const rebuilt = buildSstRecord(globals.sst.total, sstPieces.map((p) => p.bytes));
    if (!bytesEqual(rebuilt.body, sstRecord.body)) {
      edits.set(globals.sst.recordIndex, {
        recordOffset: sstRecord.offset,
        newRecord: rebuilt.full,
        surfaces: [],
        changes: 0,
      });
    }
  }
  const sanitizedSst: string[] | null =
    sstPieces !== null ? sstPieces.map((p) => p.text) : null;

  // Inline LABEL strings + cached FORMULA strings (the STRING record that
  // follows a string-result FORMULA).
  let inlineLabelsEdited = 0;
  let cachedStringsSanitized = 0;
  let stringAfterFormula = false;
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]!;
    if (rec.id === FORMULA) {
      // String-result formulas: bytes 6..11 = FF marker, byte 12..13 = the
      // STRING record's fHighByte flag slot.
      stringAfterFormula =
        rec.body.length >= 14 &&
        rec.body[6] === 0xff && rec.body[7] === 0xff && rec.body[8] === 0xff &&
        rec.body[9] === 0xff && rec.body[10] === 0xff && rec.body[11] === 0xff;
      continue;
    }
    if (rec.id === LABEL) {
      const shortStr = decodeXlUnicodeString(rec.body, 6);
      const changes = await scrubOne(shortStr.text);
      if (changes.length > 0) {
        const sanitized = spliceChanges(shortStr.text, changes);
        const strBytes = encodeXlUnicodeString(sanitized);
        const body = new Uint8Array(6 + strBytes.length);
        body.set(rec.body.subarray(0, 6));
        body.set(strBytes, 6);
        edits.set(i, {
          recordOffset: rec.offset,
          newRecord: withHeader(rec.id, body),
          surfaces: [],
          changes: changes.length,
        });
        inlineLabelsEdited += 1;
        changesApplied += changes.length;
      }
      stringAfterFormula = false;
      continue;
    }
    if (rec.id === FORMULA_STRING && stringAfterFormula) {
      const shortStr = decodeXlUnicodeString(rec.body, 0);
      const changes = await scrubOne(shortStr.text);
      if (changes.length > 0) {
        const sanitized = spliceChanges(shortStr.text, changes);
        const strBytes = encodeXlUnicodeString(sanitized);
        edits.set(i, {
          recordOffset: rec.offset,
          newRecord: withHeader(rec.id, strBytes),
          surfaces: [],
          changes: changes.length,
        });
        cachedStringsSanitized += 1;
        changesApplied += changes.length;
      }
    }
    stringAfterFormula = false;
  }

  if (edits.size === 0 && surfaces.length === 0) {
    return {
      xls: input,
      text: extractCellText(stream, globals),
      writeback: {
        strategy: "unchanged",
        biffVersion: globals.version,
        sheets: globals.sheets.length,
        sheetNames: globals.sheets.map((s) => s.name),
        sharedStringsTotal: globals.sst?.strings.length ?? 0,
        sharedStringsReplaced: 0,
        richStringsLeft,
        inlineLabelsEdited: 0,
        cachedStringsSanitized: 0,
        changesApplied: 0,
        extsstDropped: 0,
        recordsTotal: records.length,
        recordsPatched: 0,
        structurePreserved: true,
        residualHits: 0,
        coverage:
          "no detected surfaces in any cell string; stream passed through byte-exact",
      },
      ledger,
    };
  }

  // Re-emit the stream: every record byte-exact except the patched ones and
  // the dropped EXTSST; BOUNDSHEET lbPlyPos values repointed at each sheet's
  // new BOF offset.
  const dropped: number[] = [];
  const newRecords: Array<{ id: number; body: Uint8Array } | null> = [];
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]!;
    if (rec.id === EXTSST) {
      dropped.push(i);
      newRecords.push(null);
      continue;
    }
    newRecords.push({ id: rec.id, body: rec.body });
  }

  interface Emitted {
    id: number;
    bytes: Uint8Array;
    /** Original record index (null for nothing — records map 1:1 minus drops). */
    sourceIndex: number;
  }
  const emitted: Emitted[] = [];
  for (let i = 0; i < newRecords.length; i += 1) {
    const entry = newRecords[i];
    if (entry === null) continue;
    const edit = edits.get(i);
    if (edit !== undefined) {
      emitted.push({ id: entry.id, bytes: edit.newRecord, sourceIndex: i });
    } else {
      emitted.push({ id: entry.id, bytes: withHeader(entry.id, entry.body), sourceIndex: i });
    }
  }

  // Sheet BOF offsets: BOFs are records[bofOffsets] — after re-emission with
  // drops, recompute each sheet BOF's new offset (globals BOF first) and
  // repoint the BOUNDSHEET lbPlyPos fields at them.
  const sheetBofRecordIndexes: number[] = [];
  {
    const { bofOffsets } = walkRecords(stream);
    for (const off of bofOffsets) {
      const idx = records.findIndex((r) => r.offset === off);
      sheetBofRecordIndexes.push(idx);
    }
  }
  const emittedIndexOf = new Map<number, number>(); // original record index -> emitted index
  for (const [ei, e] of emitted.entries()) emittedIndexOf.set(e.sourceIndex, ei);
  const newBofOffsets: number[] = [];
  let offsetCursor = 0;
  for (const e of emitted) {
    if (sheetBofRecordIndexes.includes(e.sourceIndex)) newBofOffsets.push(offsetCursor);
    // e.bytes carries the 4-byte record header already.
    offsetCursor += e.bytes.length;
  }
  for (let s = 1; s < Math.min(sheetBofRecordIndexes.length, newBofOffsets.length); s += 1) {
    // Patch the SHEET's BOUNDSHEET record (in the globals substream) with the
    // new offset of the SHEET BOF record — two different records, one patch.
    const boundsheetIdx = globals.boundsheetIndexes[s - 1];
    if (boundsheetIdx === undefined) continue;
    const emittedIdx = emittedIndexOf.get(boundsheetIdx);
    if (emittedIdx === undefined) continue;
    // BOUNDSHEET records are never content-edited, so the emitted bytes are
    // the original record bytes — the lbPlyPos patch lands in place.
    w32(emitted[emittedIdx]!.bytes, 4, newBofOffsets[s]!);
  }

  const parts: Uint8Array[] = [];
  for (const e of emitted) parts.push(e.bytes);
  const outStream = concatBytes(parts);

  // Verify before handing the output on: re-parse the rebuilt stream —
  // record count minus drops, sheet names identical, SST strings exactly the
  // sanitized set, non-patched records byte-identical.
  verifyRebuiltStream(stream, outStream, globals, edits, dropped, sanitizedSst);

  const outText = extractCellText(outStream); // fresh parse: sanitized strings
  let residualHits = 0;
  for (const surface of surfaces) {
    if (surface.length > 0 && outText.includes(surface)) residualHits += 1;
  }

  const outCfb = replaceStream(cfb.root, stream, outStream);
  const xls = writeCfb(outCfb.root);
  const reparsed = parseCfb(xls);
  const outStreamCheck = rootStream(reparsed.root, "Workbook", "Book");
  if (outStreamCheck === null || !bytesEqual(outStreamCheck, outStream)) {
    throw new Error("xls97_container_roundtrip_failed");
  }

  return {
    xls,
    text: outText,
    writeback: {
      strategy: "record_rebuild",
      biffVersion: globals.version,
      sheets: globals.sheets.length,
      sheetNames: globals.sheets.map((s) => s.name),
      sharedStringsTotal: globals.sst?.strings.length ?? 0,
      sharedStringsReplaced,
      richStringsLeft,
      inlineLabelsEdited,
      cachedStringsSanitized,
      changesApplied,
      extsstDropped: dropped.length,
      recordsTotal: records.length,
      recordsPatched: edits.size,
      structurePreserved: true,
      residualHits,
      coverage:
        "shared strings (SST) + inline LABEL strings + cached FORMULA string results; rich/extended SST strings left and counted; formula rgce internals untouched; header-column semantics not applied (BIFF8 V1)",
    },
    ledger,
  };
}

function replaceStream(root: CfbNode, target: Uint8Array, data: Uint8Array): CfbFile {
  const walk = (node: CfbNode): CfbNode => {
    if (node.kind === "stream" && node.data === target) {
      return { ...node, data };
    }
    if (node.children) {
      return { ...node, children: node.children.map(walk) };
    }
    return node;
  };
  return { root: walk(root), version: 3 };
}

function buildSstRecord(total: number, pieces: readonly Uint8Array[]): { body: Uint8Array; full: Uint8Array } {
  const bodyLen = 8 + pieces.reduce((a, b) => a + b.length, 0);
  if (bodyLen > RECORD_BODY_MAX) {
    throw new Error("xls97_sst_overflow");
  }
  const body = new Uint8Array(bodyLen);
  w32(body, 0, total);
  w32(body, 4, pieces.length);
  let p = 8;
  for (const e of pieces) {
    body.set(e, p);
    p += e.length;
  }
  return { body, full: withHeader(SST, body) };
}

function withHeader(id: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + body.length);
  w16(out, 0, id);
  w16(out, 2, body.length);
  out.set(body, 4);
  return out;
}

function verifyRebuiltStream(
  inStream: Uint8Array,
  outStream: Uint8Array,
  globals: BiffGlobals,
  edits: Map<number, CellEdit>,
  dropped: number[],
  sanitizedSst: string[] | null,
): void {
  const inWalk = walkRecords(inStream);
  const outWalk = walkRecords(outStream);
  const keptExpected = inWalk.records.length - dropped.length;
  if (outWalk.records.length !== keptExpected) {
    throw new Error("xls97_verify_record_count");
  }
  const droppedSet = new Set(dropped);
  const boundsheetSet = new Set(globals.boundsheetIndexes);
  let oi = 0;
  for (let i = 0; i < inWalk.records.length; i += 1) {
    if (droppedSet.has(i)) continue;
    const before = inWalk.records[i]!;
    const after = outWalk.records[oi]!;
    oi += 1;
    if (before.id !== after.id) throw new Error("xls97_verify_record_id");
    const edit = edits.get(i);
    if (edit !== undefined) {
      if (!bytesEqual(withHeader(after.id, after.body), edit.newRecord)) {
        throw new Error("xls97_verify_patch_mismatch");
      }
    } else if (boundsheetSet.has(i)) {
      // Intentional patch: only lbPlyPos (body bytes 0..3) may differ.
      if (
        !bytesEqual(after.body.subarray(4), before.body.subarray(4)) ||
        after.body.length !== before.body.length
      ) {
        throw new Error(`xls97_verify_boundsheet_altered:0x${before.id.toString(16)}`);
      }
    } else if (!bytesEqual(after.body, before.body)) {
      throw new Error(`xls97_verify_record_altered:0x${before.id.toString(16)}`);
    }
  }
  // Sheet substreams: every sheet BOF sits inside the stream and the sheet
  // names survive in order.
  if (outWalk.bofOffsets.length !== inWalk.bofOffsets.length) {
    throw new Error("xls97_verify_bof_count");
  }
  // SST round trip: the output SST decodes to exactly the sanitized strings.
  const outGlobals = parseBiffGlobals(outStream);
  if (outGlobals.sheets.length !== globals.sheets.length) throw new Error("xls97_verify_sheet_count");
  for (const [i, sheet] of globals.sheets.entries()) {
    if (outGlobals.sheets[i]!.name !== sheet.name) throw new Error("xls97_verify_sheet_name");
    if (outGlobals.sheets[i]!.visible !== sheet.visible) throw new Error("xls97_verify_sheet_visible");
  }
  if (sanitizedSst !== null) {
    if (outGlobals.sst === undefined) throw new Error("xls97_verify_sst_lost");
    if (outGlobals.sst.strings.length !== sanitizedSst.length) throw new Error("xls97_verify_sst_count");
    for (const [i, s] of sanitizedSst.entries()) {
      if (outGlobals.sst.strings[i]!.text !== s) throw new Error("xls97_verify_sst_text");
    }
  }
}

/** Cell text extraction: sheet-major walk of LABELSST/LABEL/STRING records
 *  (the text-bearing records this module sanitizes). */
export function extractCellText(stream: Uint8Array, globals?: BiffGlobals): string {
  const g = globals ?? parseBiffGlobals(stream);
  const { records } = walkRecords(stream);
  const lines: string[] = [];
  let stringAfterFormula = false;
  let current: string[] = [];
  const flush = (): void => {
    if (current.length > 0) {
      lines.push(current.join("\t"));
      current = [];
    }
  };
  let currentSheet = -1;
  for (const rec of records) {
    if (rec.id === BOF) {
      currentSheet += 1;
      if (currentSheet > 0) flush();
      continue;
    }
    if (currentSheet === 0) continue; // globals: no cell strings
    if (rec.id === LABELSST && g.sst !== undefined) {
      const isst = r32(rec.body, 6);
      current.push(g.sst.strings[isst]?.text ?? "");
      stringAfterFormula = false;
      continue;
    }
    if (rec.id === LABEL) {
      current.push(decodeXlUnicodeString(rec.body, 6).text);
      stringAfterFormula = false;
      continue;
    }
    if (rec.id === FORMULA) {
      stringAfterFormula =
        rec.body.length >= 14 &&
        rec.body[6] === 0xff && rec.body[7] === 0xff && rec.body[8] === 0xff &&
        rec.body[9] === 0xff && rec.body[10] === 0xff && rec.body[11] === 0xff;
      continue;
    }
    if (rec.id === FORMULA_STRING && stringAfterFormula) {
      current.push(decodeXlUnicodeString(rec.body, 0).text);
    }
    stringAfterFormula = false;
  }
  flush();
  return lines.join("\n");
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
