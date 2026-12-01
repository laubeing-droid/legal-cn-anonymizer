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
//   - shared strings span SST/CONTINUE with per-segment encoding flags;
//     rebuilt records stay within 8224 bytes at UTF16 code-unit boundaries.
//   - rich-text run positions are remapped; phonetic payloads are removed
//     and counted so hidden old pronunciations cannot survive a rewrite.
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
    options?: { ledger?: CodeLedger; locator?: string },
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
const NUMBER=0x0203,RK=0x027e,MULRK=0x00bd;
const EXTSST = 0x00ff;
const BIFF8_VERSION = 0x0600;
const DT_GLOBALS = 0x0005;
const RECORD_BODY_MAX = 8224;
const CELL_RECORDS=new Set([LABELSST,LABEL,FORMULA,NUMBER,RK,MULRK,0x0201,0x0205,0x00be,0x00d6]);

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
  bytes: Uint8Array;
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
  return { text, offset: o, byteLen: p - o, highByte, rich, ext, bytes: body.slice(o,p) };
}

// SST continuation flags occur only while character data continues. Headers and
// formatting/phonetic payloads cross raw record boundaries without a flag.
function decodeSstRecords(bodies: Uint8Array[], unique: number): SstString[] {
  let segment=0,offset=8;
  const advance=():void=>{while(segment<bodies.length && offset===bodies[segment]!.length){segment++;offset=0;}if(segment>=bodies.length)throw new Error("xls97_sst_string_truncated");};
  const raw=(count:number):Uint8Array=>{const out=new Uint8Array(count);let done=0;while(done<count){advance();const n=Math.min(count-done,bodies[segment]!.length-offset);out.set(bodies[segment]!.subarray(offset,offset+n),done);offset+=n;done+=n;}return out;};
  const result:SstString[]=[];
  for(let index=0;index<unique;index++){
    advance();const available=bodies[segment]!.length-offset;
    if(available<3)throw new Error("xls97_sst_header_split");
    const head=raw(3),cch=r16(head,0),flags=head[2]!,rich=(flags&8)!==0,ext=(flags&4)!==0;
    const headerLength=3+(rich?2:0)+(ext?4:0);
    if(available<headerLength)throw new Error("xls97_sst_header_split");
    const extra=raw(headerLength-3),runCount=rich?r16(extra,0):0,extSize=ext?r32(extra,rich?2:0):0;
    if(extSize>0x7fffffff)throw new Error("xls97_sst_ext_size");
    let wide=(flags&1)!==0,text="",remaining=cch;
    while(remaining>0){
      if(offset===bodies[segment]!.length){segment++;offset=0;if(segment>=bodies.length||bodies[segment]!.length<1)throw new Error("xls97_sst_string_truncated");const option=bodies[segment]![offset++]!;if(option>1)throw new Error("xls97_sst_continue_flag");wide=option===1;}
      const width=wide?2:1,n=Math.min(remaining,Math.floor((bodies[segment]!.length-offset)/width));
      if(n===0)throw new Error("xls97_sst_utf16_boundary");
      const bytes=raw(n*width);text+=wide?Buffer.from(bytes).toString("utf16le"):latin1(bytes);remaining-=n;
    }
    const tails=raw(runCount*4+extSize),highByte=(flags&1)!==0||hasHighByte(text);
    const chars=highByte?Buffer.from(text,"utf16le"):Uint8Array.from(text,ch=>ch.charCodeAt(0));
    const header=concatBytes([head,extra]);header[2]=(flags&0xfe)|(highByte?1:0);
    const bytes=concatBytes([header,chars,tails]);
    result.push({text,offset:0,byteLen:bytes.length,highByte,rich,ext,bytes});
  }
  while(segment<bodies.length && offset===bodies[segment]!.length){segment++;offset=0;}
  if(segment!==bodies.length)throw new Error("xls97_sst_trailing_bytes");
  return result;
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

function rewriteSstString(source:SstString,text:string,changes:TextChange[]):Uint8Array {
  const original=source.bytes,flags=original[2]!,headerLength=3+((flags&8)?2:0)+((flags&4)?4:0);
  const runs:Uint8Array[]=[];
  if(source.rich){
    const count=r16(original,3),base=headerLength+source.text.length*(source.highByte?2:1);
    for(let i=0;i<count;i++){
      const run=original.slice(base+i*4,base+i*4+4),position=r16(run,0);
      if(position>source.text.length)throw new Error("xls97_rich_run_bounds");
      if(changes.some(change=>position>change.start&&position<change.end))continue;
      let mapped=position;for(const change of changes){if(change.end<=position)mapped+=change.replacement.length-(change.end-change.start);}
      if(mapped>=text.length && text.length===0)continue;
      w16(run,0,mapped);runs.push(run);
    }
  }
  const plain=encodeSstString(text,source.highByte);
  if(runs.length===0)return plain;
  const header=new Uint8Array(5);header.set(plain.subarray(0,3));header[2]=header[2]!|8;w16(header,3,runs.length);
  return concatBytes([header,plain.subarray(3),...runs]);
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
  if(o+3>body.length)throw new Error('xls97_unicode_string_truncated');
  const cch = r16(body, o);
  const flags = body[o + 2]!;
  const charBytes = cch * ((flags & 0x01) !== 0 ? 2 : 1);
  if(o+3+charBytes>body.length)throw new Error('xls97_unicode_string_truncated');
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
  sst?: { recordIndex: number; continueIndexes: number[]; total: number; strings: SstString[] };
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
        const bodies=[rec.body],continueIndexes:number[]=[];
        for(let next=i+1;records[next]?.id===CONTINUE;next++){bodies.push(records[next]!.body);continueIndexes.push(next);}
        if(rec.body.length<8)throw new Error("xls97_sst_header_truncated");
        const total=r32(rec.body,0),unique=r32(rec.body,4);
        if(unique>total)throw new Error("xls97_sst_count_invalid");
        const strings=decodeSstRecords(bodies,unique);
        globals.sst = { recordIndex: i, continueIndexes, total, strings };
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
  richStringsRewritten: number;
  phoneticDataRemoved: number;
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
  hiddenText: {propertyStreamsRemoved:number;headersFooters:number;commentAuthors:number;textObjects:number;definedNames:number;externalLinks:number;formulaLiterals:number};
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
  /** Human decisions bind a native occurrence, never a deduplicated SST value. */
  occurrenceReview?: boolean;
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
  const hiddenText={propertyStreamsRemoved:0,headersFooters:0,commentAuthors:0,textObjects:0,definedNames:0,externalLinks:0,formulaLiterals:0};
  const outputRoot={...cfb.root,children:(cfb.root.children??[]).filter(node=>{
    if(node.kind!=="stream")throw new Error("xls97_embedded_storage_manual_review");
    if(node.name==="\u0005SummaryInformation"||node.name==="\u0005DocumentSummaryInformation"||node.name.endsWith("CustomData")||node.name.endsWith("ExtData")){hiddenText.propertyStreamsRemoved++;return false;}
    if(node.data!==stream)throw new Error("xls97_unknown_stream_manual_review");return true;
  })};

  const ledger = options.ledger ?? new CodeLedger();
  const surfaces: string[] = [];
  const edits = new Map<number, CellEdit>(); // records index -> edit
  const extraDropped=new Set<number>();
  const sheetAt:number[]=[];let currentSheet=-1;
  const sheetOffsets=new Map(globals.sheets.map((sheet,index)=>[sheet.plyPos,index]));
  for(const [index,record] of records.entries()){if(sheetOffsets.has(record.offset))currentSheet=sheetOffsets.get(record.offset)!;sheetAt[index]=currentSheet;}
  const part=(index:number,kind:string)=>`${sheetAt[index]===-1?'工作簿':`工作表 ${sheetAt[index]!+1}`} ${kind}`;
  const cellPart=(index:number,kind:string)=>{const body=records[index]!.body;if(body.length<6||sheetAt[index]===-1)throw new Error('xls97_cell_record_invalid');let column=r16(body,2)+1,label='';if(column>256)throw new Error('xls97_cell_column_invalid');while(column){label=String.fromCharCode(65+(column-1)%26)+label;column=Math.floor((column-1)/26)}return `工作表 ${sheetAt[index]!+1}!${label}${r16(body,0)+1} ${kind}`;};
  const expectedCells=new Map<number,string[]>();
  const reviewedSheetNames=globals.sheets.map(sheet=>sheet.name);
  type SimpleFormula={kind:'constant';before:string|number;value:string|number}|{kind:'reference';key:string};
  const formulaExpressions=new Map<number,SimpleFormula>(),cellValues=new Map<string,string|number>(),formulaCells=new Map<string,number>();
  const formulaReviews=new Map<number,{wanted:string|number;changed:boolean}>();
  const keyOf=(index:number,header=records[index]!.body)=>`${sheetAt[index]}:${r16(header,0)}:${r16(header,2)}`;
  if(options.occurrenceReview){
    const unsupported=new Map([[0x1b8,'hyperlink'],[0x800,'hyperlink_tooltip'],[0x4bc,'shared_formula'],[0x221,'array_formula'],[0x236,'data_table_formula'],[0xd6,'rich_inline_label'],[0x23,'external_name'],[0x59,'external_cache_index'],[0x5a,'external_cached_value'],[0x866,'header_picture'],[0xe9,'sheet_background_image'],[0x1be,'data_validation'],[0x9e,'autofilter'],[0x87e,'autofilter12'],[0x1ba,'vba_sheet_codename'],[0x9a,'function_group_name'],[0x5b,'file_sharing_identity']]);
    for(const record of records){const feature=unsupported.get(record.id);if(feature)throw new Error(`xls97_${feature}_review_required`);if(record.id===BOUNDSHEET&&record.body[5]!==0)throw new Error('xls97_nonworksheet_review_required');}
  }

  const scrubOne = async (text: string,locator?:string): Promise<TextChange[]> => {
    const result = await engine.scrubText(text, { ledger,locator });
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
  const patch=(index:number,body:Uint8Array):void=>{const rec=records[index]!;edits.set(index,{recordOffset:rec.offset,newRecord:withHeader(rec.id,body),surfaces:[],changes:0});};
  const scrubValue=async(text:string,locator?:string):Promise<string>=>spliceChanges(text,await scrubOne(text,locator));
  // MS-ODRAW containers span nonadjacent MsoDrawing records around Obj/TxO.
  // Keep every BIFF/OfficeArt length while neutralizing nonessential shape metadata.
  const drawings=new Map<string,number[]>();
  for(let i=0;i<records.length;i++)if(records[i]!.id===0xeb||records[i]!.id===0xec){const key=`${records[i]!.id}:${sheetAt[i]}`,parts=drawings.get(key)??[];parts.push(i);while(records[i+1]?.id===CONTINUE)parts.push(++i);drawings.set(key,parts);}
  for(const indexes of drawings.values()){
    const bytes=concatBytes(indexes.map(index=>records[index]!.body)),clean=bytes.slice();
    const walk=(start:number,end:number,depth:number):void=>{
      if(depth>32)throw new Error('xls97_drawing_nesting_invalid');
      for(let at=start;at<end;){if(at+8>end)throw new Error('xls97_drawing_header_truncated');const flags=r16(bytes,at),id=r16(bytes,at+2),size=r32(bytes,at+4),next=at+8+size;if(next>end)throw new Error('xls97_drawing_record_truncated');
        if((flags&15)===15){if(id<0xf000||id>0xf005)throw new Error('xls97_drawing_container_review_required');walk(at+8,next,depth+1);}
        else if(id===0xf00b||id===0xf121||id===0xf122){
          const count=flags>>>4;if((flags&15)!==3||count*6>size)throw new Error('xls97_drawing_properties_invalid');let complex=at+8+count*6;
          for(let i=0;i<count;i++){const field=at+8+i*6,opid=r16(bytes,field),property=opid&0x3fff,length=r32(bytes,field+2);
            if(opid&0x8000){if(complex+length>next)throw new Error('xls97_drawing_property_truncated');
              if(property!==0x380&&property!==0x381)throw new Error('xls97_drawing_complex_payload_review_required');
              if(length<2||length%2||r16(bytes,complex+length-2)!==0)throw new Error('xls97_drawing_metadata_invalid');
              for(let p=complex;p<complex+length-2;p+=2)w16(clean,p,0x5f);complex+=length;
            }else if(opid&0x4000)throw new Error('xls97_drawing_image_review_required');
          }
          if(complex!==next)throw new Error('xls97_drawing_property_trailing_payload');
        }else if(id===0xf007||(id>=0xf018&&id<=0xf117))throw new Error('xls97_drawing_image_review_required');
        else if(id===0xf006){if(size<16||(size-16)%8)throw new Error('xls97_drawing_group_invalid');}
        else{const length=new Map([[0xf008,8],[0xf009,16],[0xf00a,8],[0xf00d,0],[0xf010,18],[0xf011,0]]).get(id);if(length===undefined||size!==length)throw new Error('xls97_drawing_atom_review_required');}
        at=next;
      }
    };walk(0,bytes.length,0);
    if(!bytesEqual(bytes,clean)){let at=0;for(const index of indexes){const size=records[index]!.body.length;patch(index,clean.subarray(at,at+size));at+=size;}}
  }
  const formula=async(bytes:Uint8Array,locator:string,cellIndex?:number):Promise<Uint8Array>=>{
    const pieces:Uint8Array[]=[];let p=0,literal=0,relativeOffsets=false,changedSize=false;
    const widths=new Map([[1,5],[2,5],[0x1c,2],[0x1d,2],[0x1e,3],[0x1f,9],[0x20,8],[0x21,3],[0x22,4],[0x23,5],[0x24,5],[0x25,9],[0x26,7],[0x27,7],[0x28,7],[0x29,3],[0x2a,5],[0x2b,9],[0x2c,5],[0x2d,9],[0x39,7],[0x3a,7],[0x3b,11],[0x3c,7],[0x3d,11]]);
    while(p<bytes.length){const raw=bytes[p]!,token=raw>=0x20?(raw&31)|0x20:raw;let size:number;
      let replacement:Uint8Array|undefined;
      if(token===0x17){
        if(p+3>bytes.length)throw new Error('xls97_formula_string_truncated');const count=bytes[p+1]!,wide=bytes[p+2]!;if(wide>1)throw new Error('xls97_formula_string_flags');size=3+count*(wide?2:1);if(p+size>bytes.length)throw new Error('xls97_formula_string_truncated');
        const value=wide?Buffer.from(bytes.subarray(p+3,p+size)).toString('utf16le'):latin1(bytes.subarray(p+3,p+size)),changes=await scrubOne(value,`${locator} 字符串常量 ${++literal}`),clean=spliceChanges(value,options.occurrenceReview?changes:changes.map(change=>({...change,replacement:'*'.repeat(change.end-change.start)})));
        if(changes.length){hiddenText.formulaLiterals++;const high=wide!==0||hasHighByte(clean);if(clean.length>255)throw new Error('xls97_formula_literal_too_long');replacement=concatBytes([Uint8Array.of(0x17,clean.length,high?1:0),Buffer.from(clean,high?'utf16le':'latin1')]);}
        if(cellIndex!==undefined&&p===0&&size===bytes.length)formulaExpressions.set(cellIndex,{kind:'constant',before:value,value:clean});
      }
      else if(token===0x19){if(p+4>bytes.length)throw new Error("xls97_formula_token_truncated");size=4+((bytes[p+1]!&4)?(r16(bytes,p+2)+1)*2:0);if(bytes[p+1]!&14)relativeOffsets=true;}
      else size=token>=3&&token<=0x16?1:widths.get(token)??0;
      if(!size)throw new Error("xls97_formula_token_unsupported:"+token);if(p+size>bytes.length)throw new Error("xls97_formula_token_truncated");
      if(options.occurrenceReview&&(token===0x1e||token===0x1f)){
        const value=token===0x1e?r16(bytes,p+1):Buffer.from(bytes).readDoubleLE(p+1),changes=await scrubOne(String(value),`${locator} 数值常量 ${++literal}`);let clean:string|number=value;
        if(changes.length){clean=spliceChanges(String(value),changes);if(clean.length>255)throw new Error('xls97_formula_literal_too_long');const high=hasHighByte(clean);replacement=concatBytes([Uint8Array.of(0x17,clean.length,high?1:0),Buffer.from(clean,high?'utf16le':'latin1')]);hiddenText.formulaLiterals++;}
        if(cellIndex!==undefined&&p===0&&size===bytes.length)formulaExpressions.set(cellIndex,{kind:'constant',before:value,value:clean});
      }
      if(cellIndex!==undefined&&token===0x24&&p===0&&size===bytes.length)formulaExpressions.set(cellIndex,{kind:'reference',key:`${sheetAt[cellIndex]}:${r16(bytes,p+1)}:${r16(bytes,p+3)&255}`});
      if(token>=0x26&&token<=0x29)relativeOffsets=true;
      const piece=replacement??bytes.slice(p,p+size);if(piece.length!==size)changedSize=true;pieces.push(piece);p+=size;
    }
    if(changedSize&&relativeOffsets)throw new Error('xls97_formula_offset_relocation_review_required');
    return concatBytes(pieces);
  };
  for(let i=0;i<records.length;i++){
    const rec=records[i]!,body=rec.body;
    if(rec.id===0x31){const font=decodeShortString(body,14);if(14+font.byteLen!==body.length)throw new Error('xls97_font_name_layout_invalid');const clean=await scrubValue(font.text,part(i,`字体 ${i+1} 名称`));if(clean!==font.text){if(!clean.length||clean.length>31||clean.includes('\0'))throw new Error('xls97_reviewed_font_name_invalid');patch(i,concatBytes([body.subarray(0,14),Uint8Array.of(clean.length,1),Buffer.from(clean,'utf16le')]));}}
    if(rec.id===0x41e){const value=decodeXlUnicodeString(body,2);if(2+value.byteLen!==body.length)throw new Error('xls97_number_format_layout_invalid');let clean='',at=0,literal=0;while(at<value.text.length){if(value.text[at]==='"'){const end=value.text.indexOf('"',at+1);if(end<0)throw new Error('xls97_number_format_literal_invalid');const text=await scrubValue(value.text.slice(at+1,end),part(i,`数字格式 ${r16(body,0)} 文字 ${++literal}`));if(/["\r\n]/.test(text))throw new Error('xls97_reviewed_number_format_literal_invalid');clean+='"'+text+'"';at=end+1;}else{clean+=value.text[at];if(value.text[at]==='\\'&&at+1<value.text.length)clean+=value.text[++at];at++;}}if(clean!==value.text){if(!clean.length||clean.length>255)throw new Error('xls97_reviewed_number_format_invalid');patch(i,concatBytes([body.subarray(0,2),encodeXlUnicodeString(clean)]));}}
    if(options.occurrenceReview&&rec.id===BOUNDSHEET){const ordinal=globals.boundsheetIndexes.indexOf(i),name=decodeShortString(body,6).text,clean=await scrubValue(name,`工作表 ${ordinal+1} 名称`);if(clean!==name){if(!clean.length||clean.length>31||/[\x00-\x1f\\/?*:[\]]/.test(clean)||clean.startsWith("'")||clean.endsWith("'"))throw new Error('xls97_reviewed_sheet_name_invalid');const high=hasHighByte(clean);patch(i,concatBytes([body.subarray(0,6),Uint8Array.of(clean.length,high?1:0),Buffer.from(clean,high?'utf16le':'latin1')]));reviewedSheetNames[ordinal]=clean;}}
    if(options.occurrenceReview&&rec.id===0x5c){const author=encodeXlUnicodeString('Reviewer');if(author.length>body.length)throw new Error('xls97_write_access_invalid');const clean=new Uint8Array(body.length).fill(0x20);clean.set(author);if(!bytesEqual(body,clean))patch(i,clean);}
    if(rec.id===0x89c){
      if(body.length<38)throw new Error('xls97_header_footer_layout_review_required');
      const prefix=body.slice(0,38),parts:Uint8Array[]=[prefix],fields=['偶数页页眉','偶数页页脚','首页页眉','首页页脚'];let at=38,changed=false;
      for(let field=0;field<4;field++){const count=r16(body,30+field*2);if(count>255)throw new Error('xls97_header_footer_length_invalid');if(!count)continue;const value=decodeXlUnicodeString(body,at);if(value.text.length!==count)throw new Error('xls97_header_footer_length_mismatch');at+=value.byteLen;const clean=(await scrubValue(value.text,part(i,fields[field]!))).replace(/&[ZF]/g,'');if(clean.length>255)throw new Error('xls97_header_footer_too_long');w16(prefix,30+field*2,clean.length);if(clean.length)parts.push(encodeXlUnicodeString(clean));if(clean!==value.text){changed=true;hiddenText.headersFooters++}}
      if(at!==body.length)throw new Error('xls97_header_footer_trailing_payload');if(changed)patch(i,concatBytes(parts));
    }
    if((rec.id===0x14||rec.id===0x15)&&body.length){const value=decodeXlUnicodeString(body,0);const clean=(await scrubValue(value.text,part(i,rec.id===0x14?'页眉':'页脚'))).replace(/&[ZF]/g,"");if(clean.length>255)throw new Error("xls97_header_footer_too_long");if(clean!==value.text){patch(i,encodeXlUnicodeString(clean));hiddenText.headersFooters++;}}
    if(rec.id===0x1c){const author=decodeXlUnicodeString(body,8);if(author.text.length<1||author.text.length>54)throw new Error("xls97_comment_author_invalid");const end=8+3+author.text.length*(body[10]!&1?2:1);patch(i,concatBytes([body.subarray(0,8),encodeXlUnicodeString("Reviewer"),body.subarray(end)]));hiddenText.commentAuthors++;}
    if(rec.id===0x5d){if(body.length<6||r16(body,0)!==0x15)throw new Error("xls97_object_invalid");const type=r16(body,4);if(type!==25&&type!==6)throw new Error("xls97_embedded_object_manual_review");}
    if(rec.id===0x1b6){
      if(body.length<18)throw new Error("xls97_text_object_invalid");const chars=r16(body,10),runsSize=r16(body,12);if(!chars){if(runsSize)throw new Error("xls97_text_object_invalid");continue;}
      let at=i+1,left=chars;const texts:string[]=[];
      while(left){const chunk=records[at];if(chunk?.id!==CONTINUE||chunk.body.length<1||chunk.body[0]!>1)throw new Error("xls97_text_object_continue_invalid");const width=chunk.body[0]!?2:1,count=(chunk.body.length-1)/width;if(!Number.isInteger(count)||count>left||count===0)throw new Error("xls97_text_object_continue_invalid");texts.push(width===2?Buffer.from(chunk.body.subarray(1)).toString("utf16le"):Array.from(chunk.body.subarray(1),c=>String.fromCharCode(c)).join(""));left-=count;extraDropped.add(at++);}
      const runParts:Uint8Array[]=[];let available=0;while(available<runsSize){const chunk=records[at];if(chunk?.id!==CONTINUE||available+chunk.body.length>runsSize)throw new Error("xls97_text_object_runs_invalid");runParts.push(chunk.body);available+=chunk.body.length;extraDropped.add(at++);}
      if(runsSize<16||runsSize%8)throw new Error("xls97_text_object_runs_invalid");
      const original=texts.join(""),changes=await scrubOne(original,part(i,`文本对象 ${i+1}`)),clean=spliceChanges(original,changes);if(clean.length>65535)throw new Error("xls97_text_object_too_long");
      const cp=(position:number)=>{let delta=0;for(const change of changes){if(position>=change.end)delta+=change.replacement.length-(change.end-change.start);else if(position>change.start)return change.start+delta;else break;}return position+delta;};
      const runs=concatBytes(runParts).slice();for(let p=0;p<runs.length;p+=8){const old=r16(runs,p);if(old>chars)throw new Error("xls97_text_object_run_out_of_range");w16(runs,p,cp(old));}
      const txo=body.slice();w16(txo,10,clean.length);w16(txo,12,clean.length?runs.length:0);const parts=[withHeader(rec.id,txo)],encoded=Buffer.from(clean,"utf16le");
      for(let p=0;p<encoded.length;p+=8222)parts.push(withHeader(CONTINUE,concatBytes([Uint8Array.of(1),encoded.subarray(p,p+8222)])));
      if(clean.length)for(let p=0;p<runs.length;p+=8224)parts.push(withHeader(CONTINUE,runs.subarray(p,p+8224)));
      edits.set(i,{recordOffset:rec.offset,newRecord:concatBytes(parts),surfaces:[],changes:changes.length});hiddenText.textObjects+=changes.length>0?1:0;
    }
    if(rec.id===0x18){
      if(body.length<15)throw new Error("xls97_defined_name_invalid");const count=body[3]!,width=(body[14]!&1)?2:1,end=15+count*width,cce=r16(body,4);if(end+cce>body.length)throw new Error("xls97_defined_name_invalid");
      const name=width===2?Buffer.from(body.subarray(15,end)).toString("utf16le"):Array.from(body.subarray(15,end),c=>String.fromCharCode(c)).join("");
      if(options.occurrenceReview&&end+cce!==body.length)throw new Error('xls97_defined_name_extra_payload_review_required');
      const clean=(r16(body,0)&0x20)?name:(await scrubValue(name,part(i,`定义名 ${i+1}`))).replace(/[<>*?\\/: \[\]]/g,"_");if(clean.length>255)throw new Error("xls97_defined_name_too_long");const header=body.slice(0,14);header[3]=clean.length;const encoded=encodeXlUnicodeString(clean).subarray(2),tokens=await formula(body.subarray(end,end+cce),part(i,`定义名 ${i+1} 公式`));
      if(tokens.length>65535)throw new Error('xls97_defined_name_formula_too_long');w16(header,4,tokens.length);
      if(clean!==name||!bytesEqual(tokens,body.subarray(end,end+cce))){patch(i,concatBytes([header,encoded,tokens,body.subarray(end+cce)]));hiddenText.definedNames++;}
    }
    if(rec.id===0x1ae){
      if(body.length<4)throw new Error("xls97_external_link_invalid");const count=r16(body,2);if(count===0x401||count===0x3a01)continue;if(count<1||count>255||body.length<5)throw new Error("xls97_external_link_invalid");const width=(body[4]!&1)?2:1,end=5+count*width;if(end>body.length)throw new Error("xls97_external_link_invalid");const value=width===2?Buffer.from(body.subarray(5,end)).toString("utf16le"):Array.from(body.subarray(5,end),c=>String.fromCharCode(c)).join("");const clean=(await scrubValue(value,part(i,`外链 ${i+1} 路径`))).replace(/[<>]/g,"_");if(clean.length>255)throw new Error("xls97_external_link_too_long");
      const parts:Uint8Array[]=[body.subarray(0,2),encodeXlUnicodeString(clean.replace(/[<>*?]/g,"_"))];let at=end;for(let j=0;j<r16(body,0)&&at<body.length;j++){const old=decodeXlUnicodeString(body,at),next=at+3+old.text.length*(body[at+2]!&1?2:1),text=(await scrubValue(old.text,part(i,`外链 ${i+1} 工作表 ${j+1}`))).replace(/[<>*?\\/: \[\]]/g,"_");parts.push(encodeXlUnicodeString(text));at=next;}if(at!==body.length)throw new Error("xls97_external_link_trailing");const rebuilt=concatBytes(parts);if(!bytesEqual(body,rebuilt)){patch(i,rebuilt);hiddenText.externalLinks++;}
    }
  }
  if(new Set(reviewedSheetNames.map(name=>name.toLowerCase())).size!==reviewedSheetNames.length)throw new Error('xls97_reviewed_sheet_name_duplicate');

  // Shared strings: one engine pass per distinct string under the workbook
  // ledger (unified mapping — same surface, same code, every sheet). Untouched
  // strings keep their original bytes exactly.
  let sharedStringsReplaced = 0;
  let richStringsLeft = 0;
  let richStringsRewritten = 0;
  let phoneticDataRemoved = 0;
  let changesApplied = 0;
  interface SstPiece {
    bytes: Uint8Array;
    text: string;
  }
  let sstPieces: SstPiece[] | null = null;
  const sstRemap:number[]=[];
  if (globals.sst !== undefined && !options.occurrenceReview) {
    const sstRecord = records[globals.sst.recordIndex]!;
    sstPieces = [];
    for (const s of globals.sst.strings) {
      const changes = await scrubOne(s.text);
      if (changes.length > 0 || s.ext) {
        const sanitized = spliceChanges(s.text, changes);
        sstPieces.push({ bytes: rewriteSstString(s, sanitized, changes), text: sanitized });
        if(changes.length>0)sharedStringsReplaced += 1;
        if(s.rich)richStringsRewritten += 1;
        if(s.ext)phoneticDataRemoved += 1;
        changesApplied += changes.length;
      } else {
        sstPieces.push({ bytes: s.bytes, text: s.text });
      }
    }
    const unique:SstPiece[]=[],seen=new Map<string,number>();
    for(const piece of sstPieces){const key=Buffer.from(piece.bytes).toString("base64");let index=seen.get(key);if(index===undefined){index=unique.length;seen.set(key,index);unique.push(piece)}sstRemap.push(index)}
    sstPieces=unique;
    const rebuilt = buildSstRecord(globals.sst.total, sstPieces.map((p) => p.bytes));
    if (!bytesEqual(rebuilt.full, concatBytes([withHeader(SST,sstRecord.body), ...globals.sst.continueIndexes.map(index=>withHeader(CONTINUE,records[index]!.body))]))) {
      edits.set(globals.sst.recordIndex, {
        recordOffset: sstRecord.offset,
        newRecord: rebuilt.full,
        surfaces: [],
        changes: 0,
      });
    }
  }
  if(options.occurrenceReview&&globals.sst)sstPieces=[];
  const occurrenceSst=new Map<string,number>();let sharedReferenceCount=0;

  // Inline LABEL strings + cached FORMULA strings (the STRING record that
  // follows a string-result FORMULA).
  let inlineLabelsEdited = 0;
  let cachedStringsSanitized = 0;
  let stringAfterFormula = false;
  let formulaCellIndex=-1;
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]!;
    if(options.occurrenceReview&&stringAfterFormula&&rec.id!==FORMULA_STRING)throw new Error('xls97_formula_cached_string_missing');
    if(options.occurrenceReview&&(rec.id===NUMBER||rec.id===RK||rec.id===MULRK)){
      const rkValue=(bytes:Uint8Array)=>{const raw=Buffer.from(bytes).readInt32LE(0);let value:number;if(raw&2)value=raw>>2;else{const encoded=Buffer.alloc(8);encoded.writeInt32LE(raw&~3,4);value=encoded.readDoubleLE(0)}return (raw&1)?value/100:value;};
      const cells:{header:Uint8Array;value:number;original:Uint8Array}[]=[];
      if(rec.id===MULRK){
        const count=(rec.body.length-6)/6,first=r16(rec.body,2);if(!Number.isInteger(count)||count<1||r16(rec.body,rec.body.length-2)!==first+count-1)throw new Error('xls97_mulrk_record_invalid');
        for(let column=0;column<count;column++){const at=4+column*6,header=new Uint8Array(6);w16(header,0,r16(rec.body,0));w16(header,2,first+column);header.set(rec.body.subarray(at,at+2),4);cells.push({header,value:rkValue(rec.body.subarray(at+2,at+6)),original:withHeader(RK,concatBytes([header,rec.body.subarray(at+2,at+6)]))});}
      }else{if(rec.body.length!==(rec.id===NUMBER?14:10))throw new Error('xls97_numeric_cell_record_invalid');cells.push({header:rec.body.slice(0,6),value:rec.id===NUMBER?Buffer.from(rec.body).readDoubleLE(6):rkValue(rec.body.subarray(6)),original:withHeader(rec.id,rec.body)});}
      const pieces:Uint8Array[]=[],expected:string[]=[];let changed=0;
      for(const cell of cells){if(!Number.isFinite(cell.value))throw new Error('xls97_numeric_cell_value_invalid');let column=r16(cell.header,2)+1,label='';while(column){label=String.fromCharCode(65+(column-1)%26)+label;column=Math.floor((column-1)/26)}const value=String(cell.value),changes=await scrubOne(value,`工作表 ${sheetAt[i]!+1}!${label}${r16(cell.header,0)+1} 数值`);if(changes.length){const clean=spliceChanges(value,changes);pieces.push(withHeader(LABEL,concatBytes([cell.header,encodeXlUnicodeString(clean)])));expected.push(clean);changed+=changes.length;cellValues.set(keyOf(i,cell.header),clean)}else{pieces.push(cell.original);cellValues.set(keyOf(i,cell.header),cell.value)}}
      if(changed){edits.set(i,{recordOffset:rec.offset,newRecord:concatBytes(pieces),surfaces:[],changes:changed});expectedCells.set(i,expected);changesApplied+=changed;}
      stringAfterFormula=false;continue;
    }
    if(rec.id===LABELSST && globals.sst){
      const oldIndex=r32(rec.body,6);let mapped:number|undefined;
      if(options.occurrenceReview){
        const source=globals.sst.strings[oldIndex];if(!source)throw new Error('xls97_sst_reference_out_of_range');
        const changes=await scrubOne(source.text,cellPart(i,'单元格文本')),clean=spliceChanges(source.text,changes),bytes=changes.length||source.ext?rewriteSstString(source,clean,changes):source.bytes,key=Buffer.from(bytes).toString('base64');
        mapped=occurrenceSst.get(key);if(mapped===undefined){mapped=sstPieces!.length;occurrenceSst.set(key,mapped);sstPieces!.push({bytes,text:clean})}
        expectedCells.set(i,[clean]);cellValues.set(keyOf(i),clean);sharedReferenceCount++;changesApplied+=changes.length;if(changes.length)sharedStringsReplaced++;if(source.rich&&changes.length)richStringsRewritten++;if(source.ext)phoneticDataRemoved++;
      }else mapped=sstRemap[oldIndex];
      if(mapped===undefined)throw new Error("xls97_sst_reference_out_of_range");
      if(mapped!==oldIndex){const body=rec.body.slice();w32(body,6,mapped);edits.set(i,{recordOffset:rec.offset,newRecord:withHeader(rec.id,body),surfaces:[],changes:0})}
    }
    if (rec.id === FORMULA) {
      if(rec.body.length<22)throw new Error("xls97_formula_record_invalid");const cce=r16(rec.body,20);if(22+cce>rec.body.length)throw new Error("xls97_formula_record_invalid");if(options.occurrenceReview&&22+cce!==rec.body.length)throw new Error('xls97_formula_extra_payload_review_required');const tokens=await formula(rec.body.subarray(22,22+cce),cellPart(i,'公式'),options.occurrenceReview?i:undefined),header=rec.body.slice(0,22);if(tokens.length>65535)throw new Error('xls97_formula_too_long');w16(header,20,tokens.length);const formulaBody=concatBytes([header,tokens,rec.body.subarray(22+cce)]),tokensChanged=!bytesEqual(tokens,rec.body.subarray(22,22+cce));if(formulaBody.length>RECORD_BODY_MAX)throw new Error('xls97_formula_record_too_long');if(tokensChanged)patch(i,formulaBody);
      if(options.occurrenceReview){
        formulaCells.set(keyOf(i),i);
        if(!(rec.body[12]===255&&rec.body[13]===255)){
          const before=Buffer.from(rec.body).readDoubleLE(6);if(!Number.isFinite(before))throw new Error('xls97_formula_cached_value_invalid');const expression=formulaExpressions.get(i);let wanted:string|number;
          if(expression?.kind==='constant'){if(expression.before!==before)throw new Error('xls97_formula_constant_cache_mismatch');wanted=expression.value}else{const clean=await scrubValue(String(before),cellPart(i,'公式结果'));wanted=clean===String(before)?before:clean;}
          cellValues.set(keyOf(i),wanted);formulaReviews.set(i,{wanted,changed:tokensChanged||wanted!==before});
          if(typeof wanted==='string'){formulaBody.fill(0,6,14);formulaBody[12]=formulaBody[13]=255;w16(formulaBody,14,r16(formulaBody,14)|1);edits.set(i,{recordOffset:rec.offset,newRecord:concatBytes([withHeader(FORMULA,formulaBody),withHeader(FORMULA_STRING,encodeXlUnicodeString(wanted))]),surfaces:[],changes:1});expectedCells.set(i,[wanted]);cachedStringsSanitized++;}
        }
      }
      formulaCellIndex=i;
      // FormulaValue: byte1=string and fExprO=FFFF in the final two bytes.
      stringAfterFormula =
        rec.body.length >= 14 &&
        rec.body[6] === 0 && rec.body[12] === 0xff && rec.body[13] === 0xff;
      continue;
    }
    if (rec.id === LABEL) {
      const shortStr = decodeXlUnicodeString(rec.body, 6);
      const changes = await scrubOne(shortStr.text,cellPart(i,'内联文本'));
      if(options.occurrenceReview){const clean=spliceChanges(shortStr.text,changes);expectedCells.set(i,[clean]);cellValues.set(keyOf(i),clean);}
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
    if(options.occurrenceReview&&rec.id===FORMULA_STRING&&!stringAfterFormula)throw new Error('xls97_orphan_formula_string_review_required');
    if (rec.id === FORMULA_STRING && stringAfterFormula) {
      const shortStr = decodeXlUnicodeString(rec.body, 0);
      const expression=options.occurrenceReview?formulaExpressions.get(formulaCellIndex):undefined;
      if(expression?.kind==='constant'&&expression.before!==shortStr.text)throw new Error('xls97_formula_constant_cache_mismatch');
      const changes = expression?.kind==='constant'?[]:await scrubOne(shortStr.text,cellPart(formulaCellIndex,'公式缓存'));
      const sanitized=expression?.kind==='constant'?String(expression.value):spliceChanges(shortStr.text,changes);
      if(options.occurrenceReview){expectedCells.set(i,[sanitized]);cellValues.set(keyOf(formulaCellIndex),sanitized);formulaReviews.set(formulaCellIndex,{wanted:sanitized,changed:sanitized!==shortStr.text||edits.has(formulaCellIndex)});}
      if (sanitized!==shortStr.text) {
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
  if(options.occurrenceReview){
    const evaluate=(index:number,visiting=new Set<number>()):string|number=>{
      if(visiting.has(index))throw new Error('xls97_formula_cycle_review_required');visiting.add(index);const expression=formulaExpressions.get(index);if(!expression)throw new Error('xls97_formula_result_dependency_review_required');
      if(expression.kind==='constant')return expression.value;const referenced=formulaCells.get(expression.key);return referenced===undefined?(cellValues.get(expression.key)??0):evaluate(referenced,visiting);
    };
    for(const [index,review] of formulaReviews)if(review.changed&&evaluate(index)!==review.wanted)throw new Error('xls97_formula_review_conflict');
  }
  if(options.occurrenceReview&&globals.sst){
    const record=records[globals.sst.recordIndex]!,rebuilt=buildSstRecord(sharedReferenceCount,sstPieces!.map(piece=>piece.bytes));
    if(!bytesEqual(rebuilt.full,concatBytes([withHeader(SST,record.body),...globals.sst.continueIndexes.map(index=>withHeader(CONTINUE,records[index]!.body))])))edits.set(globals.sst.recordIndex,{recordOffset:record.offset,newRecord:rebuilt.full,surfaces:[],changes:0});
  }
  const sanitizedSst=sstPieces!==null?sstPieces.map(piece=>piece.text):null;

  if (edits.size === 0 && surfaces.length === 0 && extraDropped.size===0 && !options.occurrenceReview) {
    return {
      xls: hiddenText.propertyStreamsRemoved ? writeCfb(outputRoot) : input,
      text: extractCellText(stream, globals),
      writeback: {
        strategy: "unchanged",
        biffVersion: globals.version,
        sheets: globals.sheets.length,
        sheetNames: globals.sheets.map((s) => s.name),
        sharedStringsTotal: globals.sst?.strings.length ?? 0,
        sharedStringsReplaced: 0,
        richStringsLeft,
        richStringsRewritten,
        phoneticDataRemoved,
        inlineLabelsEdited: 0,
        cachedStringsSanitized: 0,
        changesApplied: 0,
        extsstDropped: 0,
        recordsTotal: records.length,
        recordsPatched: 0,
        structurePreserved: true,
        residualHits: 0,
        hiddenText,
        coverage:
          "cell strings and supported hidden text scanned; identity property streams removed where present",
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
    if (extraDropped.has(i) || rec.id === EXTSST || (globals.sst?.continueIndexes.includes(i) && edits.has(globals.sst.recordIndex))) {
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
  const newOffsets=new Map<number,number>();
  let offsetCursor = 0;
  for (const e of emitted) {
    newOffsets.set(e.sourceIndex,offsetCursor);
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
  // INDEX addresses are absolute Workbook-stream headers; DBCell row/cell
  // deltas have their own bases. Neither can retain pre-edit positions.
  const originalOffsets=new Map(records.map((record,index)=>[record.offset,index]));
  const mapPosition=(position:number,expected?:Set<number>,sheet?:number):number=>{
    const index=originalOffsets.get(position);if(index===undefined||expected&&!expected.has(records[index]!.id))throw new Error('xls97_index_source_target_invalid');
    if(sheet!==undefined&&sheetAt[index]!==sheet)throw new Error('xls97_index_cross_sheet_target');
    const mapped=newOffsets.get(index);if(mapped===undefined)throw new Error('xls97_index_target_removed');return mapped;
  };
  for(const entry of emitted){
    const source=records[entry.sourceIndex]!,body=source.body;let patched=false;
    if(source.id===0x020b){
      if(body.length<16||(body.length-16)%4)throw new Error('xls97_index_record_invalid');
      const defaults=records.findIndex((record,index)=>record.id===0x55&&sheetAt[index]===sheetAt[entry.sourceIndex]);
      if(defaults<0)throw new Error('xls97_index_default_column_missing');
      w32(entry.bytes,16,newOffsets.get(defaults)!);
      for(let at=16;at<body.length;at+=4)w32(entry.bytes,at+4,mapPosition(r32(body,at),new Set([0xd7]),sheetAt[entry.sourceIndex]));
      patched=!bytesEqual(body,entry.bytes.subarray(4));
    }
    if(source.id===0x00d7){
      if(body.length<4||(body.length-4)%2||(body.length-4)/2>32)throw new Error('xls97_dbcell_record_invalid');const delta=r32(body,0);
      if(delta){
        const rowPosition=source.offset-delta,rowIndex=originalOffsets.get(rowPosition);if(rowIndex===undefined||records[rowIndex]!.id!==0x208)throw new Error('xls97_dbcell_row_target_invalid');
        const newRow=mapPosition(rowPosition,new Set([0x208]),sheetAt[entry.sourceIndex]),newDb=newOffsets.get(entry.sourceIndex)!;
        w32(entry.bytes,4,newDb-newRow);let oldBase=rowPosition+4+records[rowIndex]!.body.length,newBase=newRow+4+records[rowIndex]!.body.length;
        for(let at=4;at<body.length;at+=2){const target=oldBase+r16(body,at),mapped=mapPosition(target,CELL_RECORDS,sheetAt[entry.sourceIndex]),distance=mapped-newBase;if(distance<0||distance>65535)throw new Error('xls97_dbcell_offset_overflow');w16(entry.bytes,at+4,distance);oldBase=target;newBase=mapped;}
      }else if(body.length!==4)throw new Error('xls97_dbcell_empty_block_invalid');
      patched=!bytesEqual(body,entry.bytes.subarray(4));
    }
    if(patched)edits.set(entry.sourceIndex,{recordOffset:source.offset,newRecord:entry.bytes,surfaces:[],changes:0});
  }

  const parts: Uint8Array[] = [];
  for (const e of emitted) parts.push(e.bytes);
  const outStream = concatBytes(parts);

  // Verify before handing the output on: re-parse the rebuilt stream —
  // record count minus drops, sheet names identical, SST strings exactly the
  // sanitized set, non-patched records byte-identical.
  verifyRebuiltStream(stream, outStream, {...globals,sheets:globals.sheets.map((sheet,index)=>({...sheet,name:reviewedSheetNames[index]!}))}, edits, dropped, sanitizedSst);

  const outText = extractCellText(outStream); // fresh parse: sanitized strings
  let residualHits = 0;
  if(options.occurrenceReview){
    const sheets=globals.sheets.map(()=>[] as string[]);for(const [index,values] of expectedCells){const sheet=sheetAt[index]!;if(sheet<0)throw new Error('xls97_cell_outside_sheet');sheets[sheet]!.push(...values)}
    if(outText!==sheets.filter(values=>values.length).map(values=>values.join('\t')).join('\n'))throw new Error('xls97_review_cell_roundtrip_failed');
  }else for (const surface of surfaces) {if (surface.length > 0 && outText.includes(surface)) residualHits += 1;}

  const outCfb = replaceStream(outputRoot, stream, outStream);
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
      richStringsRewritten,
      phoneticDataRemoved,
      inlineLabelsEdited,
      cachedStringsSanitized,
      changesApplied,
      extsstDropped: globals.extsstCount,
      recordsTotal: records.length,
      recordsPatched: edits.size,
      structurePreserved: true,
      residualHits,
      hiddenText,
      coverage:options.occurrenceReview?
        "Native per-occurrence SST/CONTINUE, inline/numeric cells, compatible constant/reference formula caches, sheet names, font names, quoted number-format literals, all header/footer text and TxO text; nonessential identity properties/shape metadata removed or neutralized; unsupported payloads require separate review":
        "SST/CONTINUE, LABEL, formula cached strings, headers/footers, text objects, comment authors, defined names and external workbook paths; numeric formulas retained; formula string literals use irreversible equal-length masks to preserve token offsets; identity property streams and phonetic payloads removed",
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

function buildSstRecord(total: number, pieces: readonly Uint8Array[]): { full: Uint8Array } {
  const records:Uint8Array[]=[];let body:number[]=[];
  const flush=():void=>{records.push(withHeader(records.length===0?SST:CONTINUE,Uint8Array.from(body)));body=[];};
  const append=(bytes:Uint8Array):void=>{let p=0;while(p<bytes.length){if(body.length===RECORD_BODY_MAX)flush();const n=Math.min(bytes.length-p,RECORD_BODY_MAX-body.length);body.push(...bytes.subarray(p,p+n));p+=n;}};
  const counts=new Uint8Array(8);w32(counts,0,total);w32(counts,4,pieces.length);append(counts);
  for(const piece of pieces){
    const flags=piece[2]!,headerLength=3+((flags&8)?2:0)+((flags&4)?4:0),width=(flags&1)?2:1;
    if(RECORD_BODY_MAX-body.length<headerLength)flush();
    append(piece.subarray(0,headerLength));let p=headerLength,charsEnd=headerLength+r16(piece,0)*width;
    while(p<charsEnd){let n=Math.min(charsEnd-p,Math.floor((RECORD_BODY_MAX-body.length)/width)*width);if(n===0){flush();body.push(flags&1);continue;}append(piece.subarray(p,p+n));p+=n;if(p<charsEnd && body.length===RECORD_BODY_MAX){flush();body.push(flags&1);}}
    append(piece.subarray(charsEnd));
  }
  if(body.length>0)flush();return {full:concatBytes(records)};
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
  const keptExpected = inWalk.records.length - dropped.length + [...edits.values()].reduce((n,edit)=>n+walkRecords(edit.newRecord).records.length-1,0);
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
    const edit = edits.get(i);
    if (before.id !== after.id && edit===undefined) throw new Error("xls97_verify_record_id");
    if (edit !== undefined) {
      const count=walkRecords(edit.newRecord).records.length;
      const actual=concatBytes(outWalk.records.slice(oi-1,oi-1+count).map(rec=>withHeader(rec.id,rec.body)));
      oi+=count-1;
      if (!bytesEqual(actual, edit.newRecord)) {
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
  const outputPositions=new Map(outWalk.records.map(record=>[record.offset,record]));
  for(const record of outWalk.records){
    if(record.id===0x020b){for(let at=12;at<record.body.length;at+=4)if(outputPositions.get(r32(record.body,at))?.id!==(at===12?0x55:0xd7))throw new Error('xls97_verify_index_target');}
    if(record.id===0x00d7&&r32(record.body,0)){
      const rowOffset=record.offset-r32(record.body,0),row=outputPositions.get(rowOffset);if(row?.id!==0x208)throw new Error('xls97_verify_dbcell_row');let base=rowOffset+4+row.body.length;
      for(let at=4;at<record.body.length;at+=2){base+=r16(record.body,at);if(!CELL_RECORDS.has(outputPositions.get(base)?.id??-1))throw new Error('xls97_verify_dbcell_cell');}
    }
  }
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
      const value=g.sst.strings[isst];if(value===undefined)throw new Error("xls97_sst_reference_out_of_range");
      current.push(value.text);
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
        rec.body[6] === 0 && rec.body[12] === 0xff && rec.body[13] === 0xff;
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
