// Ticket 10 (ledger B6): Excel native writeback + Word table engine tests.
// Synthetic fixtures only — never real case data. Acceptance assertions are
// the two machine evidences the ticket names: structure-preserving diff
// (zip entries / docx structure counts / formula structure / merges) and
// round-trip identity (output re-reads to exactly the sanitized texts).
//
// Mode note: the engine's decision table renders alias mode as codes for
// every non-keep track (mask-track spans included) and partial mode as
// masks — both faces are asserted here: codes prove the cross-sheet unified
// mapping, masks prove the 138****5678 style.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { test } from "node:test";

import JSZip from "jszip";
import ExcelJS from "exceljs";

import {
  assertPlainXlsxContainer,
  scanSharedStrings,
  scanSheetSurfaces,
  scrubXlsxBuffer,
  cellValueInfo,
} from "../src/writeback/spreadsheet.ts";
import { HEADER_FIELD_KEYWORDS, matchHeaderCategory } from "../src/writeback/table-header.ts";
import {
  extractDocxText,
  scrubDocxBuffer,
} from "../src/writeback/docx.ts";
import { createEngine, type Engine } from "../src/engine.ts";
import { scanCanon } from "../src/rules/engine.ts";
import { loadCanon } from "../src/rules/canon.ts";

// ─── synthetic surfaces ──────────────────────────────────────────────────────

const PHONE = "13812345678";
const PHONE2 = "18600186000";
const PHONE3 = "13900139000";
// Same digits as the ticket-4 valid sample with a broken check digit: the
// base scan (checksum enforced) must miss it — only the header semantics
// may catch it.
const ID_BAD = "110105199003074219";
const ID_VALID = "110105199003074210";
// 16 digits, Luhn sum 24 -> invalid, so the base bank.card rule (checksum
// enforced) misses it; the 银行卡号 header column catches it structurally.
const BANK_INVALID = "1111111111111111";
const COMPANY_A = "北京宏图科技有限公司";
const COMPANY_B = "上海小舟有限公司";

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function aliasEngine(): Engine {
  // Rules-only for deterministic assertions; the NER path is proven by the
  // ticket-3/6 suites and runs through the same scrubText seam here.
  return createEngine({ ner: false, mode: "alias" });
}

function partialEngine(): Engine {
  return createEngine({ ner: false, mode: "partial" });
}

// ─── xlsx fixtures ───────────────────────────────────────────────────────────

async function buildWorkbookFixture(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const roster = wb.addWorksheet("名册");
  roster.addRow(["姓名", "证件号", "手机号", "银行卡号", "单位"]);
  roster.addRow(["张三", ID_BAD, PHONE, BANK_INVALID, COMPANY_A]);
  roster.addRow(["李四", ID_VALID, PHONE2, null, COMPANY_B]);
  // Formula with a sensitive string literal + cached string result.
  roster.getCell("F2").value = {
    formula: 'CONCATENATE("13812345678", "号")',
    result: "13812345678号",
  };
  // Numeric formula (must survive untouched).
  roster.getCell("F3").value = { formula: "4+4", result: 8 };
  // Rich text phone split across two runs (spans the segment boundary).
  roster.getCell("G2").value = {
    richText: [{ text: "138" }, { text: "12345678" }],
  };
  // Phone typed as a number (de-identification wins over the numeric type).
  roster.getCell("H2").value = 13900139000;
  // A merge to prove the structure survives.
  roster.mergeCells("A6:B7");

  const extra = wb.addWorksheet("补充");
  extra.addRow(["单位", "手机号"]);
  extra.addRow([COMPANY_A, PHONE3]);
  return (await wb.xlsx.writeBuffer()) as unknown as Uint8Array;
}

/** Add a fake chart part: the exceljs model drops unknown parts, so this
 *  fixture forces the structure verification to fail and the zip-level
 *  sharedStrings fallback to take over. */
async function withFakeChartPart(input: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(input);
  zip.file(
    "xl/charts/chart1.xml",
    '<?xml version="1.0"?><chart xmlns="http://schemas.openxmlformats.org/drawingml/2006/chart"><!--synthetic--></chart>',
  );
  return (await zip.generateAsync({ type: "uint8array" })) as Uint8Array;
}

async function cellTextsOf(xlsx: Uint8Array): Promise<Map<string, string>> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsx as unknown as ExcelJS.Buffer);
  const out = new Map<string, string>();
  for (const ws of wb.worksheets) {
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const info = cellValueInfo(cell.value);
        if (info === null) return;
        out.set(
          `${ws.name}!${cell.address}`,
          info.kind === "richtext" ? (info.segments ?? []).join("") : info.text,
        );
      });
    });
  }
  return out;
}

