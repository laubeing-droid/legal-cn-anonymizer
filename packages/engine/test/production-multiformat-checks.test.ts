import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import {buildDoc97Sample,buildXls97Sample} from '../tools/legacy-samples.ts';
import {readXml,assertGold,assertForward,assertWorkload,assertPixelOutput,checkTextOutput} from '../tools/production-multiformat-checks.ts';
const phone='13812345678',body='金额100元；签订2025年1月1日；公开法条',money='100元',date='2025年1月1日',ordinary='公开法条';
function gold(format:string){const location=(surface:string,line=0)=>({surface:'body',line,start:line?0:body.indexOf(surface),end:(line?0:body.indexOf(surface))+surface.length});return{id:'synthetic-check',format,protectedSurfaces:[{surface:phone,category:'phone',location:{surface:'body',line:2,start:0,end:11}}],preservedMoney:[{surface:money,location:location(money)},{surface:money,location:location(money,1)}],preservedLegalDates:[{surface:date,location:location(date)}],preservedOrdinary:[{surface:ordinary,location:location(ordinary)}]};}
async function docx(mask:boolean,eraseSecond=false){const zip=new JSZip();zip.file('word/document.xml',`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${body}</w:t></w:r></w:p><w:p><w:r><w:t>${eraseSecond?'已删除':money}</w:t></w:r></w:p></w:body></w:document>`);zip.file('word/_rels/document.xml.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="link" Target="https://example.invalid/${mask?'masked':phone}"/></Relationships>`);return zip.generateAsync({type:'nodebuffer'});}
test('XML inspection retains split text, decoded attributes, comments and rejects every DOCTYPE',()=>{
 const parsed=readXml(`<r a='13&#56;12345678'><t>138</t><t>12345678</t><!--hidden--><![CDATA[hidden-cdata]]></r>`);assert.ok(parsed.all.includes(phone));assert.ok(parsed.all.includes('hidden'));assert.ok(parsed.all.includes('hidden-cdata'));
 assert.throws(()=>readXml('<!DOCTYPE r SYSTEM "file:///synthetic-never-opened"><r/>'),/doctype_forbidden/);assert.throws(()=>readXml('<!DOCTYPE r [<!ENTITY x "synthetic">]><r>&x;</r>'),/doctype_forbidden/);assert.throws(()=>readXml('<r><a></r>'),/xml_parse_failed/);
});
test('DOCX actual relation attribute leaks fail; removing one repeated kept fact fails at its own paragraph',async()=>{
 const input=await docx(false),good=await docx(true);await checkTextOutput(input,good,'docx',gold('docx'));
 await assert.rejects(checkTextOutput(input,input,'docx',gold('docx')),/protected_surface_remaining/);
 await assert.rejects(checkTextOutput(input,await docx(true,true),'docx',gold('docx')),/preserved_occurrence_changed/);
});
test('XLSX actual cells are checked separately even when the same fact remains in another cell',async()=>{
 const build=async(mask:boolean,erase=false)=>{const wb=new ExcelJS.Workbook(),sheet=wb.addWorksheet('行文');wb.creator=mask?'masked':phone;sheet.getCell('A1').value=body;sheet.getCell('A2').value=erase?'已删除':money;return Buffer.from(await wb.xlsx.writeBuffer());};
 const value=gold('xlsx');for(const item of [...value.preservedMoney,...value.preservedLegalDates,...value.preservedOrdinary])Object.assign(item.location,{sheet:'行文',cell:item.location.line?'A2':'A1'});
 const input=await build(false);await checkTextOutput(input,await build(true),'xlsx',value);await assert.rejects(checkTextOutput(input,await build(true,true),'xlsx',value),/preserved_occurrence_changed/);
});
for(const format of ['doc','xls','txt','md'])test(`${format} real format retained facts and missing local occurrence`,async()=>{
 const build=(mask:boolean,erase=false)=>{const lines=[body,erase?'已删除':money,mask?'***********':phone];if(format==='doc')return Buffer.from(buildDoc97Sample({paragraphs:lines,padWordDoc:true}));if(format==='xls')return Buffer.from(buildXls97Sample([{name:'行文',cells:lines.map((value,row)=>({kind:'label' as const,row,col:0,value}))}]));return Buffer.from(format==='md'?lines.join('\n\n'):lines.join('\n'));};
 const value=gold(format);if(format==='xls')for(const item of [...value.preservedMoney,...value.preservedLegalDates,...value.preservedOrdinary])Object.assign(item.location,{sheet:'行文',cell:item.location.line?'A2':'A1'});
 const input=build(false);await checkTextOutput(input,build(true),format,value);await assert.rejects(checkTextOutput(input,build(true,true),format,value),/preserved_occurrence_changed/);
});
test('empty gold and missing/zero/partial multi-page neural-forward evidence fail',()=>{
 assert.throws(()=>assertGold({...gold('txt'),protectedSurfaces:[]}),/targets_missing/);assert.throws(()=>assertForward(null,1),/forward_batches/);assert.throws(()=>assertForward({pass1:{batches:0}},1),/forward_batches/);assert.throws(()=>assertForward([{pass1:{batches:1}},null],2),/forward_batches/);assertForward([{pass1:{batches:1}},{pass1:{batches:2}}],2);
});
test('short raw buffers and out-of-bounds gold cannot become black/empty-slice false passes; outside pixels are independently protected',()=>{
 const before=Buffer.alloc(12,255),after=Buffer.from(before),regions=[{role:'protect',rect:{x:0,y:0,width:1,height:1}}];after.fill(0,0,3);assertPixelOutput(before,after,2,2,regions);
 assert.throws(()=>assertPixelOutput(before,Buffer.alloc(0),2,2,regions),/pixel_length/);assert.throws(()=>assertPixelOutput(before,after,2,2,[{role:'protect',rect:{x:3,y:0,width:1,height:1}}]),/bounds_invalid/);assert.throws(()=>assertPixelOutput(before,Buffer.alloc(12),2,2,regions),/outside_pixels_changed/);
});
test('full corpus requires nine actual unique format quotas; duplicate identity and omitted format fail',()=>{
 const quotas={doc:100,docx:200,xls:100,xlsx:200,pdf:150,png:100,jpeg:50,md:50,txt:50};let id=0;const documents=Object.entries(quotas).flatMap(([format,count])=>Array.from({length:count},()=>({format,id:String(++id),path:`input-${id}`,sha256:`hash-${id}`}))),manifest={schema:'production-multiformat-corpus-v1',documents};assertWorkload(manifest,false);
 const duplicate=structuredClone(manifest);duplicate.documents[1]!.id=duplicate.documents[0]!.id;assert.throws(()=>assertWorkload(duplicate,false),/duplicate_input_id/);
 const omitted=structuredClone(manifest);omitted.documents[0]!.format='txt';assert.throws(()=>assertWorkload(omitted,false),/format_quota/);
});
