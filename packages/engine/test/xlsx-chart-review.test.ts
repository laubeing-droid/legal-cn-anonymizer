import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { CodeLedger, createEngine } from "../src/index.ts";
import { scrubXlsxBuffer } from "../src/writeback/spreadsheet.ts";
import { verifyPackageTerms } from "../src/review/recipient.ts";

// Synthetic openpyxl workbook. B2 holds the amount and a plain-text note.
// The bar chart anchored at B8 references B2 and has a sensitive title.
const input=readFileSync(new URL("fixtures/review-chart.xlsx",import.meta.url));
const drawing="xl/drawings/drawing1.xml", chart="xl/charts/chart1.xml";
const links="xl/worksheets/_rels/sheet1.xml.rels";
const phone="13812345678", note="18600186000";

async function render(bytes:Uint8Array) {
  const ledger=new CodeLedger("synthetic-chart");
  const engine=createEngine({ledger,mode:"alias",ner:false});
  try {
    return await scrubXlsxBuffer(bytes,engine,
      {ledger,occurrenceReview:true,spreadsheetHeaderSearchRows:[],storeRules:false});
  } finally { await engine.dispose(); }
}

test("reopen a reviewed one-cell chart and plain note with formula, anchor and amount intact",async()=>{
  const source=await JSZip.loadAsync(input);
  assert.ok((await source.file(chart)!.async("string")).includes(phone));
  assert.ok((await source.file("xl/comments/comment1.xml")!.async("string")).includes(note));
  const result=await render(input);
  const zip=await JSZip.loadAsync(result.xlsx,{checkCRC32:true});
  await verifyPackageTerms(zip,[phone,note]);
  const workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(result.xlsx).buffer);
  const cell=workbook.worksheets[0]!.getCell("B2");
  assert.equal(cell.value,5321.5);
  assert.ok(cell.note && cell.note!==note);
  const body=await zip.file(chart)!.async("string");
  assert.ok(body.includes("!$B$2") && body.includes("<a:t>&lt;") && body.includes('val="solid"'));
  assert.ok((await zip.file(drawing)!.async("string")).includes("<row>7</row>"));
});

test("external targets and unsupported chart objects cannot reach the reviewed copy",async()=>{
  const zip=await JSZip.loadAsync(input);
  const raw=await zip.file(links)!.async("string");
  zip.file(links,raw.replace('Id="rId1"','Id="rId1" TargetMode="External"'));
  await assert.rejects(render(await zip.generateAsync({type:"nodebuffer"})),/xlsx_chart_review_required/);
  zip.file(links,raw);
  zip.file(chart,(await zip.file(chart)!.async("string")).replace("</chart>","<externalData/></chart>"));
  await assert.rejects(render(await zip.generateAsync({type:"nodebuffer"})),/xlsx_chart_review_required/);
});