// ─── Excel native: exceljs model path ────────────────────────────────────────

test("xlsx excel_model: multi-sheet unified mapping, header semantics, formula structure, merges survive", async () => {
  const input = await buildWorkbookFixture();
  const engine = aliasEngine();
  const result = await scrubXlsxBuffer(input, engine);
  const wbReceipt = result.writeback;

  assert.equal(wbReceipt.strategy, "excel_model");
  assert.equal(wbReceipt.structurePreserved, true);
  assert.equal(wbReceipt.sheets, 2);
  assert.deepEqual(wbReceipt.sheetNames, ["名册", "补充"]);
  assert.equal(wbReceipt.residualHits, 0);
  assert.equal(wbReceipt.entriesLost.length, 0);
  assert.equal(wbReceipt.mergesBefore, 1);
  assert.equal(wbReceipt.mergesAfter, 1);

  // Header semantics: 证件号/手机号/银行卡号/单位/姓名 columns found.
  const categories = wbReceipt.headerColumns.map((c) => `${c.column}:${c.category}`);
  assert.ok(categories.includes("B:id_card"));
  assert.ok(categories.includes("C:phone"));
  assert.ok(categories.includes("D:bank_card"));
  assert.ok(categories.includes("E:org_suffix"));
  assert.ok(categories.includes("A:name"));
  const nameCol = wbReceipt.headerColumns.find((c) => c.category === "name")!;
  assert.equal(nameCol.structural, false, "name is NER-only — recorded, not structurally scanned");

  // Preconditions: both values are invisible to the base rules (checksums
  // enforced) — any masking below came from the header semantics.
  const canon = loadCanon();
  assert.ok(
    !scanCanon(ID_BAD, canon).some((s) => s.type === "id_card"),
    "precondition: the broken id is missed by the base rules (checksum enforced)",
  );
  assert.ok(
    !scanCanon(BANK_INVALID, canon).some((s) => s.type === "bank_card"),
    "precondition: the Luhn-broken bank number is missed by the base rules",
  );

  const texts = await cellTextsOf(result.xlsx);

  // Unified mapping: the same company in two sheets carries the same code,
  // distinct companies get distinct codes (one ledger across the workbook).
  assert.equal(texts.get("名册!E2"), "<机构名A>");
  assert.equal(texts.get("补充!A2"), "<机构名A>");
  assert.equal(texts.get("名册!E3"), "<机构名B>");

  // Header-caught hits (alias mode renders codes with the category label).
  assert.equal(texts.get("名册!B2"), "<身份证号A>");
  assert.equal(texts.get("名册!D2"), "<银行卡号A>");
  assert.ok(wbReceipt.headerHits >= 2);

  // Engine-caught spans render through the same decision table.
  assert.equal(texts.get("名册!B3"), "<身份证号B>");
  assert.equal(texts.get("名册!C2"), "<手机号A>");
  assert.equal(texts.get("名册!C3"), "<手机号C>");
  assert.equal(texts.get("补充!B2"), "<手机号B>", "same surface, same code across sheets");
  assert.equal(texts.get("名册!H2"), "<手机号B>", "numeric phone unified with its string twin");

  // Formula structure kept: literal sanitized, cached result sanitized,
  // numeric formula untouched.
  assert.equal(wbReceipt.formulaCells, 2);
  assert.equal(wbReceipt.formulaLiteralsEdited, 1);
  assert.equal(wbReceipt.cachedValuesSanitized, 1);
  const wbOut = new ExcelJS.Workbook();
  await wbOut.xlsx.load(result.xlsx as unknown as ExcelJS.Buffer);
  const f2 = wbOut.getWorksheet("名册")!.getCell("F2").value as ExcelJS.CellFormulaValue;
  assert.equal(f2.formula, 'CONCATENATE("<手机号A>", "号")');
  assert.equal(f2.result, "<手机号A>号");
  const f3 = wbOut.getWorksheet("名册")!.getCell("F3").value as ExcelJS.CellFormulaValue;
  assert.equal(f3.formula, "4+4");
  assert.equal(f3.result, 8);

  // Rich text: the code splits back across the segment boundary; the
  // concatenation is exactly the sanitized text.
  const g2 = wbOut.getWorksheet("名册")!.getCell("G2").value as ExcelJS.CellRichTextValue;
  assert.equal(g2.richText.map((p) => p.text).join(""), "<手机号A>");

  // Numeric phone rewritten as text (honest de-identification).
  assert.equal(wbReceipt.numericTypeChanged, 1);

  // Restore round trip: the ledger maps the code back to the writing.
  const restored = result.ledger.restore("<机构名A>到场");
  assert.equal(restored.text, `${COMPANY_A}到场`);
});

