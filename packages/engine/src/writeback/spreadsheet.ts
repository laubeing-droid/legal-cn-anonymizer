// Excel native writeback (station 5, aggregated ledger row B6 — the
// reference implementation's Excel-native mechanism, translated): xlsx in,
// same workbook out, cells edited in place with the structure kept — multi
// sheet under one unified mapping (one ledger for the whole workbook: the
// same surface gets the same code in every sheet), formula structure kept
// (the <f> machinery survives; string literals inside formulas and cached
// string results are sanitized), merged cells / styles / number formats
// survive through the exceljs model, and anything the model would drop
// (charts, pivot tables, VBA parts) fails the structure verification and
// degrades to the zip-level sharedStrings path — there every part except
// xl/sharedStrings.xml stays byte-identical, so charts and pivots survive
// untouched.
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
    options?: { ledger?: CodeLedger },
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
  /** Zip-level path: shared-string items edited / total. */
  sharedStringsReplaced: number;
  sharedStringsTotal: number;
  /** Zip-level path honesty: inline strings live in sheet parts the
   *  fallback never touches — counted, never silently claimed clean. */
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

async function editViaExcelModel(
  input: Uint8Array,
  engine: SpreadsheetSpanSource,
  options: ScrubXlsxOptions,
  ledger: CodeLedger,
  canon: Canon,
): Promise<{ output: Uint8Array; plan: CellPlan[]; formulas: FormulaPlan[]; stats: EditStats }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(input as unknown as ExcelJS.Buffer);

  const headerRows = headerRowSet(options.spreadsheetHeaderSearchRows);
  const stats: EditStats = {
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

  const scrubCell = async (
    text: string,
  ): Promise<{ changes: DocxChange[]; spans: WritebackSpan[] }> => {
    const result = await engine.scrubText(text, { ledger });
    mode = result.receipt.mode as Mode;
    const spans = result.receipt.spans as WritebackSpan[];
    const changes = spansToChanges(text, spans);
    return { changes, spans };
  };

  for (const item of items) {
    const { ws, cell, info } = item;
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
        // String literals inside the formula: sanitize their contents.
        const literals: Array<{ body: string; literalStart: number }> = [];
        const re = /"((?:[^"\\]|\\.)*)"/g;
        for (let m = re.exec(formula); m !== null; m = re.exec(formula)) {
          literals.push({ body: m[1] ?? "", literalStart: m.index + 1 });
        }
        let out = "";
        let cursor = 0;
        for (const literal of literals) {
          const literalChanges = await scrubCell(literal.body);
          if (literalChanges.changes.length === 0) continue;
          out += formula.slice(cursor, literal.literalStart);
          let local = 0;
          for (const change of literalChanges.changes) {
            const start = change.start;
            const end = change.end;
            if (start < local || end < start || end > literal.body.length) continue;
            out += literal.body.slice(local, start) + change.replacement;
            local = end;
            stats.changesApplied += 1;
            stats.formulaLiteralsEdited += 1;
            stats.surfaces.push(literal.body.slice(change.start, change.end));
          }
          out += literal.body.slice(local);
          cursor = literal.literalStart + literal.body.length;
        }
        out += formula.slice(cursor);
        if (out !== formula) {
          fplan.expectedFormula = out;
          cell.value = { formula: out, result: (value as FormulaValue).result } as CellValue;
        }
      }
      if (info.text.length > 0) {
        // Cached string result: sanitized so static viewers never carry the
        // surface; recalculation reproduces it from the sanitized inputs.
        const scrubbed = await scrubCell(info.text);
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

    const scrubbed = await scrubCell(info.text);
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
      if (cellChanges.length > 0) {
        const hl = cell.value as HyperlinkValue;
        cell.value = { text: expected, hyperlink: hl.hyperlink } as CellValue;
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
  const output = (await wb.xlsx.writeBuffer()) as unknown as Uint8Array;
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
const TOLERATED_LOST_ENTRIES = new Set(["xl/calcChain.xml"]);

async function verifyExcelModelOutput(
  input: Uint8Array,
  output: Uint8Array,
  plan: readonly CellPlan[],
  formulas: readonly FormulaPlan[],
  stats: EditStats,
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
      !outNames.includes(name) && !TOLERATED_LOST_ENTRIES.has(name),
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

// ─── zip-level sharedStrings path (fallback) ─────────────────────────────────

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

async function scrubViaSharedStrings(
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
  const sstEntry = zip.file("xl/sharedStrings.xml");
  if (sstEntry === null) throw new Error("xlsx_fallback_unavailable");
  const raw = await sstEntry.async("string");
  const scan = scanSharedStrings(raw);

  // One engine pass per distinct string (cached — the ledger dedupes
  // surfaces, so identical strings render identically wherever shared).
  const cache = new Map<string, { changes: DocxChange[]; sanitized: string }>();
  const expectedSi: string[] = [];
  const inNames: string[] = [];
  zip.forEach((path, entry) => {
    if (!entry.dir) inNames.push(path);
  });
  let changesApplied = 0;
  let sharedStringsReplaced = 0;
  const surfaces: string[] = [];
  for (const range of scan.siRanges) {
    const siText = scan.text.slice(range.start, range.end);
    let computed = cache.get(siText);
    if (computed === undefined) {
      const result = await engine.scrubText(siText, { ledger });
      const spans = result.receipt.spans as WritebackSpan[];
      const changes = spansToChanges(siText, spans);
      computed = {
        changes,
        sanitized: changes.length > 0 ? spliceChanges(siText, changes) : siText,
      };
      cache.set(siText, computed);
    }
    expectedSi.push(computed.sanitized);
    if (computed.changes.length === 0) continue;
    for (const change of computed.changes) {
      surfaces.push(siText.slice(change.start, change.end));
    }
    changesApplied += computed.changes.length;
    sharedStringsReplaced += 1;
  }

  // Global change list (si-local offsets shifted; si ranges are increasing,
  // so the concatenation is sorted and disjoint) — spliced through the same
  // machinery the docx path uses.
  const globalChanges: DocxChange[] = [];
  for (const range of scan.siRanges) {
    const siText = scan.text.slice(range.start, range.end);
    const computed = cache.get(siText)!;
    for (const change of computed.changes) {
      globalChanges.push({
        start: range.start + change.start,
        end: range.start + change.end,
        replacement: change.replacement,
      });
    }
  }
  const spliced = applyInPlace(
    raw,
    { text: scan.text, nodes: scan.nodes, counts: { p: 0, tbl: 0, tr: 0, tc: 0 }, cells: [] },
    globalChanges,
  );
  zip.file("xl/sharedStrings.xml", spliced);
  const output = (await zip.generateAsync({ type: "uint8array" })) as Uint8Array;

  // Verification: entry set identical, every other part content-identical,
  // shared strings re-parse to exactly the expected sanitized strings.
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
    if (name === "xl/sharedStrings.xml") continue;
    const before = zip.file(name)!;
    const after = zipOut.file(name);
    if (after === null) throw new Error(`xlsx_zip_verify_part_lost:${name}`);
    const a = await before.async("uint8array");
    const b = await after.async("uint8array");
    if (!bytesEqual(a, b)) throw new Error(`xlsx_zip_verify_part_modified:${name}`);
  }
  const reparse = scanSharedStrings(await zipOut.file("xl/sharedStrings.xml")!.async("string"));
  if (reparse.siRanges.length !== expectedSi.length) {
    throw new Error("xlsx_zip_verify_si_count_diff");
  }
  let residualHits = 0;
  for (const [index, range] of reparse.siRanges.entries()) {
    const actual = reparse.text.slice(range.start, range.end);
    if (actual !== expectedSi[index]) {
      throw new Error("xlsx_zip_verify_roundtrip_mismatch");
    }
    for (const surface of surfaces) {
      if (surface.length > 0 && actual.includes(surface)) residualHits += 1;
    }
  }

  // Honesty: inline strings live in sheet parts this path never touches.
  let inlineStringsLeft = 0;
  for (const name of inNames) {
    if (!name.startsWith("xl/worksheets/") || !name.endsWith(".xml")) continue;
    const xml = await zip.file(name)!.async("string");
    inlineStringsLeft += (xml.match(/<is[\s>]/g) ?? []).length;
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
    cellsScanned: scan.siRanges.length,
    cellsChanged: sharedStringsReplaced,
    changesApplied,
    formulaCells: 0,
    formulaLiteralsEdited: 0,
    cachedValuesSanitized: 0,
    numericTypeChanged: 0,
    headerColumns: [],
    headerHits: 0,
    mergesBefore: 0,
    mergesAfter: 0,
    zipEntriesBefore: inNames.length,
    zipEntriesAfter: outNames.length,
    entriesLost: [],
    sharedStringsReplaced,
    sharedStringsTotal: scan.siRanges.length,
    inlineStringsLeft,
    coverage:
      "sharedStrings only (zip-level): inline strings and formula internals untouched and counted, header column semantics not applicable (no cell context in shared strings)",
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
  // Caller-option errors throw (never a silent degrade into the fallback).
  headerRowSet(options.spreadsheetHeaderSearchRows);

  const ledger = options.ledger ?? new CodeLedger();
  const canon = loadCanon();

  if ((options.strategy ?? "excel_model") === "excel_model") {
    let fallbackReason: string | undefined;
    try {
      const edited = await editViaExcelModel(input, engine, options, ledger, canon);
      const verify = await verifyExcelModelOutput(input, edited.output, edited.plan, edited.formulas, edited.stats);
      if (verify.ok) {
        let residualHits = 0;
        for (const surface of edited.stats.surfaces) {
          if (surface.length > 0 && verify.outputText.includes(surface)) residualHits += 1;
        }
        const receipt: XlsxWritebackReceipt = {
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
          inlineStringsLeft: 0,
          coverage:
            "cell text on every sheet (string/rich text/hyperlink/number), formula string literals + cached string results, header column semantics applied",
          residualHits,
          structurePreserved: true,
        };
        return { xlsx: edited.output, writeback: receipt, ledger };
      }
      fallbackReason = `verify:${verify.reason}${verify.lost.length > 0 ? `:${verify.lost.join(",")}` : ""}`;
    } catch (error) {
      fallbackReason = error instanceof Error ? error.message : String(error);
    }
    return await scrubViaSharedStrings(input, engine, options, ledger, fallbackReason);
  }

  return await scrubViaSharedStrings(input, engine, options, ledger, undefined);
}

