// Excel native writeback (station 5, aggregated ledger row B6 — the
// reference implementation's Excel-native mechanism, translated): xlsx in,
// same workbook out, cells edited in place with the structure kept — multi
// sheet under one unified mapping (one ledger for the whole workbook: the
// same surface gets the same code in every sheet), formula structure kept
// (the <f> machinery survives; string literals inside formulas and cached
// string results are sanitized), merged cells / styles / number formats
// survive through the exceljs model, and anything the model would drop
// (charts, pivot tables, VBA parts) fails the structure verification and
// degrades to the zip-level path. There (ticket F8) three faces are replaced
// through one workbook ledger — xl/sharedStrings.xml strings, worksheet <f>
// formula string literals (+ t="str" cached <v> results) and inlineStr cells
// — while every other part (charts, pivot tables, VBA) stays byte-identical,
// and the receipt splits the counts per face.
//
// Encrypted workbooks: a plain xlsx is a zip — an OLE compound container is
// either an encrypted OOXML package (named error, straight to human review;
// never decrypted — the owner's standing rule, no password handling exists
// in this module by construction) or a legacy binary workbook (ticket 12
// scope; named error here). Fail closed, never "nothing found".
//
// Header-row semantics (spreadsheetHeaderSearchRows): rows listed in the
// option (default [1]) are scanned for field-class keywords; data cells
// under a matching column are additionally scanned with that category's
// canon regexes (guards relaxed — the header is the context). Applied in
// the exceljs path only: the zip-level fallback sees bare shared strings
// with no cell context, so it cannot attribute a string to a column — the
// receipt says so instead of pretending.
//
// The engine runs per cell (rules + NER through the normal scrubText seam)
// with the workbook ledger passed per call, so the mapping is unified
// across sheets regardless of how the caller built the engine.

import JSZip from "jszip";
import ExcelJS from "exceljs";
import { Buffer } from "node:buffer";
import { posix } from 'node:path';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';

import { verifyCellTerms } from "../verify/cells.ts";
import { defaultVaultRoot } from "../dist/vault.ts";
import { defaultRulesStorePath, loadRulesStore } from "../rules/custom.ts";
import { loadCanon, type Canon } from "../rules/canon.ts";
import type { Mode } from "../modes.ts";
import { CodeLedger } from "../ledger/ledger.ts";
import { spliceChanges } from "./text.ts";
import {
  applyInPlace,
  spansToChanges,
  type DocxChange,
  type WtNode,
  type WritebackSpan,
} from "./docx.ts";
import {
  headerColumnSemantics,
  renderHeaderHitSpan,
  structuralSpansForCell,
  type TableHeaderColumnReceipt,
} from "./table-header.ts";

// ─── engine seam ─────────────────────────────────────────────────────────────

// The engine satisfies this structurally: scrubText accepts {ledger} (the
// ticket-10 ScrubTextOptions seam), the receipt carries the mode, and the
// result carries the ledger used.
export interface SpreadsheetSpanSource {
  scrubText(
    text: string,
    options?: { ledger?: CodeLedger; locator?: string; cell?: boolean },
  ): Promise<{
    text: string;
    receipt: { spans: WritebackSpan[]; mode: string };
    ledger: CodeLedger;
  }>;
}

// ─── container checks (fail-closed, named) ───────────────────────────────────

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

/** A plain xlsx is a zip — an OLE compound container is either an encrypted
 *  OOXML package (EncryptedPackage stream; named error, never decrypted) or
 *  a legacy binary workbook (ticket 12 scope; named error here). */
export function assertPlainXlsxContainer(input: Uint8Array): void {
  if (input.length < 8) throw new Error("xlsx_empty_input");
  for (let i = 0; i < 8; i += 1) {
    if (input[i] !== OLE_MAGIC[i]) return; // not OLE — a zip, fine
  }
  // CFB directory entry names are UTF-16LE; the encrypted OOXML package
  // carries an "EncryptedPackage" stream entry.
  const needle = Buffer.from("EncryptedPackage", "utf16le");
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.indexOf(needle) !== -1) {
    throw new Error("xlsx_encrypted_manual_review");
  }
  throw new Error("xlsx_unsupported_container");
}

// ─── cell value shaping ──────────────────────────────────────────────────────

type CellValue = ExcelJS.CellValue;
type RichTextValue = ExcelJS.CellRichTextValue;
type HyperlinkValue = ExcelJS.CellHyperlinkValue;
type FormulaValue = ExcelJS.CellFormulaValue;
type SharedFormulaValue = ExcelJS.CellSharedFormulaValue;

function isObjectValue(v: CellValue): v is Exclude<CellValue, string | number | boolean | Date | null | undefined> {
  return typeof v === "object" && v !== null && !(v instanceof Date);
}

function isRichText(v: CellValue): v is RichTextValue {
  return isObjectValue(v) && "richText" in v;
}
function isHyperlink(v: CellValue): v is HyperlinkValue {
  return isObjectValue(v) && "hyperlink" in v;
}
function isFormula(v: CellValue): v is FormulaValue {
  return isObjectValue(v) && "formula" in v;
}
function isSharedFormula(v: CellValue): v is SharedFormulaValue {
  return isObjectValue(v) && "sharedFormula" in v;
}

type CellKind =
  | "string"
  | "number"
  | "richtext"
  | "hyperlink"
  | "formula"
  | "shared_formula";

interface CellValueInfo {
  kind: CellKind;
  /** Detection/expected text (rich text concatenated; formula cells carry
   *  the cached string result, "" for non-string results). */
  text: string;
  /** Per-segment texts (richtext only). */
  segments?: string[];
}

/** What a cell carries for detection. Numbers are detected over their
 *  decimal string (an id typed as a number is still an id — de-identification
 *  wins over the numeric type); dates, booleans and error objects are out of
 *  scope. */
export function cellValueInfo(value: CellValue): CellValueInfo | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return value.length > 0 ? { kind: "string", text: value } : null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { kind: "number", text: String(value) }
      : null;
  }
  if (value instanceof Date) return null;
  if (typeof value === "boolean") return null;
  if (isRichText(value)) {
    const segments = value.richText.map((part) => part.text ?? "");
    const text = segments.join("");
    return text.length > 0 ? { kind: "richtext", text, segments } : null;
  }
  if (isHyperlink(value)) {
    const text = typeof value.text === "string" ? value.text : "";
    return text.length > 0 ? { kind: "hyperlink", text } : null;
  }
  if (isFormula(value) || isSharedFormula(value)) {
    const result = (value as FormulaValue | SharedFormulaValue).result;
    const text =
      typeof result === "string"
        ? result
        : typeof result === "number" && Number.isFinite(result)
          ? String(result)
          : "";
    return { kind: isFormula(value) ? "formula" : "shared_formula", text };
  }
  return null; // error objects and anything else
}

/** Cut a replacement across rich-text segments: a change may span segment
 *  boundaries (detection ran on the concatenated text); each segment keeps
 *  its formatting and receives its positional slice of the replacement, so
 *  the concatenation is exactly the sanitized text. */
function applyChangesToSegments(
  segments: readonly string[],
  changes: readonly DocxChange[],
): string[] {
  const out: string[] = [];
  let pos = 0;
  for (const seg of segments) {
    const segEnd = pos + seg.length;
    let built = "";
    let cursor = pos;
    for (const change of changes) {
      if (change.end <= cursor) continue;
      if (change.start >= segEnd) break;
      const a = Math.max(change.start, cursor);
      const b = Math.min(change.end, segEnd);
      if (b > a) {
        built += seg.slice(cursor - pos, a - pos);
        built += change.replacement.slice(a - change.start, b - change.start);
        cursor = b;
      }
    }
    built += seg.slice(cursor - pos);
    out.push(built);
    pos = segEnd;
  }
  return out;
}

// ─── receipts ────────────────────────────────────────────────────────────────

export interface XlsxWritebackReceipt {
  hiddenFieldsScanned?: number;
  customPropertiesRemoved?: boolean;
  hyperlinksRemoved?: number;
  residualPolicy?: 'reviewed_occurrences';
  rulesApplied?: { spreadsheetHeaderSearchRows: readonly number[]; source: "store" | "parameter" | "default"; storeRules: boolean; headerSemanticsApplied: boolean };
  strategy: "excel_model" | "zip_shared_strings";
  /** Why the exceljs path degraded to the zip-level fallback. */
  fallbackReason?: string;
  sheets: number;
  sheetNames: string[];
  cellsScanned: number;
  cellsChanged: number;
  changesApplied: number;
  /** Formula cells that kept their formula text (structure-kept evidence). */
  formulaCells: number;
  /** String literals sanitized inside formulas. */
  formulaLiteralsEdited: number;
  /** Cached string results sanitized (static viewers never see them). */
  cachedValuesSanitized: number;
  /** Numeric cells rewritten as text. */
  numericTypeChanged: number;
  headerColumns: TableHeaderColumnReceipt[];
  /** Extra spans contributed by the header semantics. */
  headerHits: number;
  mergesBefore: number;
  mergesAfter: number;
  zipEntriesBefore: number;
  zipEntriesAfter: number;
  /** Input entries missing from the output (exceljs verification). */
  entriesLost: string[];
  /** Zip-level path: shared-string items edited / total (face 1 of 3). */
  sharedStringsReplaced: number;
  sharedStringsTotal: number;
  /** Zip-level path: inlineStr cell items replaced / total (face 3 of 3,
   *  ticket F8 — the sheet-XML face the fallback previously left untouched
   *  and only counted). 0/0 on the exceljs model path (no zip faces there). */
  inlineStringsReplaced: number;
  inlineStringsTotal: number;
  /** Zip-level honesty: inline strings left untouched. The zip path covers
   *  the inlineStr face since ticket F8, so 0 — nonzero would be a leak. */
  inlineStringsLeft: number;
  /** What the strategy covered (honest coverage statement). */
  coverage: string;
  /** Detected surfaces still present in the output texts. */
  residualHits: number;
  /** Structure verification passed (entries + content round trip). */
  structurePreserved: boolean;
}