test("xlsx excel_model: structure verification fails on unknown parts -> zip-level fallback keeps non-face parts byte-identical", async () => {
  const base = await buildWorkbookFixture();
  const input = await withFakeChartPart(base);
  const engine = aliasEngine();
  const result = await scrubXlsxBuffer(input, engine);

  assert.equal(result.writeback.strategy, "zip_shared_strings");
  assert.ok(
    result.writeback.fallbackReason!.startsWith("verify:entries_lost"),
    `fallback reason: ${result.writeback.fallbackReason}`,
  );
  assert.ok(result.writeback.fallbackReason!.includes("xl/charts/chart1.xml"));

  const zipIn = await JSZip.loadAsync(input);
  const zipOut = await JSZip.loadAsync(result.xlsx);
  const inNames: string[] = [];
  const outNames: string[] = [];
  zipIn.forEach((p, e) => !e.dir && inNames.push(p));
  zipOut.forEach((p, e) => !e.dir && outNames.push(p));
  assert.deepEqual([...outNames].sort(), [...inNames].sort(), "entry set identical");

  // Every part outside the replaced faces is content-identical — the chart
  // survives byte-for-byte (the structure-preservation evidence). The zip
  // path replaces the sharedStrings face AND the worksheet faces (ticket F8):
  // sheet1 carries the formula, sheet2 has none and stays byte-identical.
  for (const name of inNames) {
    if (name === "xl/sharedStrings.xml") continue;
    if (name === "xl/worksheets/sheet1.xml") continue;
    const a = await zipIn.file(name)!.async("uint8array");
    const b = await zipOut.file(name)!.async("uint8array");
    assert.ok(Buffer.from(b).equals(Buffer.from(a)), `${name} must be byte-identical`);
  }

  // Round trip: shared strings re-read to exactly the sanitized strings
  // (codes stay unified with the failed model attempt through the ledger).
  const sstOut = await zipOut.file("xl/sharedStrings.xml")!.async("string");
  const scan = scanSharedStrings(sstOut);
  const allText = scan.text;
  assert.ok(!allText.includes(PHONE));
  assert.ok(!allText.includes(COMPANY_A));
  assert.ok(allText.includes("<手机号A>"));
  assert.ok(allText.includes("<机构名A>"));
  assert.ok(result.writeback.sharedStringsReplaced >= 1);
  assert.equal(result.writeback.inlineStringsLeft, 0);
  assert.equal(result.writeback.residualHits, 0);

  // Ticket F8 formula faces in sheet1: the string literal and the cached
  // result are sanitized, no phone survives the sheet part; the receipt
  // splits the three faces.
  const sheet1 = scanSheetSurfaces(
    await zipOut.file("xl/worksheets/sheet1.xml")!.async("string"),
  );
  assert.ok(!sheet1.text.includes(PHONE));
  assert.ok(
    sheet1.fItems.some((f) => sheet1.text.slice(f.start, f.end).includes("<手机号A>")),
    "formula literal replaced with the unified code",
  );
  assert.equal(result.writeback.formulaCells, 2);
  assert.equal(result.writeback.formulaLiteralsEdited, 1);
  assert.equal(result.writeback.cachedValuesSanitized, 1);
  assert.equal(result.writeback.inlineStringsTotal, 0);
  assert.equal(result.writeback.inlineStringsReplaced, 0);
});

