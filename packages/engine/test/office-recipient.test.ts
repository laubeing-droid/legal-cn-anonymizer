import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import AdmZip from "adm-zip";
import { createEngine } from "../src/index.ts";
import { scrubXlsxBuffer } from "../src/writeback/spreadsheet.ts";

test("recipient cannot recover archive or member comments via the XLSX ZIP writer", async () => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("清单").addRow(["合成文字",38000]);
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
  (zip as JSZip & {comment:string}).comment = "SYNTHETIC-PRIVATE-ARCHIVE";
  zip.file("xl/workbook.xml")!.comment = "SYNTHETIC-PRIVATE-MEMBER";
  const input = await zip.generateAsync({type:"nodebuffer"});
  const before = new AdmZip(input);
  assert.equal(before.getZipComment(),"SYNTHETIC-PRIVATE-ARCHIVE");
  assert.equal(before.getZipEntryComment("xl/workbook.xml"),"SYNTHETIC-PRIVATE-MEMBER");
  const engine = createEngine({mode:"alias",ner:false});
  try {
    const {xlsx} = await scrubXlsxBuffer(input, engine, {strategy:"zip_shared_strings",storeRules:false});
    const delivered = new AdmZip(Buffer.from(xlsx));
    assert.deepEqual([delivered.getZipComment(), delivered.getZipEntryComment("xl/workbook.xml")].map(x=>x.length), [0,0]);
    const opened = new ExcelJS.Workbook();
    await opened.xlsx.load(Buffer.from(xlsx));
    assert.equal(opened.getWorksheet("清单")!.getCell("B1").value,38000);
  } finally { await engine.dispose(); }
});