export interface ScrubXlsxResult {
  xlsx: Uint8Array;
  writeback: XlsxWritebackReceipt;
  /** The workbook-scoped ledger (restore: ledger.restore over sanitized
   *  cell texts). */
  ledger: CodeLedger;
}

export interface ScrubXlsxOptions {
  /** Review-only instructions, cross-cell output check after workbook reload. */
  mandatoryTerms?: readonly string[];
  /** Replay distinct human decisions for identical values in different cells. */
  occurrenceReview?: boolean;
  storeRules?: boolean;
  rulesStorePath?: string;
  /** Force the path (excel_model default; zip_shared_strings skips the
   *  model path entirely). */
  strategy?: "excel_model" | "zip_shared_strings";
  /** 1-based header row indices per sheet (the zero-trust vendor's
   *  spreadsheetHeaderSearchRows idea). Default [1]. */
  spreadsheetHeaderSearchRows?: readonly number[];
  /** Workbook-scoped ledger; default a fresh one for this call. Pass a
   *  shared one for project-level cross-file consistency. */
  ledger?: CodeLedger;
  /** File label for ledger occurrence bookkeeping. */
  file?: string;
}

function headerRowSet(rows: readonly number[] | undefined): Set<number> {
  const set = new Set<number>();
  for (const row of rows ?? [1]) {
    if (!Number.isInteger(row) || row < 1) {
      throw new Error(`xlsx_bad_header_row: ${String(row)}`);
    }
    set.add(row);
  }
  return set;
}

// ─── exceljs path (primary) ──────────────────────────────────────────────────

interface CellPlan {
  sheetIndex: number;
  address: string;
  expectedKind: "string" | "richtext" | "hyperlink" | "number";
  /** Expected sanitized text (segments concatenated for richtext). */
  expected: string;
  expectedSegments?: string[];
}

interface FormulaPlan {
  sheetIndex: number;
  address: string;
  isShared: boolean;
  expectedFormula: string;
  /** Expected cached-result text ("" when the result is not a string). */
  expectedResultText: string;
}

interface EditStats {
  movedNotes: Map<string,string>;
  hyperlinksRemoved:number;
  hiddenChecks: { kind: 'property'|'header'|'note'|'link'|'validation'; field:string; sheetIndex:number; address:string; expected:string }[];
  headerColumns: TableHeaderColumnReceipt[];
  headerHits: number;
  changesApplied: number;
  cellsChanged: number;
  cellsScanned: number;
  numericTypeChanged: number;
  cachedValuesSanitized: number;
  formulaCells: number;
  formulaLiteralsEdited: number;
  mergesBefore: number;
  /** Original surfaces of every applied change (residual check). */
  surfaces: string[];
  sheetNames: string[];
  mergesAfter: number[];
}

// Pinned ExcelJS XML parsers also expose surfaces its workbook loader drops.
async function readXlsxPart(zip:JSZip,kind:string,name:string):Promise<any> {
  const part=zip.file(name);if(!part) throw new Error('xlsx_part_relationship_invalid');
  const Parser=createRequire(import.meta.url)(`exceljs/lib/xlsx/xform/${kind}-xform.js`);
  return new Parser().parseStream(Readable.from([await part.async('string')]));
}