test("xlsx zip path forced: three faces replaced (ticket F8), header semantics honestly reported as not applicable", async () => {
  const input = await buildWorkbookFixture();
  const engine = aliasEngine();
  const result = await scrubXlsxBuffer(input, engine, {
    strategy: "zip_shared_strings",
  });
  assert.equal(result.writeback.strategy, "zip_shared_strings");
  assert.equal(result.writeback.fallbackReason, undefined);
  assert.equal(result.writeback.headerColumns.length, 0);
  assert.ok(result.writeback.coverage.includes("not applicable"));
  const zipOut = await JSZip.loadAsync(result.xlsx);
  const sstRaw = await zipOut.file("xl/sharedStrings.xml")!.async("string");
  const sst = scanSharedStrings(sstRaw).text; // decoded — codes are XML-escaped on the wire
  assert.ok(!sst.includes(PHONE));
  assert.ok(!sst.includes(COMPANY_A));
  assert.ok(sst.includes("<手机号A>"));
  // Ticket F8 formula faces: literal + cached result sanitized in the sheet.
  const sheet1 = scanSheetSurfaces(
    await zipOut.file("xl/worksheets/sheet1.xml")!.async("string"),
  );
  assert.ok(!sheet1.text.includes(PHONE));
  assert.ok(sheet1.text.includes("<手机号A>"));
  assert.equal(result.writeback.formulaCells, 2);
  assert.equal(result.writeback.formulaLiteralsEdited, 1);
  assert.equal(result.writeback.cachedValuesSanitized, 1);
  assert.equal(result.writeback.residualHits, 0);
});

// ─── Excel zip path (ticket F8): formula / inlineStr / cached faces ──────────

/** Raw zip fixture with full control over every part: one worksheet carrying
 *  all three zip faces (inlineStr cells incl. a rich-run split, <f> formula
 *  string literals with an XML-entity literal, t="str" cached <v> results),
 *  one face-free worksheet, plus fake chart / pivot / VBA parts that must
 *  survive byte-for-byte. */
async function buildZipFacesFixture(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  );
  zip.file(
    "xl/workbook.xml",
    '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="面" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><sheet name="净" sheetId="2" r:id="rId2" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></sheets></workbook>',
  );
  zip.file(
    "xl/sharedStrings.xml",
    '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3" uniqueCount="3"><si><t>13812345678</t></si><si><t>18600186000</t></si><si><t>备注</t></si></sst>',
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>13812345678</t></is></c>' +
      '<c r="B1" t="str"><f>CONCATENATE("13812345678","号")</f><v>13812345678号</v></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><r><t>138</t></r><r><t>12345678</t></r></is></c>' +
      '<c r="B2"><f>4+4</f><v>8</v></c><c r="C2" t="n"><v>12345</v></c></row>' +
      '<row r="3"><c r="B3" t="str"><f>IF(A1="13812345678&amp;X","a","b")</f><v>a</v></c></row>' +
      "</sheetData></worksheet>",
  );
  zip.file(
    "xl/worksheets/sheet2.xml",
    '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>',
  );
  zip.file(
    "xl/charts/chart1.xml",
    '<?xml version="1.0"?><chart xmlns="http://schemas.openxmlformats.org/drawingml/2006/chart"><!--synthetic--></chart>',
  );
  zip.file(
    "xl/pivotTables/pivotTable1.xml",
    '<?xml version="1.0"?><pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/><!--synthetic-->',
  );
  zip.file(
    "xl/pivotCache/pivotCacheDefinition1.xml",
    '<?xml version="1.0"?><pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/><!--synthetic-->',
  );
  zip.file("xl/vbaProject.bin", Buffer.from([0x00, 0x01, 0x02, 0x03, 0xfe, 0xff]));
  return (await zip.generateAsync({ type: "uint8array" })) as Uint8Array;
}

