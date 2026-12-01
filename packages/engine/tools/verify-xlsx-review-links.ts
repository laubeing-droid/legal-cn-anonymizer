import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {createEngine} from '../src/engine.ts';
import {CodeLedger} from '../src/ledger/ledger.ts';
import {prepareDocumentReview} from '../src/review/document.ts';
import {ReviewSession} from '../src/review/session.ts';
import {ReviewArchive} from '../src/review/archive.ts';

export type LinkCase='normal-kept'|'pii-removed'|'mixed-links'|'unsafe-scheme'|'unrelated-part';
export async function verifyXlsxReviewLinks(kind:LinkCase,root?:string) {
 const wb=new ExcelJS.Workbook(),sheet=wb.addWorksheet('合成链接表');
 const normal='https://example.invalid/reference',sensitive='https://example.invalid/?phone=13812345678';
 sheet.getCell('A1').value={text:'合成链接说明',hyperlink:kind==='pii-removed'||kind==='mixed-links'?sensitive:kind==='unsafe-scheme'?'file:///synthetic/local':normal};
 sheet.getCell('A1').font={bold:true};sheet.getCell('A1').fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFEEDDCC'}};
 sheet.mergeCells('C1:D1');sheet.getCell('C1').value='合成合并单元格';
 sheet.getCell('A2').value=100;sheet.getCell('A2').numFmt='0.00';sheet.getCell('B2').value='开庭日期2027年3月3日';
 if(kind==='mixed-links') sheet.getCell('B1').value={text:'合成正常链接',hyperlink:normal};
 const zip=await JSZip.loadAsync(await wb.xlsx.writeBuffer());
 if(kind==='unrelated-part') zip.file('xl/synthetic-preserve.bin',Buffer.from('synthetic unrecognized part'));
 const input=await zip.generateAsync({type:'nodebuffer'}),original=Buffer.from(input);
 if(root) {mkdirSync(root,{recursive:true});writeFileSync(resolve(root,`${kind}.input.xlsx`),input);}
 const engine=createEngine({mode:'full',ner:false}),ledger=new CodeLedger(`synthetic-${kind}`);
 try {
  if(kind==='unsafe-scheme'||kind==='unrelated-part') {
   const error=kind==='unsafe-scheme'?'xlsx_external_resource_review_required':'review_xlsx_structure_verification_failed';
   await assert.rejects(prepareDocumentReview(input,engine,ledger,'xlsx'),new RegExp(error));
   assert.ok(input.equals(original));return {kind,status:'pass',expectedError:error,inputUnchanged:true};
  }
  const prepared=await prepareDocumentReview(input,engine,ledger,'xlsx');
  const detection=await engine.detectText(prepared.text);
  const session=new ReviewSession({text:prepared.text,detection,mode:'full',ledger,archive:ReviewArchive.loadOrCreate(null,ledger.matterId)});
  for(const span of session.spansView()) {
   if(prepared.text.slice(span.start,span.end)===normal) session.exempt(span.index);
   else session.confirm(span.index);
  }
  const result=await prepared.render(session.buildPlan());
  const output=new ExcelJS.Workbook();await output.xlsx.load(result.bytes as ExcelJS.Buffer);
  const out=output.worksheets[0]!;
  assert.equal(output.worksheets.length,1);assert.equal(out.name,sheet.name);
  assert.equal(out.getCell('A1').text,'合成链接说明');assert.deepEqual(out.getCell('A1').font,sheet.getCell('A1').font);assert.deepEqual(out.getCell('A1').fill,sheet.getCell('A1').fill);
  assert.deepEqual(out.model.merges,sheet.model.merges);assert.equal(out.getCell('C1').value,'合成合并单元格');
  assert.equal(out.getCell('A2').value,100);assert.equal(out.getCell('A2').numFmt,'0.00');assert.equal(out.getCell('B2').value,'开庭日期2027年3月3日');
  const outputZip=await JSZip.loadAsync(result.bytes),relName='xl/worksheets/_rels/sheet1.xml.rels';
  assert.ok(outputZip.file(relName));
  const rels=await outputZip.file(relName)!.async('string');
  if(kind==='normal-kept') assert.equal((out.getCell('A1').value as ExcelJS.CellHyperlinkValue).hyperlink,normal);
  else {
   assert.equal(typeof out.getCell('A1').value,'string');assert.ok(!rels.includes('13812345678'));assert.ok(!rels.includes(sensitive));
   if(kind==='mixed-links') assert.equal((out.getCell('B1').value as ExcelJS.CellHyperlinkValue).hyperlink,normal);
   else assert.equal([...rels.matchAll(/<Relationship\b/g)].length,0);
  }
  assert.equal(result.writeback.structurePreserved,true);assert.deepEqual(result.writeback.entriesLost,[]);
  assert.ok(input.equals(original));
  if(root) writeFileSync(resolve(root,`${kind}.output.xlsx`),result.bytes);
  return {kind,status:'pass',inputUnchanged:true,structurePreserved:true,entriesLost:result.writeback.entriesLost,hyperlinksRemoved:result.writeback.hyperlinksRemoved};
 } finally {await engine.dispose();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
 const root=resolve(process.argv[2]??'施工门禁/prod-format-xlsx-links');mkdirSync(root,{recursive:true});const rows=[];
 for(const kind of ['normal-kept','pii-removed','mixed-links','unsafe-scheme','unrelated-part'] as const) rows.push(await verifyXlsxReviewLinks(kind,root));
 writeFileSync(resolve(root,'results.json'),JSON.stringify({pass:rows.length,total:rows.length,rows},null,2)+'\n');console.log(JSON.stringify({pass:rows.length,total:rows.length,rows},null,2));
}
