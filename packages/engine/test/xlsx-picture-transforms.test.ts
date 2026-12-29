import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import sharp from "sharp";
import { CodeLedger } from "../src/ledger/ledger.ts";
import { sheetImageLayout } from "../src/review/recipient.ts";
import { scrubXlsxBuffer } from "../src/writeback/spreadsheet.ts";
import { restorePictureTransforms } from "../src/writeback/xlsx-pictures.ts";

const drawing = "xl/drawings/drawing1.xml";
const zero = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm>';
const nonzero = '<a:xfrm><a:off x="1524" y="1333500"/><a:ext cx="5867400" cy="1571625"/></a:xfrm>';

async function original() {
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet("结算");
  ws.getCell("D2").value = 7211.85;
  const buffer = await sharp({create:{width:280,height:88,channels:3,background:"#fff"}}).png().toBuffer();
  ws.addImage(book.addImage({buffer:buffer as unknown as ExcelJS.Buffer,extension:"png"}), "A8:D14");
  const roundtrip = Buffer.from(await book.xlsx.writeBuffer());
  const source = await JSZip.loadAsync(roundtrip);
  const xml = await source.file(drawing)!.async("string");
  assert.ok(xml.includes(zero));
  return { source, xml, roundtrip };
}

test("reviewed XLSX restores nonzero transform, without carrying picture metadata", async () => {
  const { source, xml } = await original();
  source.file(drawing, xml.replace(zero,nonzero).replace("<xdr:cNvPr ", '<xdr:cNvPr descr="internal-only-marker" '));
  const input = await source.generateAsync({ type: "nodebuffer" });
  const ledger = new CodeLedger("test-anchors");
  const result = await scrubXlsxBuffer(input, {
    async scrubText(text) { return {text, ledger, receipt:{spans:[],mode:"alias"}}; },
  }, { ledger, occurrenceReview:true, spreadsheetHeaderSearchRows:[], storeRules:false });
  const output = await JSZip.loadAsync(result.xlsx);
  const body = await output.file(drawing)!.async("string");
  assert.equal(result.writeback.strategy, "excel_model");
  assert.ok(body.includes(nonzero));
  assert.ok(!body.includes("internal-only-marker"));
  assert.equal(await sheetImageLayout(output), await sheetImageLayout(source));
});

test("restoration refuses changed anchors, invalid extents, extra attributes, rotation and malformed transforms", async () => {
  const { source, xml, roundtrip } = await original();
  const variants = [
    xml.replace(zero,nonzero).replace("<xdr:row>7", "<xdr:row>6"),
    xml.replace(zero,nonzero.replace('cx="5867400"', 'cx="-1"')),
    xml.replace(zero,nonzero.replace('cy="1571625"', 'cy="0"')),
    xml.replace(zero,nonzero.replace('x="1524"', 'x="1e5"')),
    xml.replace(zero,nonzero.replace('x="1524"', 'x="1524" name="not-a-coordinate"')),
    xml.replace(zero,nonzero.replace('<a:xfrm>', '<a:xfrm rot="60000">')),
    xml.replace(zero,nonzero.replace('<a:ext', '<a:off')),
    xml.replace(zero,nonzero + nonzero),
  ];
  for (const variant of variants) {
    source.file(drawing, variant);
    await assert.rejects(restorePictureTransforms(source,roundtrip), /xlsx_payload_visual_review_required/);
  }
});