test("xlsx zip path (ticket F8): three faces replaced through one ledger — formula literals + cached + inlineStr; chart/pivot/VBA byte-identical", async () => {
  const input = await buildZipFacesFixture();
  const engine = aliasEngine();
  const result = await scrubXlsxBuffer(input, engine, {
    strategy: "zip_shared_strings",
  });
  const wbReceipt = result.writeback;

  // Three-face receipt split (ticket F8 ④). Allocation order: the sst face
  // is processed first, so PHONE gets 手机号A and PHONE2 gets 手机号B.
  assert.equal(wbReceipt.strategy, "zip_shared_strings");
  assert.equal(wbReceipt.sharedStringsReplaced, 2);
  assert.equal(wbReceipt.sharedStringsTotal, 3);
  assert.equal(wbReceipt.formulaCells, 3);
  assert.equal(wbReceipt.formulaLiteralsEdited, 2);
  assert.equal(wbReceipt.cachedValuesSanitized, 1);
  assert.equal(wbReceipt.inlineStringsReplaced, 2);
  assert.equal(wbReceipt.inlineStringsTotal, 2);
  assert.equal(wbReceipt.inlineStringsLeft, 0);
  assert.equal(wbReceipt.changesApplied, 7);
  assert.equal(wbReceipt.residualHits, 0);
  assert.equal(wbReceipt.structurePreserved, true);

  const zipIn = await JSZip.loadAsync(input);
  const zipOut = await JSZip.loadAsync(result.xlsx);
  const inNames: string[] = [];
  zipIn.forEach((p, e) => !e.dir && inNames.push(p));

  // Ticket F8 ③ regression: chart, pivot table, pivot cache, VBA and the
  // face-free sheet2 survive byte-for-byte.
  const byteIdentical = [
    "xl/charts/chart1.xml",
    "xl/pivotTables/pivotTable1.xml",
    "xl/pivotCache/pivotCacheDefinition1.xml",
    "xl/vbaProject.bin",
    "xl/worksheets/sheet2.xml",
    "xl/workbook.xml",
    "[Content_Types].xml",
  ];
  for (const name of byteIdentical) {
    const a = await zipIn.file(name)!.async("uint8array");
    const b = await zipOut.file(name)!.async("uint8array");
    assert.ok(Buffer.from(b).equals(Buffer.from(a)), `${name} must be byte-identical`);
  }

  // Round trip (ticket F8 ③): sheet1 re-parses with the same item counts and
  // exactly the expected sanitized texts; the same surface carries the same
  // code in every face (one workbook ledger).
  const sheet1 = scanSheetSurfaces(
    await zipOut.file("xl/worksheets/sheet1.xml")!.async("string"),
  );
  const fTexts = sheet1.fItems.map((f) => sheet1.text.slice(f.start, f.end));
  const vTexts = sheet1.vItems.map((v) => sheet1.text.slice(v.start, v.end));
  const isTexts = sheet1.isRanges.map((r) => sheet1.text.slice(r.start, r.end));
  assert.deepEqual(fTexts, [
    'CONCATENATE("<手机号A>","号")',
    "4+4",
    'IF(A1="<手机号A>&X","a","b")',
  ]);
  assert.deepEqual(vTexts, ["<手机号A>号", "a"]);
  assert.deepEqual(isTexts, ["<手机号A>", "<手机号A>"]);
  assert.ok(!sheet1.text.includes(PHONE));

  // Structure: codes are XML-escaped on the wire (never raw markup).
  const sheet1Raw = await zipOut.file("xl/worksheets/sheet1.xml")!.async("string");
  assert.ok(!sheet1Raw.includes("<手机号"));
  assert.ok(sheet1Raw.includes("&lt;手机号A&gt;"));

  // sst round trip: the shared face re-parses to the expected strings.
  const sst = scanSharedStrings(await zipOut.file("xl/sharedStrings.xml")!.async("string"));
  const siTexts = sst.siRanges.map((r) => sst.text.slice(r.start, r.end));
  assert.deepEqual(siTexts, ["<手机号A>", "<手机号B>", "备注"]);

  // Unified mapping across faces: ledger resolves the code everywhere.
  const restored = result.ledger.restore("<手机号A>");
  assert.equal(restored.text, PHONE);
});

test("xlsx zip path: no surfaces -> every part byte-identical, face counts zero", async () => {
  const zip = new JSZip();
  zip.file(
    "xl/worksheets/sheet1.xml",
    '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="n"><v>12345</v></c><c r="A2"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>',
  );
  const input = (await zip.generateAsync({ type: "uint8array" })) as Uint8Array;
  const engine = aliasEngine();
  const result = await scrubXlsxBuffer(input, engine, {
    strategy: "zip_shared_strings",
  });
  const zipIn = await JSZip.loadAsync(input);
  const zipOut = await JSZip.loadAsync(result.xlsx);
  const a = await zipIn.file("xl/worksheets/sheet1.xml")!.async("uint8array");
  const b = await zipOut.file("xl/worksheets/sheet1.xml")!.async("uint8array");
  assert.ok(Buffer.from(b).equals(Buffer.from(a)), "face-free sheet byte-identical");
  const wbReceipt = result.writeback;
  assert.equal(wbReceipt.changesApplied, 0);
  assert.equal(wbReceipt.formulaCells, 1);
  assert.equal(wbReceipt.formulaLiteralsEdited, 0);
  assert.equal(wbReceipt.cachedValuesSanitized, 0);
  assert.equal(wbReceipt.inlineStringsTotal, 0);
  assert.equal(wbReceipt.inlineStringsReplaced, 0);
  assert.equal(wbReceipt.sharedStringsTotal, 0);
  assert.equal(wbReceipt.residualHits, 0);
});

// ─── Excel native: fail-closed container checks ──────────────────────────────