// ExcelJS 4.4 recognizes only an xdr:wsDr root, xl/commentsN.xml and
// xl/drawings/vmlDrawingN.vml. Normalize those spellings in memory only.
// The real drawing, labels and links still pass through addReviewedCharts.
async function excelInput(input:Uint8Array, zip:JSZip, charts:boolean, moved:Map<string,string>) {
  const names=Object.keys(zip.files);
  const notes=names.some(name=>/^xl\/comments\/comment\d+\.xml$/.test(name));
  if(!charts && !notes)return input;
  let changed=false;
  for(const name of names){
    const part=zip.file(name);
    if(!part)continue;
    if(charts && /^xl\/drawings\/drawing\d+\.xml$/.test(name)){
      const xml=await part.async('string');
      if(!/<wsDr\s/.test(xml))continue;
      const root='<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"';
      zip.file(name,xml.replace(/<wsDr(?=\s)/,root).replace('</wsDr>','</xdr:wsDr>'));
      changed=true;
    }
    if(!notes)continue;
    const sheet=/^xl\/worksheets\/_rels\/sheet(\d+)\.xml\.rels$/.exec(name);
    if(!sheet)continue;
    const links=await readXlsxPart(zip,'core/relationships',name);
    let updated=false;
    for(const link of links){
      const note=/^(?:\/xl|\.\.)\/comments\/comment\d+\.xml$/.test(link.Target);
      if(!note && !/^(?:\/xl|\.\.)\/drawings\/commentsDrawing\d+\.vml$/.test(link.Target))continue;
      const type=note?'comments':'vmlDrawing';
      const original=link.Target.replace(/^(?:\/xl|\.\.)\//,'xl/');
      const next=note?'comments'+sheet[1]+'.xml':'drawings/vmlDrawing'+sheet[1]+'.vml';
      const file=zip.file(original);
      if(!file || link.TargetMode || link.Type!=='http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type ||
        zip.file('xl/'+next))throw Error('xlsx_comment_reference_invalid');
      let xml=await file.async('string');
      // ExcelJS ignores plain <t> children, but reads the equivalent rich run.
      if(note)xml=xml.replace(/<text>\s*(<t(?:\s[^>]*)?>[^<]*<\/t>)\s*<\/text>/g,'<text><r>$1</r></text>');
      zip.file('xl/'+next,xml);
      zip.remove(original);
      moved.set(original,'xl/'+next);
      link.Target='../'+next;
      updated=true;
    }
    if(updated){
      const Relationships=createRequire(import.meta.url)('exceljs/lib/xlsx/xform/core/relationships-xform.js');
      zip.file(name,new Relationships().toXml(links));
      changed=true;
    }
  }
  return changed ? zip.generateAsync({type:'uint8array'}) : input;
}

async function editViaExcelModel(
  input: Uint8Array,
  engine: SpreadsheetSpanSource,
  options: ScrubXlsxOptions,
  ledger: CodeLedger,
  canon: Canon,
): Promise<{ output: Uint8Array; plan: CellPlan[]; formulas: FormulaPlan[]; stats: EditStats }> {
  const wb = new ExcelJS.Workbook();
  const sourceZip=await JSZip.loadAsync(input);
  const charts=!!options.occurrenceReview && Object.keys(sourceZip.files).some(name=>/^xl\/charts\/chart\d+\.xml$/.test(name));
  const movedNotes=new Map<string,string>();
  await wb.xlsx.load(await excelInput(input,sourceZip,charts,movedNotes) as unknown as ExcelJS.Buffer);
  // The pinned ExcelJS 4.4 loader drops notes on empty cells. Reuse its own
  // XML parsers to restore those notes through actual package relationships.
  const workbook=await readXlsxPart(sourceZip,'book/workbook','xl/workbook.xml');
  const workbookRels=await readXlsxPart(sourceZip,'core/relationships','xl/_rels/workbook.xml.rels');
  const noteCells=new Map<ExcelJS.Worksheet,Set<ExcelJS.Cell>>();
  const sheetRelationshipParts=new Map<ExcelJS.Worksheet,string>();
  const removedLinkSheets=new Set<ExcelJS.Worksheet>();
  for(const sheet of workbook.sheets) {
    const relation=workbookRels.find((rel:{Id:string})=>rel.Id===sheet.rId);
    if(!relation) throw new Error('xlsx_sheet_relationship_invalid');
    const path=relation.Target.startsWith('/')?relation.Target.slice(1):posix.normalize(posix.join('xl',relation.Target));
    const ws=wb.getWorksheet(sheet.name);if(!ws) throw new Error('xlsx_sheet_relationship_invalid');
    const sheetModel=await readXlsxPart(sourceZip,'sheet/worksheet',path);
    for(const link of sheetModel.hyperlinks??[]) {
      const cell=ws.getCell(link.address);
      if(isHyperlink(cell.value)&&link.tooltip) cell.value={...cell.value,tooltip:link.tooltip};
    }
    const relPath=posix.join(posix.dirname(path),'_rels',posix.basename(path)+'.rels');
    sheetRelationshipParts.set(ws,relPath);
    if(!sourceZip.file(relPath)) continue;
    const relations=await readXlsxPart(sourceZip,'core/relationships',relPath);
    const comments=relations.find((rel:{Type:string})=>rel.Type.endsWith('/comments'));
    if(!comments) continue;
    const resolvePart=(target:string)=>target.startsWith('/')?target.slice(1):posix.normalize(posix.join(posix.dirname(path),target));
    const notes=await readXlsxPart(sourceZip,'comment/comments',resolvePart(comments.Target));
    const drawing=relations.find((rel:{Type:string})=>rel.Type.endsWith('/vmlDrawing'));
    const shapes=drawing?await readXlsxPart(sourceZip,'comment/vml-notes',resolvePart(drawing.Target)):undefined;
    for(const [index,comment] of notes.comments.entries()) {
      if(!/^[A-Z]{1,3}[1-9][0-9]*$/.test(comment.ref)) throw new Error('xlsx_comment_reference_invalid');
      const cell=ws.getCell(comment.ref);
      if(movedNotes.size && (!comment.note?.texts?.length || noteCells.get(ws)?.has(cell)))throw Error('xlsx_comment_reference_invalid');
      if(!cell.note) cell.note={...comment.note,...shapes?.comments[index]};
      if(!noteCells.has(ws)) noteCells.set(ws,new Set());
      noteCells.get(ws)!.add(cell);
    }
  }

  const headerRows = headerRowSet(options.spreadsheetHeaderSearchRows);
  const stats: EditStats = {
    movedNotes,
    hyperlinksRemoved:0,
    hiddenChecks: [],
    headerColumns: [],
    headerHits: 0,
    changesApplied: 0,
    cellsChanged: 0,
    cellsScanned: 0,
    numericTypeChanged: 0,
    cachedValuesSanitized: 0,
    formulaCells: 0,
    formulaLiteralsEdited: 0,
    mergesBefore: 0,
    surfaces: [],
    sheetNames: wb.worksheets.map((ws) => ws.name),
    mergesAfter: [],
  };

  // Header semantics per sheet (row scan first — data cells need the map).
  interface Semantics {
    columns: Map<
      number,
      { category: string; keyword: string; structural: boolean; applied: boolean }
    >;
  }
  const semanticsBySheet = new Map<number, Semantics>();
  for (const ws of wb.worksheets) {
    const semantics: Semantics = { columns: new Map() };
    for (const rowNumber of headerRows) {
      ws.getRow(rowNumber).eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const info = cellValueInfo(cell.value);
        if (info === null || info.kind !== "string") return;
        const headerText = info.text.trim();
        const sem = headerColumnSemantics(headerText, canon);
        if (sem === null || semantics.columns.has(colNumber)) return;
        semantics.columns.set(colNumber, {
          category: sem.hit.category,
          keyword: sem.hit.keyword,
          structural: sem.structural,
          applied: sem.applied,
        });
        stats.headerColumns.push({
          locator: ws.name,
          column: ws.getColumn(colNumber).letter,
          row: rowNumber,
          keyword: sem.hit.keyword,
          category: sem.hit.category,
          structural: sem.structural,
          applied: sem.applied,
        });
      });
    }
    semanticsBySheet.set(ws.id, semantics);
  }

  // Collect the walk once (eachCell callbacks are synchronous); processing
  // is a sequential await loop so every cell can reach the engine.
  interface Item {
    wsIndex: number;
    ws: ExcelJS.Worksheet;
    cell: ExcelJS.Cell;
    rowNumber: number;
    colNumber: number;
    info: CellValueInfo;
    sem: { category: string; keyword: string; structural: boolean; applied: boolean } | undefined;
  }
  const items: Item[] = [];
  for (const [wsIndex, ws] of wb.worksheets.entries()) {
    stats.mergesBefore += ws.model.merges?.length ?? 0;
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        // Covered cells read and write the master's value in ExcelJS.
        // Review it once at its real address, retaining each distinct note.
        if (cell.master !== cell) return;
        const info = cellValueInfo(cell.value);
        if (info === null) return;
        const isHeaderRow = headerRows.has(rowNumber);
        const semantics = semanticsBySheet.get(ws.id)!;
        const sem =
          !isHeaderRow && info.kind !== "formula" && info.kind !== "shared_formula"
            ? semantics.columns.get(colNumber)
            : undefined;
        items.push({ wsIndex, ws, cell, rowNumber, colNumber, info, sem });
      });
    });
  }

  const plan: CellPlan[] = [];
  const formulas: FormulaPlan[] = [];
  // The engine's mode (from its receipt) drives header-hit rendering; every
  // scrub call reports the same mode, so the first one pins it.
  let mode: Mode = "alias";

  // One scrub pass per distinct text, cached across the workbook: the ledger
  // dedupes surfaces, so identical strings render identically in every cell
  // (same mechanism as the zip-level path's scrubZipItem cache) — repeated
  // roster values skip the per-cell engine round trip, the dominant xlsx
  // cost. Consumers never mutate the cached arrays (the per-cell path copies
  // before sorting; formula/cached paths only iterate).
  const textCache = new Map<string, { changes: DocxChange[]; spans: WritebackSpan[] }>();
  const scrubCell = async (
    text: string, locator?: string,
  ): Promise<{ changes: DocxChange[]; spans: WritebackSpan[] }> => {
    const cached = options.occurrenceReview ? undefined : textCache.get(text);
    if (cached !== undefined) return cached;
    const result = await engine.scrubText(text, { ledger, locator, cell: true });
    mode = result.receipt.mode as Mode;
    const spans = result.receipt.spans as WritebackSpan[];
    const entry = { changes: spansToChanges(text, spans), spans };
    textCache.set(text, entry);
    return entry;
  };

  // These values survive in a saved workbook even when no visible cell has PII.
  // Use the same engine and ledger, and expose each occurrence to native review.
  const hidden = async (value:string, locator:string) => {
    const result=await scrubCell(value,locator);
    for(const change of result.changes) stats.surfaces.push(value.slice(change.start,change.end));
    stats.changesApplied+=result.changes.length;
    return spliceChanges(value,result.changes);
  };
  // An Excel string escapes embedded quotes by doubling them. The cell
  // formula and the dropdown formula use the same literal syntax.
  const formulaText = async (formula:string, locator:string) => {
    let cursor=0, out="";
    for (const literal of formula.matchAll(/"((?:[^"]|"")*)"/g)) {
      const body=literal[1]!.replace(/""/g,'"');
      if (!body) continue;
      const edits=stats.changesApplied;
      const changed=await hidden(body,`${locator} 公式常量 ${literal.index+1}`);
      if (changed===body) continue;
      stats.formulaLiteralsEdited+=stats.changesApplied-edits;
      out+=formula.slice(cursor,literal.index+1)+changed.replace(/"/g,'""');
      cursor=literal.index+literal[0].length-1;
    }
    return out+formula.slice(cursor);
  };
  for(const field of ['creator','lastModifiedBy','title','subject','description','keywords','category','company','manager'] as const) {
    const original=wb[field];
    if(typeof original==='string' && original.length) {
      const expected=await hidden(original,`工作簿属性 ${field}`); wb[field]=expected;
      stats.hiddenChecks.push({kind:'property',field,sheetIndex:-1,address:'',expected});
    }
  }
  for(const [sheetIndex,ws] of wb.worksheets.entries()) {
    const name=await hidden(ws.name,`工作表 ${sheetIndex+1} 名称`);
    if(name!==ws.name) throw new Error('xlsx_sheet_name_sensitive_review_required');
    for(const field of ['oddHeader','oddFooter','evenHeader','evenFooter','firstHeader','firstFooter'] as const) {
      const value=ws.headerFooter?.[field];
      if(typeof value==='string' && value.length) {
        const expected=await hidden(value,`工作表 ${sheetIndex+1} ${field}`); ws.headerFooter[field]=expected;
        stats.hiddenChecks.push({kind:'header',field,sheetIndex,address:'',expected});
      }
    }
    // Excel stores prompts and dropdowns separately from cells. Empty
    // cells with a validation do not appear in eachRow. ExcelJS shares
    // the same object over ranges, so edit each rule once.
    const validations=(ws as ExcelJS.Worksheet & {
      dataValidations:{model:Record<string,ExcelJS.DataValidation>}
    }).dataValidations.model;
    const seen=new Set<ExcelJS.DataValidation>();
    for (const [address,rule] of Object.entries(validations)) {
      if (!rule || seen.has(rule)) continue;
      seen.add(rule);
      const locator=`工作表 ${sheetIndex+1}!${address} 数据验证`;
      for (const field of ['prompt','promptTitle','error','errorTitle'] as const) {
        const value=rule[field];
        if (!value) continue;
        const expected=await hidden(value,locator);
        rule[field]=expected;
        stats.hiddenChecks.push({kind:'validation',field,sheetIndex,address,expected});
      }
      for (const [i,value] of (rule.formulae??[]).entries()) {
        if (typeof value!=='string'||!value.includes('"')) continue;
        const expected=await formulaText(value,locator);
        rule.formulae[i]=expected;
        stats.hiddenChecks.push({kind:'validation',field:String(i),sheetIndex,address,expected});
      }
    }
    const cells=new Set(noteCells.get(ws));
    ws.eachRow(row=>row.eachCell(cell=>{if(cell.note || isHyperlink(cell.value)) cells.add(cell);}));
    for(const cell of cells) {
      if(cell.note) {
        const note=cell.note;
        const segments=typeof note==='string'?[note]:(note.texts??[]).map(part=>part.text??'');
        const original=segments.join(''); const edited=await scrubCell(original,`工作表 ${sheetIndex+1}!${cell.address} 批注`);
        const expectedSegments=applyChangesToSegments(segments,edited.changes);
        if(typeof note==='string') cell.note=expectedSegments.join('');
        else cell.note={...note,texts:(note.texts??[]).map((part,index)=>({...part,text:expectedSegments[index]!}))};
        stats.changesApplied+=edited.changes.length;
        for(const change of edited.changes) stats.surfaces.push(original.slice(change.start,change.end));
        stats.hiddenChecks.push({kind:'note',field:'',sheetIndex,address:cell.address,expected:expectedSegments.join('')});
      }
      if(cell.master===cell && isHyperlink(cell.value)) {
        const value=cell.value;
        if(!/^(https?:|mailto:|#)/i.test(value.hyperlink)) throw new Error('xlsx_external_resource_review_required');
        const expected=await hidden(value.hyperlink,`工作表 ${sheetIndex+1}!${cell.address} 链接目标`);
        const removed=expected!==value.hyperlink&&!/^(https?:|mailto:|#)/i.test(expected);
        cell.value=removed?value.text:{...value,hyperlink:expected};
        if(removed) {stats.hyperlinksRemoved++;removedLinkSheets.add(ws);}
        stats.hiddenChecks.push({kind:'link',field:'hyperlink',sheetIndex,address:cell.address,expected:removed?'':expected});
        if(value.tooltip) {
          const tooltip=await hidden(value.tooltip,`工作表 ${sheetIndex+1}!${cell.address} 链接提示`);
          if(!removed) cell.value={...cell.value as HyperlinkValue,tooltip};
          stats.hiddenChecks.push({kind:'link',field:'tooltip',sheetIndex,address:cell.address,expected:removed?'':tooltip});
        }
      }
    }
  }

  for (const item of items) {
    const { ws, cell, info } = item;
    const locator = `工作表 ${item.wsIndex+1}!${cell.address}`;
    stats.cellsScanned += 1;

    if (info.kind === "formula" || info.kind === "shared_formula") {
      const value = cell.value as FormulaValue | SharedFormulaValue;
      const isShared = info.kind === "shared_formula";
      const formula = isShared ? undefined : (value as FormulaValue).formula;
      stats.formulaCells += 1;
      const fplan: FormulaPlan = {
        sheetIndex: item.wsIndex,
        address: cell.address,
        isShared,
        expectedFormula: formula ?? "",
        expectedResultText: info.text,
      };
      formulas.push(fplan);

      if (!isShared && formula !== undefined) {
        const out=await formulaText(formula,locator);
        if (out !== formula) {
          fplan.expectedFormula = out;
          cell.value = { formula: out, result: (value as FormulaValue).result } as CellValue;
        }
      }
      if (info.text.length > 0) {
        // Cached string result: sanitized so static viewers never carry the
        // surface; recalculation reproduces it from the sanitized inputs.
        const scrubbed = await scrubCell(info.text, `${locator} 公式缓存`);
        if (scrubbed.changes.length > 0) {
          const sanitized = spliceChanges(info.text, scrubbed.changes);
          fplan.expectedResultText = sanitized;
          // Read the formula back from the cell model: the literal edit (if
          // any) already replaced it — never resurrect the original here.
          const current = cell.value as FormulaValue | SharedFormulaValue;
          cell.value = isShared
            ? ({ sharedFormula: (current as SharedFormulaValue).sharedFormula, result: sanitized } as CellValue)
            : ({ formula: (current as FormulaValue).formula, result: sanitized } as CellValue);
          stats.cachedValuesSanitized += 1;
          stats.changesApplied += scrubbed.changes.length;
          stats.cellsChanged += 1;
          for (const change of scrubbed.changes) {
            stats.surfaces.push(info.text.slice(change.start, change.end));
          }
        }
      }
      continue;
    }

    const scrubbed = await scrubCell(info.text, locator);
    const cellChanges = [...scrubbed.changes];

    // Header semantics: structural scan of the semantic category, guards
    // relaxed; engine hits win overlaps.
    if (item.sem !== undefined && item.sem.structural) {
      const structural = structuralSpansForCell(canon, item.sem.category, info.text);
      const rendered = structural
        .map((span) =>
          renderHeaderHitSpan({
            canon,
            mode,
            ledger,
            cellText: info.text,
            start: span.start,
            end: span.end,
            category: item.sem!.category,
            file: options.file,
          }),
        )
        .filter((hit): hit is NonNullable<typeof hit> => hit !== null)
        .filter(
          (hit) =>
            !cellChanges.some((c) => hit.start < c.end && c.start < hit.end),
        );
      for (const hit of rendered) {
        cellChanges.push({
          start: hit.start,
          end: hit.end,
          replacement: hit.action === "code" ? hit.code! : hit.replacement!,
        });
        stats.headerHits += 1;
        stats.surfaces.push(info.text.slice(hit.start, hit.end));
      }
      cellChanges.sort((a, b) => a.start - b.start);
    }

    const expected =
      cellChanges.length > 0 ? spliceChanges(info.text, cellChanges) : info.text;
    if (cellChanges.length > 0) {
      stats.changesApplied += cellChanges.length;
      stats.cellsChanged += 1;
      for (const change of cellChanges) {
        stats.surfaces.push(info.text.slice(change.start, change.end));
      }
    }

    if (info.kind === "string") {
      if (cellChanges.length > 0) cell.value = expected;
      plan.push({
        sheetIndex: item.wsIndex,
        address: cell.address,
        expectedKind: "string",
        expected,
      });
    } else if (info.kind === "number") {
      if (cellChanges.length > 0) {
        cell.value = expected; // numeric -> text: honest de-identification
        stats.numericTypeChanged += 1;
      }
      plan.push({
        sheetIndex: item.wsIndex,
        address: cell.address,
        expectedKind: cellChanges.length > 0 ? "string" : "number",
        expected,
      });
    } else if (info.kind === "richtext") {
      const rich = (cell.value as RichTextValue).richText;
      const expectedSegments = applyChangesToSegments(info.segments!, cellChanges);
      if (cellChanges.length > 0) {
        cell.value = {
          richText: rich.map((part, index) => ({
            ...part,
            text: expectedSegments[index] ?? part.text ?? "",
          })),
        } as CellValue;
      }
      plan.push({
        sheetIndex: item.wsIndex,
        address: cell.address,
        expectedKind: "richtext",
        expected: expectedSegments.join(""),
        expectedSegments,
      });
    } else if (info.kind === "hyperlink") {
      if(!isHyperlink(cell.value)) cell.value=expected;
      else if (cellChanges.length > 0) {
        const hl = cell.value as HyperlinkValue;
        cell.value = { ...hl, text: expected } as CellValue;
      }
      plan.push({
        sheetIndex: item.wsIndex,
        address: cell.address,
        expectedKind: "hyperlink",
        expected,
      });
    }
  }

  stats.mergesAfter = wb.worksheets.map((ws) => ws.model.merges?.length ?? 0);
  let output = (await wb.xlsx.writeBuffer()) as unknown as Uint8Array;
  if(removedLinkSheets.size) {
    const outputZip=await JSZip.loadAsync(output);
    for(const ws of removedLinkSheets) {
      const name=sheetRelationshipParts.get(ws)!;
      if(outputZip.file(name)) continue;
      const relations=await readXlsxPart(sourceZip,'core/relationships',name);
      // ExcelJS omits the part after its last hyperlink is removed. Keep an
      // empty part so strict package-preservation checks still apply to it.
      if(relations.every((rel:{Type:string})=>rel.Type==='http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink')) {
        outputZip.file(name,'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
      }
    }
    output=await outputZip.generateAsync({type:'uint8array'});
  }
  if(charts) {
    const { addReviewedCharts } = await import("./xlsx-charts.ts");
    output = await addReviewedCharts(sourceZip, output, stats.sheetNames, hidden);
  }
  if (options.occurrenceReview && Object.keys(sourceZip.files).some(name => /^xl\/media\/image\d+\.(png|jpe?g)$/i.test(name))) {
    const { restorePictureTransforms } = await import("./xlsx-pictures.ts");
    output = await restorePictureTransforms(sourceZip, output);
  }
  return { output, plan, formulas, stats };
}

// ─── exceljs path verification ───────────────────────────────────────────────

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Entries the model path may legitimately drop: the calculation chain is a
 *  derived index Excel rebuilds on open — content, not structure. */
const TOLERATED_LOST_ENTRIES = new Set(["xl/calcChain.xml", "docProps/custom.xml"]);

async function verifyExcelModelOutput(
  input: Uint8Array,
  output: Uint8Array,
  plan: readonly CellPlan[],
  formulas: readonly FormulaPlan[],
  stats: EditStats,
  mandatoryTerms?: readonly string[],
): Promise<{
  ok: true;
  entriesBefore: number;
  entriesAfter: number;
  outputText: string;
} | {
  ok: false;
  reason: string;
  lost: string[];
  entriesBefore: number;
  entriesAfter: number;
}> {
  let zipIn: JSZip;
  let zipOut: JSZip;
  try {
    zipIn = await JSZip.loadAsync(input);
    zipOut = await JSZip.loadAsync(output);
  } catch {
    return { ok: false, reason: "zip_reparse_failed", lost: [], entriesBefore: 0, entriesAfter: 0 };
  }
  const inNames: string[] = [];
  zipIn.forEach((path, entry) => {
    if (!entry.dir) inNames.push(path);
  });
  const outNames: string[] = [];
  zipOut.forEach((path, entry) => {
    if (!entry.dir) outNames.push(path);
  });
  const lost = inNames.filter(
    (name) =>
      !outNames.includes(stats.movedNotes.get(name)??name) && !TOLERATED_LOST_ENTRIES.has(name),
  );
  if (lost.length > 0) {
    return { ok: false, reason: "entries_lost", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
  }

  // Content round trip: reload the output workbook and compare every
  // scanned cell's text and every formula's structure against expectations.
  let wbOut: ExcelJS.Workbook;
  try {
    wbOut = new ExcelJS.Workbook();
    await wbOut.xlsx.load(output as unknown as ExcelJS.Buffer);
  } catch (error) {
    return {
      ok: false,
      reason: `reload_failed:${error instanceof Error ? error.message : String(error)}`,
      lost,
      entriesBefore: inNames.length, entriesAfter: outNames.length,
    };
  }
  if (mandatoryTerms?.length) verifyCellTerms(wbOut, mandatoryTerms);
  if (wbOut.worksheets.length !== stats.sheetNames.length) {
    return { ok: false, reason: "sheet_count_diff", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
  }
  for (const [index, name] of stats.sheetNames.entries()) {
    if (wbOut.worksheets[index]!.name !== name) {
      return { ok: false, reason: "sheet_names_diff", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
    }
    const before = (stats.mergesAfter[index] ?? 0);
    const after = wbOut.worksheets[index]!.model.merges?.length ?? 0;
    if (before !== after) {
      return { ok: false, reason: "merges_diff", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
    }
  }

  const outputTexts: string[] = [];
  for(const record of stats.hiddenChecks) {
    const ws=wbOut.worksheets[record.sheetIndex];
    const cell=ws?.getCell(record.address || 'A1');
    let actual:unknown;
    if(record.kind==='property') actual=wbOut[record.field as keyof ExcelJS.Workbook];
    else if(record.kind==='header') actual=ws?.headerFooter?.[record.field as keyof ExcelJS.HeaderFooter];
    else if(record.kind==='validation') {
      const rule=cell?.dataValidation;
      actual=/^\d+$/.test(record.field) ? rule?.formulae?.[Number(record.field)] : rule?.[record.field as keyof ExcelJS.DataValidation];
    }
    else if(record.kind==='note') {
      const comments=await readXlsxPart(zipOut,'comment/comments',`xl/comments${ws!.id}.xml`);
      const note=comments.comments.find((comment:{ref:string})=>comment.ref===record.address)?.note;
      actual=(note?.texts??[]).map((part:{text?:string})=>part.text??'').join('');
    } else if(record.field==='tooltip') {
      const model=await readXlsxPart(zipOut,'sheet/worksheet',`xl/worksheets/sheet${ws!.id}.xml`);
      actual=model.hyperlinks?.find((link:{address:string})=>link.address===record.address)?.tooltip??'';
    } else actual=cell&&isHyperlink(cell.value)?cell.value.hyperlink:'';
    if(actual!==record.expected) return {ok:false,reason:'hidden_field_roundtrip_mismatch',lost,entriesBefore:inNames.length,entriesAfter:outNames.length};
    outputTexts.push(record.expected);
  }
  for (const record of plan) {
    const ws = wbOut.worksheets[record.sheetIndex];
    if (ws === undefined) {
      return { ok: false, reason: "sheet_missing", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
    }
    const cell = ws.getCell(record.address);
    const info = cellValueInfo(cell.value);
    const actual =
      info === null
        ? ""
        : info.kind === "richtext"
          ? (info.segments ?? []).join("")
          : info.text;
    if (actual !== record.expected) {
      return { ok: false, reason: "cell_roundtrip_mismatch", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
    }
    outputTexts.push(actual);
  }
  for (const record of formulas) {
    const ws = wbOut.worksheets[record.sheetIndex];
    const cell = ws!.getCell(record.address);
    const value = cell.value;
    if (record.isShared) {
      if (
        typeof value !== "object" ||
        value === null ||
        value instanceof Date ||
        !("sharedFormula" in value)
      ) {
        return { ok: false, reason: "formula_structure_lost", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
      }
    } else {
      if (
        typeof value !== "object" ||
        value === null ||
        value instanceof Date ||
        !("formula" in value)
      ) {
        return { ok: false, reason: "formula_structure_lost", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
      }
      if ((value as FormulaValue).formula !== record.expectedFormula) {
        return { ok: false, reason: "formula_roundtrip_mismatch", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
      }
    }
    const info = cellValueInfo(cell.value);
    if ((info?.text ?? "") !== record.expectedResultText) {
      return { ok: false, reason: "formula_result_mismatch", lost, entriesBefore: inNames.length, entriesAfter: outNames.length };
    }
  }
  return { ok: true, entriesBefore: inNames.length, entriesAfter: outNames.length, outputText: outputTexts.join("\n") };
}

// ─── zip-level path (fallback): sharedStrings / formula / inlineStr faces ────

export interface SharedStringsScan {
  /** Concatenated text of every <t> under every <si>. */
  text: string;
  nodes: WtNode[];
  /** Text-flow [start, end) of each <si> item, in document order. */
  siRanges: Array<{ start: number; end: number }>;
}

/** Scan xl/sharedStrings.xml: every <t> leaf becomes a WtNode-shaped text
 *  node (per-character raw offsets, entities decoded), siRanges carries the
 *  text-flow bounds of each <si> so strings can be scrubbed per item. The
 *  shape matches docx.ts's applyInPlace, which is reused verbatim for the
 *  splice. */
export function scanSharedStrings(raw: string): SharedStringsScan {
  const text: string[] = [];
  const nodes: WtNode[] = [];
  const siRanges: Array<{ start: number; end: number }> = [];
  let inSi = false;
  let cur: WtNode | null = null;
  let i = 0;
  const isNamedTag = (tag: string, name: string): boolean =>
    tag === `<${name}>` || tag === `</${name}>` ||
    tag.startsWith(`<${name}>`) ||
    new RegExp(`^<${name}[\\s/>]`).test(tag) ||
    tag === `</${name}>`;

  while (i < raw.length) {
    const ch = raw[i];
    if (ch !== "<") {
      if (cur !== null) {
        if (ch === "&") {
          const entity = decodeSharedEntity(raw, i);
          if (entity === null) throw new Error("xlsx_sst_bad_entity");
          text.push(entity.char);
          cur.chars.push({ rawOffset: i, rawLen: entity.rawLen });
          i += entity.rawLen;
        } else {
          text.push(ch);
          cur.chars.push({ rawOffset: i, rawLen: 1 });
          i += 1;
        }
        continue;
      }
      i += 1; // whitespace between tags
      continue;
    }
    const tagEnd = findTagEndShared(raw, i);
    if (tagEnd === -1) throw new Error("xlsx_sst_unterminated_tag");
    const tag = raw.slice(i, tagEnd + 1);
    if (cur !== null) {
      if (tag === "</t>") {
        cur.rawEnd = i;
        cur.docEnd = text.length;
        nodes.push(cur);
        cur = null;
        i = tagEnd + 1;
        continue;
      }
      throw new Error("xlsx_sst_nested_tag_in_t");
    }
    if (isNamedTag(tag, "si") && tag !== "</si>" && !tag.endsWith("/>")) {
      inSi = true;
      siRanges.push({ start: text.length, end: -1 });
    } else if (tag === "</si>") {
      inSi = false;
      const range = siRanges[siRanges.length - 1];
      if (range !== undefined && range.end === -1) range.end = text.length;
    } else if (inSi && (tag === "<t>" || /^<t[\s][^>]*>$/.test(tag))) {
      cur = {
        rawStart: tagEnd + 1,
        rawEnd: -1,
        docStart: text.length,
        docEnd: -1,
        chars: [],
      };
    } else if (inSi && (/^<t\/>$/.test(tag) || /^<t[\s][^>]*\/>$/.test(tag))) {
      nodes.push({
        rawStart: tagEnd + 1,
        rawEnd: tagEnd + 1,
        docStart: text.length,
        docEnd: text.length,
        chars: [],
      });
    }
    i = tagEnd + 1;
  }
  if (cur !== null) throw new Error("xlsx_sst_unclosed_t");
  return { text: text.join(""), nodes, siRanges };
}

function findTagEndShared(raw: string, start: number): number {
  let quote = "";
  for (let j = start + 1; j < raw.length; j += 1) {
    const c = raw[j];
    if (quote !== "") {
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === ">") return j;
  }
  return -1;
}

const SHARED_NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeSharedEntity(
  raw: string,
  i: number,
): { char: string; rawLen: number } | null {
  const semi = raw.indexOf(";", i + 1);
  if (semi === -1 || semi - i > 12) return null;
  const body = raw.slice(i + 1, semi);
  const named = SHARED_NAMED_ENTITIES[body];
  if (named !== undefined) return { char: named, rawLen: semi - i + 1 };
  if (body[0] === "#") {
    const hex = body[1] === "x" || body[1] === "X";
    const digits = body.slice(hex ? 2 : 1);
    if (hex ? /^[0-9a-fA-F]+$/.test(digits) : /^\d+$/.test(digits)) {
      const code = Number.parseInt(digits, hex ? 16 : 10);
      if (code >= 0 && code <= 0x10ffff) {
        return { char: String.fromCodePoint(code), rawLen: semi - i + 1 };
      }
    }
  }
  return null;
}

// ─── worksheet part scan (ticket F8): formula text / inline strings /
// cached string results ──────────────────────────────────────────────────────

export interface SheetSurfaceScan {
  /** Concatenated decoded text of every collected leaf, in document order:
   *  <f> formula text, inline-string <t> runs, t="str" cached <v> results. */
  text: string;
  nodes: WtNode[];
  /** Text-flow [start, end) of each <is> inline-string item. */
  isRanges: Array<{ start: number; end: number }>;
  /** Text-flow [start, end) of each non-self-closing <f> formula text. */
  fItems: Array<{ start: number; end: number }>;
  /** Text-flow [start, end) of each <v> cached string under a t="str" cell. */
  vItems: Array<{ start: number; end: number }>;
}

interface SheetTag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: Record<string, string>;
}

function parseSheetTag(tag: string): SheetTag | null {
  const closing = tag.startsWith("</");
  let body = closing ? tag.slice(2, -1) : tag.slice(1, -1);
  const selfClosing = !closing && body.endsWith("/");
  if (selfClosing) body = body.slice(0, -1);
  const nameMatch = /^([A-Za-z_][A-Za-z0-9_.-]*)/.exec(body);
  if (nameMatch === null) return null;
  const name = nameMatch[1]!;
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  for (
    let am = attrRe.exec(body);
    am !== null;
    am = attrRe.exec(body)
  ) {
    attrs[am[1]!] = am[3] ?? am[4] ?? "";
  }
  return { name, closing, selfClosing, attrs };
}

interface SheetLeaf extends WtNode {
  kind: "f" | "is" | "v";
}

/** Scan one worksheet part (xl/worksheets/*.xml) for the text leaves the
 *  zip-level path scrubs (ticket F8): <f> formula text, <t> runs inside <is>
 *  inline strings, and <v> cached strings under t="str" cells (the module
 *  contract "cached string results are sanitized" — same face the exceljs
 *  path covers). Everything else — numbers, shared-string <v> indexes,
 *  errors, dates — is out of scope and stays untouched. The shape matches
 *  scanSharedStrings / docx.ts applyInPlace, reused verbatim for the splice;
 *  malformed structure throws named errors (fail-closed re-scan gate). */
export function scanSheetSurfaces(raw: string): SheetSurfaceScan {
  const text: string[] = [];
  const nodes: WtNode[] = [];
  const isRanges: Array<{ start: number; end: number }> = [];
  const fItems: Array<{ start: number; end: number }> = [];
  const vItems: Array<{ start: number; end: number }> = [];
  let cur: SheetLeaf | null = null;
  let inIs = false;
  let cellType: string | null = null;
  let i = 0;

  const pushChar = (char: string, rawOffset: number, rawLen: number): void => {
    if (cur === null) return; // text of out-of-scope leaves (numbers, …)
    text.push(char);
    cur.chars.push({ rawOffset, rawLen });
  };
  const leafStart = (): Omit<SheetLeaf, "kind"> => ({
    rawStart: 0,
    rawEnd: -1,
    docStart: text.length,
    docEnd: -1,
    chars: [],
  });

  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch !== "<") {
      if (ch === "&") {
        const entity = decodeSharedEntity(raw, i);
        if (entity === null) throw new Error("xlsx_sheet_bad_entity");
        pushChar(entity.char, i, entity.rawLen);
        i += entity.rawLen;
      } else {
        pushChar(ch, i, 1);
        i += 1;
      }
      continue;
    }
    const tagEnd = findTagEndShared(raw, i);
    if (tagEnd === -1) throw new Error("xlsx_sheet_unterminated_tag");
    const tag = raw.slice(i, tagEnd + 1);
    if (tag.startsWith("<?") || tag.startsWith("<!")) {
      i = tagEnd + 1; // XML/DOCTYPE declaration or comment — skip
      continue;
    }
    const parsed = parseSheetTag(tag);
    if (parsed === null) throw new Error("xlsx_sheet_unexpected_tag");
    if (cur !== null) {
      // Inside a collected leaf only its own end tag is legal; anything else
      // means the part is malformed (or a replacement leaked markup) — named
      // error, never a silent splice.
      const endName = cur.kind === "is" ? "t" : cur.kind;
      if (parsed.closing && parsed.name === endName) {
        const node: SheetLeaf = {
          kind: cur.kind,
          rawStart: cur.rawStart,
          rawEnd: i,
          docStart: cur.docStart,
          docEnd: text.length,
          chars: cur.chars,
        };
        nodes.push(node);
        if (node.kind === "f") fItems.push({ start: node.docStart, end: node.docEnd });
        if (node.kind === "v") vItems.push({ start: node.docStart, end: node.docEnd });
        cur = null;
      } else {
        throw new Error("xlsx_sheet_unexpected_tag_in_leaf");
      }
      i = tagEnd + 1;
      continue;
    }
    if (!parsed.closing && !parsed.selfClosing && parsed.name === "c") {
      cellType = parsed.attrs["t"] ?? null;
    } else if (parsed.closing && parsed.name === "c") {
      cellType = null;
    } else if (parsed.name === "f" && !parsed.closing && !parsed.selfClosing) {
      cur = { kind: "f", ...leafStart(), rawStart: tagEnd + 1 };
    } else if (parsed.name === "is" && !parsed.closing && !parsed.selfClosing) {
      inIs = true;
      isRanges.push({ start: text.length, end: -1 });
    } else if (parsed.name === "is" && parsed.closing) {
      inIs = false;
      const range = isRanges[isRanges.length - 1];
      if (range !== undefined && range.end === -1) range.end = text.length;
    } else if (inIs && parsed.name === "t" && !parsed.closing && !parsed.selfClosing) {
      cur = { kind: "is", ...leafStart(), rawStart: tagEnd + 1 };
    } else if (
      parsed.name === "v" && !parsed.closing && !parsed.selfClosing &&
      cellType === "str"
    ) {
      cur = { kind: "v", ...leafStart(), rawStart: tagEnd + 1 };
    }
    i = tagEnd + 1;
  }
  if (cur !== null) throw new Error("xlsx_sheet_unclosed_leaf");
  if (isRanges.some((r) => r.end === -1)) throw new Error("xlsx_sheet_unclosed_is");
  return { text: text.join(""), nodes, isRanges, fItems, vItems };
}

// Excel formula string literal (same pattern as the exceljs model path, so
// both paths treat formula text identically).
const FORMULA_LITERAL_RE = /"((?:[^"\\]|\\.)*)"/g;

interface ZipTextCacheEntry {
  changes: DocxChange[];
  sanitized: string;
}

/** One scrub pass per distinct text, cached across every zip face: the
 *  ledger dedupes surfaces, so identical strings render identically wherever
 *  they appear (sharedStrings, formula literals, cached results, inline). */
async function scrubZipItem(
  engine: SpreadsheetSpanSource,
  ledger: CodeLedger,
  cache: Map<string, ZipTextCacheEntry>,
  text: string,
): Promise<ZipTextCacheEntry> {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  const result = await engine.scrubText(text, { ledger, cell: true });
  const spans = result.receipt.spans as WritebackSpan[];
  const changes = spansToChanges(text, spans);
  const entry: ZipTextCacheEntry = {
    changes,
    sanitized: changes.length > 0 ? spliceChanges(text, changes) : text,
  };
  cache.set(text, entry);
  return entry;
}

/** Doc-coordinate changes are item-local here; shift an item's changes into
 *  the part-wide text flow (items are disjoint and increasing). */
function shiftChanges(
  changes: readonly DocxChange[],
  delta: number,
): DocxChange[] {
  return changes.map((change) => ({
    start: change.start + delta,
    end: change.end + delta,
    replacement: change.replacement,
  }));
}

interface SheetFaceWork {
  scan: SheetSurfaceScan;
  changes: DocxChange[];
  /** Expected sanitized text per item, parallel to the scan's item arrays
   *  (round-trip verification of ticket F8 ③). */
  expectedF: string[];
  expectedIs: string[];
  expectedV: string[];
  /** Original surfaces of every applied change (residual check). */
  surfaces: string[];
  fTotal: number;
  fEdited: number;
  fCellsChanged: number;
  vSanitized: number;
  isTotal: number;
  isReplaced: number;
}

/** Collect every zip-face change for one worksheet part: <f> formula string
 *  literals (the leak the analysis named — formula text outside literals is
 *  never PII-bearing by construction: cell refs, operators, function names),
 *  inlineStr cell texts, and t="str" cached <v> results — all through the
 *  same workbook ledger. */
async function collectSheetFaceWork(
  raw: string,
  engine: SpreadsheetSpanSource,
  ledger: CodeLedger,
  cache: Map<string, ZipTextCacheEntry>,
): Promise<SheetFaceWork> {
  const scan = scanSheetSurfaces(raw);
  const work: SheetFaceWork = {
    scan,
    changes: [],
    expectedF: [],
    expectedIs: [],
    expectedV: [],
    surfaces: [],
    fTotal: scan.fItems.length,
    fEdited: 0,
    fCellsChanged: 0,
    vSanitized: 0,
    isTotal: scan.isRanges.length,
    isReplaced: 0,
  };

  for (const item of scan.fItems) {
    const formulaText = scan.text.slice(item.start, item.end);
    const local: DocxChange[] = [];
    FORMULA_LITERAL_RE.lastIndex = 0;
    for (
      let m = FORMULA_LITERAL_RE.exec(formulaText);
      m !== null;
      m = FORMULA_LITERAL_RE.exec(formulaText)
    ) {
      const body = m[1] ?? "";
      const bodyStart = m.index + 1;
      const computed = await scrubZipItem(engine, ledger, cache, body);
      if (computed.changes.length === 0) continue;
      for (const change of computed.changes) {
        local.push({
          start: bodyStart + change.start,
          end: bodyStart + change.end,
          replacement: change.replacement,
        });
        work.fEdited += 1;
        work.surfaces.push(body.slice(change.start, change.end));
      }
    }
    if (local.length > 0) work.fCellsChanged += 1;
    work.expectedF.push(
      local.length > 0 ? spliceChanges(formulaText, local) : formulaText,
    );
    work.changes.push(...shiftChanges(local, item.start));
  }

  for (const range of scan.isRanges) {
    const isText = scan.text.slice(range.start, range.end);
    const computed = await scrubZipItem(engine, ledger, cache, isText);
    work.expectedIs.push(computed.sanitized);
    if (computed.changes.length === 0) continue;
    work.isReplaced += 1;
    for (const change of computed.changes) {
      work.surfaces.push(isText.slice(change.start, change.end));
    }
    work.changes.push(...shiftChanges(computed.changes, range.start));
  }

  for (const item of scan.vItems) {
    const vText = scan.text.slice(item.start, item.end);
    const computed = await scrubZipItem(engine, ledger, cache, vText);
    work.expectedV.push(computed.sanitized);
    if (computed.changes.length === 0) continue;
    work.vSanitized += 1;
    for (const change of computed.changes) {
      work.surfaces.push(vText.slice(change.start, change.end));
    }
    work.changes.push(...shiftChanges(computed.changes, item.start));
  }

  // The faces are collected f → is → v, but the doc-coordinate ranges of the
  // face items interleave (a cell carries <f> before <v>, inline strings sit
  // before formulas in a row) — sort into document order (items are disjoint,
  // so a stable start sort is exactly the applyInPlace precondition).
  work.changes.sort((a, b) => a.start - b.start);
  return work;
}

/** Worksheet parts carrying the zip-level faces (excludes _rels/*.rels and
 *  drawings). */
const WORKSHEET_PART_RE = /^xl\/worksheets\/[^/]+\.xml$/;

async function scrubViaZipPath(
  input: Uint8Array,
  engine: SpreadsheetSpanSource,
  options: ScrubXlsxOptions,
  ledger: CodeLedger,
  fallbackReason: string | undefined,
): Promise<ScrubXlsxResult> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(input);
  } catch {
    throw new Error("xlsx_unreadable_zip");
  }
  // These bytes are outside worksheet XML and visible to ZIP readers.
  (zip as JSZip & { comment?: string }).comment = "";
  const inNames: string[] = [];
  zip.forEach((path, entry) => {
    entry.comment = "";
    if (!entry.dir) inNames.push(path);
  });

  const cache = new Map<string, ZipTextCacheEntry>();
  const surfaces: string[] = [];
  let changesApplied = 0;
  let sstReplaced = 0;
  let sstTotal = 0;
  let fTotal = 0;
  let fEdited = 0;
  let fCellsChanged = 0;
  let vSanitized = 0;
  let isTotal = 0;
  let isReplaced = 0;
  const modifiedSheets = new Map<string, SheetFaceWork>();

  // Face 1 of 3 — sharedStrings (an empty face when the workbook carries
  // none; the sst scan items and the expected strings drive the round trip).
  const sstEntry = zip.file("xl/sharedStrings.xml");
  const sstExpected: string[] = [];
  let sstScanned = false;
  if (sstEntry !== null) {
    sstScanned = true;
    const raw = await sstEntry.async("string");
    const scan = scanSharedStrings(raw);
    sstTotal = scan.siRanges.length;
    const globalChanges: DocxChange[] = [];
    for (const range of scan.siRanges) {
      const siText = scan.text.slice(range.start, range.end);
      const computed = await scrubZipItem(engine, ledger, cache, siText);
      sstExpected.push(computed.sanitized);
      if (computed.changes.length === 0) continue;
      sstReplaced += 1;
      for (const change of computed.changes) {
        surfaces.push(siText.slice(change.start, change.end));
      }
      changesApplied += computed.changes.length;
      // si-local offsets shifted; si ranges are increasing, so the
      // concatenation is sorted and disjoint.
      for (const change of computed.changes) {
        globalChanges.push({
          start: range.start + change.start,
          end: range.start + change.end,
          replacement: change.replacement,
        });
      }
    }
    if (globalChanges.length > 0) {
      const spliced = applyInPlace(
        raw,
        { text: scan.text, nodes: scan.nodes, counts: { p: 0, tbl: 0, tr: 0, tc: 0 }, cells: [] },
        globalChanges,
      );
      zip.file("xl/sharedStrings.xml", spliced);
    }
  }

  // Faces 2+3 — worksheet parts: <f> formula string literals (+ t="str"
  // cached <v> results) and inlineStr cells, one workbook ledger. Parts with
  // no change are left byte-identical.
  for (const name of inNames) {
    if (!WORKSHEET_PART_RE.test(name)) continue;
    const raw = await zip.file(name)!.async("string");
    const work = await collectSheetFaceWork(raw, engine, ledger, cache);
    fTotal += work.fTotal;
    fEdited += work.fEdited;
    fCellsChanged += work.fCellsChanged;
    vSanitized += work.vSanitized;
    isTotal += work.isTotal;
    isReplaced += work.isReplaced;
    changesApplied += work.changes.length;
    surfaces.push(...work.surfaces);
    if (work.changes.length === 0) continue;
    const spliced = applyInPlace(
      raw,
      { text: work.scan.text, nodes: work.scan.nodes, counts: { p: 0, tbl: 0, tr: 0, tc: 0 }, cells: [] },
      work.changes,
    );
    zip.file(name, spliced);
    modifiedSheets.set(name, work);
  }

  const output = (await zip.generateAsync({ type: "uint8array" })) as Uint8Array;

  // Verification: entry set identical; every part outside the replaced faces
  // content-identical byte for byte (charts, pivot tables, VBA survive
  // untouched); every replaced face re-parses to exactly the expected
  // sanitized texts — structural damage trips the scanner or the comparison,
  // fail-closed.
  let zipOut: JSZip;
  try {
    zipOut = await JSZip.loadAsync(output);
  } catch {
    throw new Error("xlsx_zip_verify_reparse_failed");
  }
  const outNames: string[] = [];
  zipOut.forEach((path, entry) => {
    if (!entry.dir) outNames.push(path);
  });
  const namesMatch =
    inNames.length === outNames.length &&
    inNames.every((name) => outNames.includes(name));
  if (!namesMatch) throw new Error("xlsx_zip_verify_entries_diff");
  for (const name of inNames) {
    if (name === "xl/sharedStrings.xml" && sstReplaced > 0) continue;
    if (modifiedSheets.has(name)) continue;
    const before = zip.file(name)!;
    const after = zipOut.file(name);
    if (after === null) throw new Error(`xlsx_zip_verify_part_lost:${name}`);
    const a = await before.async("uint8array");
    const b = await after.async("uint8array");
    if (!bytesEqual(a, b)) throw new Error(`xlsx_zip_verify_part_modified:${name}`);
  }

  let residualHits = 0;
  const faceTexts: string[] = [];

  // Face 1 round trip: shared strings re-parse to the expected strings.
  if (sstScanned) {
    const sstOutEntry = zipOut.file("xl/sharedStrings.xml");
    if (sstOutEntry === null) throw new Error("xlsx_zip_verify_part_lost:xl/sharedStrings.xml");
    const reparse = scanSharedStrings(await sstOutEntry.async("string"));
    if (reparse.siRanges.length !== sstExpected.length) {
      throw new Error("xlsx_zip_verify_si_count_diff");
    }
    for (const [index, range] of reparse.siRanges.entries()) {
      const actual = reparse.text.slice(range.start, range.end);
      if (actual !== sstExpected[index]) {
        throw new Error("xlsx_zip_verify_roundtrip_mismatch");
      }
      faceTexts.push(actual);
    }
  }

  // Faces 2+3 round trip: each replaced sheet re-parses with the same item
  // counts and exactly the expected sanitized texts.
  for (const [name, work] of modifiedSheets) {
    const partEntry = zipOut.file(name);
    if (partEntry === null) throw new Error(`xlsx_zip_verify_part_lost:${name}`);
    const reparse = scanSheetSurfaces(await partEntry.async("string"));
    if (
      reparse.fItems.length !== work.expectedF.length ||
      reparse.isRanges.length !== work.expectedIs.length ||
      reparse.vItems.length !== work.expectedV.length
    ) {
      throw new Error(`xlsx_zip_verify_sheet_structure:${name}`);
    }
    const items: Array<{ bounds: { start: number; end: number }; expected: string }> = [
      ...reparse.fItems.map((bounds, index) => ({ bounds, expected: work.expectedF[index] ?? "" })),
      ...reparse.isRanges.map((bounds, index) => ({ bounds, expected: work.expectedIs[index] ?? "" })),
      ...reparse.vItems.map((bounds, index) => ({ bounds, expected: work.expectedV[index] ?? "" })),
    ];
    for (const { bounds, expected } of items) {
      const actual = reparse.text.slice(bounds.start, bounds.end);
      if (actual !== expected) {
        throw new Error(`xlsx_zip_verify_sheet_roundtrip:${name}`);
      }
      faceTexts.push(actual);
    }
  }

  for (const faceText of faceTexts) {
    for (const surface of surfaces) {
      if (surface.length > 0 && faceText.includes(surface)) residualHits += 1;
    }
  }

  // Sheet labels from workbook.xml (display metadata only).
  const workbookXml = zip.file("xl/workbook.xml") !== null
    ? await zip.file("xl/workbook.xml")!.async("string")
    : "";
  const sheetNames = [...workbookXml.matchAll(/<sheet[^>]*\sname="([^"]*)"/g)].map(
    (m) => m[1] ?? "",
  );

  const receipt: XlsxWritebackReceipt = {
    strategy: "zip_shared_strings",
    ...(fallbackReason !== undefined ? { fallbackReason } : {}),
    sheets: sheetNames.length,
    sheetNames,
    cellsScanned: sstTotal + fTotal + isTotal,
    cellsChanged: sstReplaced + fCellsChanged + vSanitized + isReplaced,
    changesApplied,
    formulaCells: fTotal,
    formulaLiteralsEdited: fEdited,
    cachedValuesSanitized: vSanitized,
    numericTypeChanged: 0,
    headerColumns: [],
    headerHits: 0,
    mergesBefore: 0,
    mergesAfter: 0,
    zipEntriesBefore: inNames.length,
    zipEntriesAfter: outNames.length,
    entriesLost: [],
    sharedStringsReplaced: sstReplaced,
    sharedStringsTotal: sstTotal,
    inlineStringsReplaced: isReplaced,
    inlineStringsTotal: isTotal,
    inlineStringsLeft: 0,
    coverage:
      'zip-level three faces (ticket F8): sharedStrings strings + worksheet <f> formula string literals (+ t="str" cached <v> results) + inlineStr cells through one workbook ledger; charts/pivot tables/VBA and every other part byte-identical; header column semantics not applicable (no cell context)',
    residualHits,
    structurePreserved: true,
  };
  return { xlsx: output, writeback: receipt, ledger };
}

// ─── orchestration ───────────────────────────────────────────────────────────

export async function scrubXlsxBuffer(
  input: Uint8Array,
  engine: SpreadsheetSpanSource,
  options: ScrubXlsxOptions = {},
): Promise<ScrubXlsxResult> {
  // Encrypted / legacy containers fail closed before anything else — the
  // rule is "named error to human review", never a decrypt attempt.
  assertPlainXlsxContainer(input);
  const storedRows = options.storeRules === false || options.spreadsheetHeaderSearchRows !== undefined
    ? undefined : loadRulesStore(options.rulesStorePath ?? defaultRulesStorePath(defaultVaultRoot())).spreadsheetHeaderSearchRows;
  const source = options.spreadsheetHeaderSearchRows !== undefined ? "parameter" : storedRows !== undefined ? "store" : "default";
  options = { ...options, spreadsheetHeaderSearchRows: options.spreadsheetHeaderSearchRows ?? storedRows ?? [1] };
  const rulesApplied = { spreadsheetHeaderSearchRows: options.spreadsheetHeaderSearchRows!, source, storeRules: options.storeRules !== false } as const;
  const finish = (result: ScrubXlsxResult): ScrubXlsxResult => {
    result.writeback.rulesApplied = { ...rulesApplied, headerSemanticsApplied: result.writeback.strategy === "excel_model" };
    return result;
  };
  // Caller-option errors throw (never a silent degrade into the fallback).
  headerRowSet(options.spreadsheetHeaderSearchRows);

  const ledger = options.ledger ?? new CodeLedger();
  const canon = loadCanon();

  if ((options.strategy ?? "excel_model") === "excel_model") {
    let fallbackReason: string | undefined;
    try {
      const edited = await editViaExcelModel(input, engine, options, ledger, canon);
      const verify = await verifyExcelModelOutput(input, edited.output, edited.plan, edited.formulas, edited.stats, options.mandatoryTerms);
      if (verify.ok) {
        let residualHits = 0;
        // A reviewed keep in one cell does not invalidate masking the same
        // value in another. Replay checks each exact occurrence independently.
        if(!options.occurrenceReview) for (const surface of edited.stats.surfaces) {
          if (surface.length > 0 && verify.outputText.includes(surface)) residualHits += 1;
        }
        const receipt: XlsxWritebackReceipt = {
          hiddenFieldsScanned: edited.stats.hiddenChecks.length,
          hyperlinksRemoved:edited.stats.hyperlinksRemoved,
          customPropertiesRemoved: !(await JSZip.loadAsync(edited.output)).file('docProps/custom.xml') && !!(await JSZip.loadAsync(input)).file('docProps/custom.xml'),
          ...(options.occurrenceReview ? {residualPolicy:'reviewed_occurrences' as const} : {}),
          strategy: "excel_model",
          sheets: edited.stats.sheetNames.length,
          sheetNames: edited.stats.sheetNames,
          cellsScanned: edited.stats.cellsScanned,
          cellsChanged: edited.stats.cellsChanged,
          changesApplied: edited.stats.changesApplied,
          formulaCells: edited.stats.formulaCells,
          formulaLiteralsEdited: edited.stats.formulaLiteralsEdited,
          cachedValuesSanitized: edited.stats.cachedValuesSanitized,
          numericTypeChanged: edited.stats.numericTypeChanged,
          headerColumns: edited.stats.headerColumns,
          headerHits: edited.stats.headerHits,
          mergesBefore: edited.stats.mergesBefore,
          mergesAfter: edited.stats.mergesAfter.reduce((a, b) => a + b, 0),
          zipEntriesBefore: verify.entriesBefore,
          zipEntriesAfter: verify.entriesAfter,
          entriesLost: [],
          sharedStringsReplaced: 0,
          sharedStringsTotal: 0,
          inlineStringsReplaced: 0,
          inlineStringsTotal: 0,
          inlineStringsLeft: 0,
          coverage:
            "cell text on every sheet (string/rich text/hyperlink/number), formula string literals + cached string results, header column semantics applied",
          residualHits,
          structurePreserved: true,
        };
        return finish({ xlsx: edited.output, writeback: receipt, ledger });
      }
      fallbackReason = `verify:${verify.reason}${verify.lost.length > 0 ? `:${verify.lost.join(",")}` : ""}`;
    } catch (error) {
      if (options.occurrenceReview || options.mandatoryTerms?.length) throw error;
      fallbackReason = error instanceof Error ? error.message : String(error);
    }
    if (options.occurrenceReview) throw new Error('review_xlsx_structure_verification_failed');
    return finish(await scrubViaZipPath(input, engine, options, ledger, fallbackReason));
  }

  return finish(await scrubViaZipPath(input, engine, options, ledger, undefined));
}

