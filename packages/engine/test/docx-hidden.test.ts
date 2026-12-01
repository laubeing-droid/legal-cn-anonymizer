import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { createEngine } from '../src/engine.ts';
import { scrubXlsxBuffer } from '../src/writeback/spreadsheet.ts';
import { scrubDocxBuffer } from '../src/writeback/docx.ts';
import { emptyRulesStore } from '../src/rules/custom.ts';
import { scanCanon } from '../src/rules/engine.ts';
import { loadCanon } from '../src/rules/canon.ts';

test('F22 hidden field instructions sanitized while field scaffold survives; people family removed',async()=>{
 const zip=new JSZip();
 const ns='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
 zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="main"/><Override PartName="/word/people.xml" ContentType="people"/></Types>');
 zip.file('word/document.xml',`<w:document ${ns}><w:body><w:p><w:r><w:t>联系13812345678</w:t></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> HYPERLINK "https://synthetic.</w:instrText></w:r><w:r><w:instrText>invalid/13812345678" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>打开链接</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:body></w:document>`);
 zip.file('word/people.xml','<w15:people><w15:person w15:author="SyntheticAuthor"/></w15:people>');
 zip.file('word/_rels/document.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="p" Target="people.xml" Type="people"/></Relationships>');
 const engine=createEngine({ner:false,mode:'partial'});
 try{for(const removeComments of [false,true]){const result=await scrubDocxBuffer(await zip.generateAsync({type:'uint8array'}),engine,{removeComments}); const out=await JSZip.loadAsync(result.docx); const xml=await out.file('word/document.xml')!.async('string'); assert.ok(!xml.includes('13812345678'));assert.ok(xml.includes('HYPERLINK')); assert.equal((xml.match(/w:fldCharType=/g)??[]).length,3);assert.equal(out.file('word/people.xml'),null);assert.ok(!(await out.file('[Content_Types].xml')!.async('string')).includes('people.xml'));assert.ok(!(await out.file('word/_rels/document.xml.rels')!.async('string')).includes('people.xml'));assert.equal(result.writeback.fieldInstructions?.scanned,2);assert.equal(result.writeback.fieldInstructions?.structurePreserved,true);assert.equal(result.writeback.fieldInstructions?.hyperlinkClickability,'not_verified');assert.equal(result.writeback.textRoundTrip,true);}}finally{await engine.dispose();}
});