function oleContainer(withEncryptedPackage: boolean): Uint8Array {
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  const marker = Buffer.from("EncryptedPackage", "utf16le");
  const body = Buffer.alloc(64, 0x41);
  if (withEncryptedPackage) marker.copy(body, 16);
  return Buffer.concat([Buffer.from(magic), body]);
}

test("xlsx encrypted container: named error to human review, never decrypted; legacy OLE also named", () => {
  assert.throws(
    () => assertPlainXlsxContainer(oleContainer(true)),
    /xlsx_encrypted_manual_review/,
  );
  assert.throws(
    () => assertPlainXlsxContainer(oleContainer(false)),
    /xlsx_unsupported_container/,
  );
});

test("xlsx encrypted workbook: scrubXlsxBuffer refuses without any decrypt attempt (default and forced zip strategy alike)", async () => {
  const encrypted = oleContainer(true);
  const engine = aliasEngine();
  await assert.rejects(
    () => scrubXlsxBuffer(new Uint8Array(encrypted), engine),
    /xlsx_encrypted_manual_review/,
  );
  await assert.rejects(
    () =>
      scrubXlsxBuffer(new Uint8Array(encrypted), engine, {
        strategy: "zip_shared_strings",
      }),
    /xlsx_encrypted_manual_review/,
  );
});

// ─── Excel native: header row option + scanner units ─────────────────────────

async function buildWorkbookWithTitleRow(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("表");
  ws.addRow(["人员表（2026 年）"]);
  ws.addRow(["姓名", "证件号"]);
  ws.addRow(["张三", ID_BAD]);
  return (await wb.xlsx.writeBuffer()) as unknown as Uint8Array;
}

test("xlsx spreadsheetHeaderSearchRows: header row 2 found when declared, not found with the default row 1", async () => {
  const input = await buildWorkbookWithTitleRow();
  const engine = partialEngine();

  const withDefault = await scrubXlsxBuffer(input, engine);
  assert.equal(withDefault.writeback.headerColumns.length, 0);
  const textsDefault = await cellTextsOf(withDefault.xlsx);
  assert.equal(textsDefault.get("表!B3"), ID_BAD, "no semantics, no structural scan");

  const withOption = await scrubXlsxBuffer(input, engine, {
    spreadsheetHeaderSearchRows: [2],
  });
  const found = withOption.writeback.headerColumns.map((c) => c.category);
  assert.ok(found.includes("id_card"));
  const textsOption = await cellTextsOf(withOption.xlsx);
  assert.equal(textsOption.get("表!B3"), "110105********4219");
  assert.ok(withOption.writeback.headerHits >= 1);
});

test("xlsx bad header row option: named error (fail closed)", async () => {
  const input = await buildWorkbookWithTitleRow();
  const engine = partialEngine();
  await assert.rejects(
    () => scrubXlsxBuffer(input, engine, { spreadsheetHeaderSearchRows: [0] }),
    /xlsx_bad_header_row/,
  );
});

test("scanSharedStrings: plain, rich-run and entity strings; node offsets align with the text flow", () => {
  const raw =
    '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3" uniqueCount="3">' +
    "<si><t>13812345678</t></si>" +
    "<si><r><t>A&amp;B</t></r><r><t>路1号</t></r></si>" +
    '<si><t xml:space="preserve">  尾随空格 </t></si>' +
    "</sst>";
  const scan = scanSharedStrings(raw);
  const siTexts = scan.siRanges.map((r) => scan.text.slice(r.start, r.end));
  assert.deepEqual(siTexts, ["13812345678", "A&B路1号", "  尾随空格 "]);
  // Every t node's character window must align with the decoded text.
  for (const node of scan.nodes) {
    assert.equal(node.chars.length, scan.text.slice(node.docStart, node.docEnd).length);
  }
  assert.ok(scan.nodes.length >= 4);
});

test("cellValueInfo: strings, numbers, rich text, hyperlinks, formulas; dates/errors out of scope", () => {
  assert.deepEqual(cellValueInfo("文本"), { kind: "string", text: "文本" });
  assert.deepEqual(cellValueInfo(13812345678), {
    kind: "number",
    text: "13812345678",
  });
  const rich = cellValueInfo({ richText: [{ text: "138" }, { text: "12345678" }] });
  assert.equal(rich!.kind, "richtext");
  assert.equal(rich!.text, "13812345678");
  const hl = cellValueInfo({ text: "13812345678", hyperlink: "http://x" });
  assert.equal(hl!.kind, "hyperlink");
  const formula = cellValueInfo({ formula: "A1&1", result: "13812345678" });
  assert.equal(formula!.kind, "formula");
  assert.equal(formula!.text, "13812345678");
  const shared = cellValueInfo({ sharedFormula: "A1", result: 8 });
  assert.equal(shared!.kind, "shared_formula");
  assert.equal(shared!.text, "8");
  assert.equal(cellValueInfo(new Date(2026, 1, 1)), null);
  assert.equal(cellValueInfo({ error: "#N/A" }), null);
  assert.equal(cellValueInfo(null), null);
});

test("header keyword table: longest keyword wins, case-insensitive for ASCII", () => {
  assert.equal(matchHeaderCategory("身份证号")!.category, "id_card");
  assert.equal(matchHeaderCategory("身份证号")!.keyword, "身份证号");
  assert.equal(matchHeaderCategory("统一社会信用代码")!.category, "uscc");
  assert.equal(matchHeaderCategory("被告人身份证号（必填）")!.category, "id_card");
  assert.equal(matchHeaderCategory("Email 地址")!.category, "email");
  assert.equal(matchHeaderCategory("备注"), null);
  assert.equal(matchHeaderCategory("金额"), null);
  assert.ok(HEADER_FIELD_KEYWORDS.length >= 20);
});

// ─── Word table engine (docx) ────────────────────────────────────────────────

const DOC_TABLE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W_NS}><w:body>` +
`<w:p><w:r><w:t>人员明细表：</w:t></w:r></w:p>` +
`<w:tbl><w:tr>` +
`<w:tc><w:p><w:r><w:t>姓名</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>证件号</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>联系方式</w:t></w:r></w:p></w:tc>` +
`</w:tr><w:tr>` +
`<w:tc><w:p><w:r><w:t>张三</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>${ID_BAD}</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>${PHONE}</w:t></w:r></w:p></w:tc>` +
`</w:tr><w:tr>` +
`<w:tc><w:p><w:r><w:t>李四</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>${ID_VALID}</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>${COMPANY_A}</w:t></w:r></w:p></w:tc>` +
`</w:tr></w:tbl>` +
`<w:p><w:r><w:t>表外段落 ${PHONE2}（手机号）。</w:t></w:r></w:p>` +
`</w:body></w:document>`;

const DOC_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

const DOC_CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
`<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
`<Default Extension="xml" ContentType="application/xml"/>` +
`<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
`</Types>`;

async function buildDocxTableFixture(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", DOC_CONTENT_TYPES_XML);
  zip.file("_rels/.rels", DOC_RELS_XML);
  zip.file("word/document.xml", DOC_TABLE_XML);
  return (await zip.generateAsync({ type: "uint8array" })) as Uint8Array;
}

test("docx table engine: header semantics mask the checksum-broken id under its column; structure counts and round trip hold", async () => {
  const input = await buildDocxTableFixture();
  const engine = partialEngine();
  const result = await scrubDocxBuffer(input, engine);
  const writeback = result.writeback;

  // Table bookkeeping: one table, nine cells (3x3).
  assert.equal(writeback.tables, 1);
  assert.equal(writeback.tableCells, 9);

  // Header map: three semantic columns found in row 1.
  assert.equal(writeback.headerColumns.length, 3);
  assert.deepEqual(
    writeback.headerColumns.map((c) => `${c.column}:${c.category}`),
    ["1:name", "2:id_card", "3:phone"],
  );
  assert.equal(writeback.headerColumns[0]!.structural, false);
  assert.equal(writeback.headerColumns[1]!.structural, true);

  // The checksum-broken id is masked only through the header hit; the
  // engine-caught spans render through the normal pipeline.
  assert.equal(writeback.headerHits, 1);
  assert.equal(writeback.residualHits, 0);

  // Structure preserved (AGY 断言 2): p/tbl/tr/tc equal pre/post.
  assert.deepEqual(writeback.structure.before, writeback.structure.after);
  assert.equal(writeback.structure.after.tbl, 1);
  assert.equal(writeback.structure.after.tr, 3);
  assert.equal(writeback.structure.after.tc, 9);
  assert.equal(writeback.strategy, "in_place");

  // Round trip: output text carries the sanitized forms only.
  const outZip = await JSZip.loadAsync(result.docx);
  const outXml = await outZip.file("word/document.xml")!.async("string");
  const extract = extractDocxText(outXml);
  assert.ok(!extract.text.includes(ID_BAD));
  assert.ok(!extract.text.includes(ID_VALID));
  assert.ok(!extract.text.includes(PHONE));
  assert.ok(!extract.text.includes(PHONE2));
  assert.ok(!extract.text.includes(COMPANY_A));
  assert.ok(extract.text.includes("110105********4219"), "header-caught id masked in place");
  assert.ok(extract.text.includes("110105********4210"), "engine-caught valid id masked");
  assert.ok(extract.text.includes("138****5678"));
  assert.ok(extract.text.includes("186****6000"), "out-of-table paragraph still sanitized");
});

test("docx table engine: alias mode renders table codes; rebuilt fallback still carries header hits (no silent drop)", async () => {
  const input = await buildDocxTableFixture();
  const engine = aliasEngine();
  const result = await scrubDocxBuffer(input, engine, { strategy: "rebuilt" });
  assert.equal(result.writeback.strategy, "rebuilt");
  assert.ok(!result.text.includes(ID_BAD));
  assert.ok(result.text.includes("<身份证号A>") || result.text.includes("<身份证号B>"));
  assert.ok(!result.text.includes(PHONE));
  assert.ok(result.writeback.headerHits, 1);
  assert.equal(result.writeback.headerHits, 1);
});

test("docx table engine: non-semantic headers change nothing beyond the engine's own detection", async () => {
  // A table whose first row is data (no keywords) finds no semantics and
  // leaves the checksum-broken id alone (honest: the engine missed it and
  // no column semantics exists to catch it).
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W_NS}><w:body><w:tbl><w:tr>` +
`<w:tc><w:p><w:r><w:t>备注一</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>备注二</w:t></w:r></w:p></w:tc>` +
`</w:tr><w:tr>` +
`<w:tc><w:p><w:r><w:t>${ID_BAD}</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>普通文本</w:t></w:r></w:p></w:tc>` +
`</w:tr></w:tbl></w:body></w:document>`;
  const zip = new JSZip();
  zip.file("[Content_Types].xml", DOC_CONTENT_TYPES_XML);
  zip.file("_rels/.rels", DOC_RELS_XML);
  zip.file("word/document.xml", xml);
  const input = (await zip.generateAsync({ type: "uint8array" })) as Uint8Array;
  const engine = partialEngine();
  const result = await scrubDocxBuffer(input, engine);
  assert.equal(result.writeback.headerColumns.length, 0);
  assert.equal(result.writeback.headerHits, 0);
  const outZip = await JSZip.loadAsync(result.docx);
  const outXml = await outZip.file("word/document.xml")!.async("string");
  assert.ok(outXml.includes(ID_BAD), "no semantics -> no structural masking (engine-only behavior)");
});

test("docx table engine: nested table gets its own table id and header rows", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W_NS}><w:body><w:tbl><w:tr>` +
`<w:tc><w:p><w:r><w:t>外层说明</w:t></w:r></w:p>` +
`<w:tbl><w:tr>` +
`<w:tc><w:p><w:r><w:t>证件号</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>备注</w:t></w:r></w:p></w:tc>` +
`</w:tr><w:tr>` +
`<w:tc><w:p><w:r><w:t>${ID_BAD}</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>内层数据</w:t></w:r></w:p></w:tc>` +
`</w:tr></w:tbl></w:tc>` +
`<w:tc><w:p><w:r><w:t>外层右格</w:t></w:r></w:p></w:tc>` +
`</w:tr></w:tbl></w:body></w:document>`;
  const zip = new JSZip();
  zip.file("[Content_Types].xml", DOC_CONTENT_TYPES_XML);
  zip.file("_rels/.rels", DOC_RELS_XML);
  zip.file("word/document.xml", xml);
  const input = (await zip.generateAsync({ type: "uint8array" })) as Uint8Array;
  const engine = partialEngine();
  const result = await scrubDocxBuffer(input, engine);
  assert.equal(result.writeback.tables, 2, "nested table is its own table");
  const innerHeader = result.writeback.headerColumns.find(
    (c) => c.locator === "table2" && c.category === "id_card",
  );
  assert.ok(innerHeader, "inner table header row found");
  assert.equal(innerHeader!.column, "1");
  assert.equal(result.writeback.headerHits, 1);
  const outZip = await JSZip.loadAsync(result.docx);
  const outXml = await outZip.file("word/document.xml")!.async("string");
  assert.ok(!outXml.includes(ID_BAD));
  assert.ok(outXml.includes("110105********4219"));
});
