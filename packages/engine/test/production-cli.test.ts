import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, symlinkSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { PDFDocument } from '@cantoo/pdf-lib';
import { CodeLedger, matterLedgerPath } from '../src/index.ts';

const cli = join(import.meta.dirname, '../src/cli/lca.ts');
const material = '合成材料，联系电话13812345678。';
const run = (args: string[], env: NodeJS.ProcessEnv, input='') => spawnSync(process.execPath,[cli,...args],{encoding:'utf8',input,env,timeout:120000});

test('production CLI blocks before stdout, target file and ledger creation when NER is unavailable',()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-cli-'));
 try {
  const missing=join(dir,'missing-model');mkdirSync(missing);
  const env={...process.env,LCA_VAULT_ROOT:join(dir,'vault')};
  for(const file of [false,true]) {
   const out=join(dir,'out.txt'); const r=run(['scrub','--model-dir',missing,'--matter','closed',...(file?['--out',out]:[])],env,material);
   assert.equal(r.status,5,r.stderr);assert.equal(r.stdout,'');assert.ok(r.stderr.includes('model_unavailable'),r.stderr);assert.equal(existsSync(out),false);assert.equal(existsSync(matterLedgerPath(env.LCA_VAULT_ROOT,'closed')),false);
  }
  const clipboard=run(['clip','--text',material,'--model-dir',missing,'--print'],env);
  assert.equal(clipboard.status,5,clipboard.stderr);assert.equal(clipboard.stdout,'');assert.ok(clipboard.stderr.includes('model_unavailable'));
  assert.equal(readdirSync(dir).some(n=>n.endsWith('.tmp')),false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a broken local OCR installation gives one stable error, no paths, no review or output',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-incomplete-'));
 try{
  // Isolate the executable tree. Never move a real model or change its manifest.
  const root=join(import.meta.dirname,'..');
  for(const item of ['src','rules','package.json'])cpSync(join(root,item),join(dir,item),{recursive:true});
  symlinkSync(join(root,'node_modules'),join(dir,'node_modules'),'junction');
  mkdirSync(join(dir,'models'));
  cpSync(join(root,'../../models/manifest.json'),join(dir,'models/manifest.json'));
  const input=join(dir,'private-name.pdf'),out=join(dir,'copy.pdf');
  const pdf=await PDFDocument.create();
  pdf.addPage().drawText('Synthetic');
  writeFileSync(input,await pdf.save());
  const r=spawnSync(process.execPath,[join(dir,'src/cli/lca.ts'),'review','--in',input,'--out',out,'--matter','closed','--no-transcript'],{
   cwd:dir,env:{...process.env,LCA_NO_BROWSER:'1',LCA_VAULT_ROOT:join(dir,'vault')},
   encoding:'utf8',timeout:30000,
  });
  assert.equal(r.status,5);
  assert.equal(r.stdout,'');
  assert.equal(r.stderr.trim(),'runtime failure: ocr_model_unavailable');
  assert.equal(existsSync(out),false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('production CLI native document routes parse actual containers and withhold all unreviewed bytes',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-formats-'));
 try {
  const zip=new JSZip();zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="main"/></Types>');zip.file('word/document.xml',`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${material}</w:t></w:r></w:p></w:body></w:document>`);
  const workbook=new ExcelJS.Workbook();workbook.addWorksheet('Synthetic').getCell('A1').value=material;
  const pdf=await PDFDocument.create();pdf.addPage().drawText('Synthetic contact 13812345678');
  const cases:Record<string,Uint8Array|string>={docx:await zip.generateAsync({type:'uint8array'}),xlsx:new Uint8Array(await workbook.xlsx.writeBuffer()),pdf:await pdf.save(),md:'# Synthetic\n'+material,doc:readFileSync(join(import.meta.dirname,'fixtures/legacy/office-probe.doc')),xls:readFileSync(join(import.meta.dirname,'fixtures/legacy/office-probe.xls'))};
  for(const [extension,bytes] of Object.entries(cases)) {
   const input=join(dir,'input.'+extension),out=join(dir,'out.'+extension);writeFileSync(input,bytes);const before=readFileSync(input);
   const r=run(['scrub','--in',input,'--out',out,'--no-ner'],{...process.env,LCA_VAULT_ROOT:join(dir,'vault')});
   assert.equal(r.status,5,extension+': '+r.stderr);assert.equal(r.stdout,'');assert.ok(r.stderr.includes('disabled'),extension+': '+r.stderr);assert.equal(existsSync(out),false);assert.deepEqual(readFileSync(input),before);
  }
  const malformed=join(dir,'bad.docx');writeFileSync(malformed,material);
  const r=run(['scrub','--in',malformed,'--out',join(dir,'bad-out.docx'),'--no-ner'],process.env);
  assert.equal(r.status,1);assert.equal(r.stdout,'');assert.equal(existsSync(join(dir,'bad-out.docx')),false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('production CLI rejects existing targets, unsupported binary types and malformed UTF-8 without mutation',()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-target-'));
 try {
  const input=join(dir,'input.txt');writeFileSync(input,material);const existing=join(dir,'existing.txt');writeFileSync(existing,'PRESERVE');
  const r=run(['scrub','--in',input,'--out',existing,'--no-ner'],process.env);assert.equal(r.status,1);assert.match(r.stderr,/output_already_exists/);assert.equal(readFileSync(existing,'utf8'),'PRESERVE');
  const same=run(['scrub','--in',input,'--out',input,'--no-ner'],process.env);assert.equal(same.status,1);assert.equal(readFileSync(input,'utf8'),material);
  for(const extension of ['png','docm','pptx']) {const binary=join(dir,'input.'+extension);writeFileSync(binary,Buffer.from([0,255,0]));const attempt=run(['scrub','--in',binary,'--out',join(dir,'new'),'--no-ner'],process.env);assert.equal(attempt.status,1);assert.match(attempt.stderr,/input_format_unsupported/);assert.equal(attempt.stdout,'');}
  writeFileSync(input,Buffer.from([0xff,0xfe,0xff]));const bad=run(['scrub','--in',input,'--no-ner'],process.env);assert.equal(bad.status,1);assert.equal(bad.stdout,'');
  const binary=join(dir,'review.docx');writeFileSync(binary,material);const review=run(['review','--in',binary,'--matter','review-demo','--no-ner'],process.env);assert.equal(review.status,1);assert.match(review.stderr,/review_format_unsupported/);assert.equal(review.stdout,'');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('production CLI concurrent file publication permits one full result and never overwrites the winner',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-publish-'));
 try {
  const vault=join(dir,'vault'),ledger=new CodeLedger('restore-demo');const code=ledger.allocateFor({surface:material,splitTag:null},'测试').code;ledger.save(matterLedgerPath(vault,'restore-demo'));
  const out=join(dir,'restored.txt');
  const task=()=>new Promise<{status:number|null;stdout:string;stderr:string}>(resolve=>{const child=spawn(process.execPath,[cli,'restore','--matter','restore-demo','--out',out],{env:{...process.env,LCA_VAULT_ROOT:vault},stdio:'pipe'});let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);child.on('close',status=>resolve({status,stdout,stderr}));child.stdin.end(code);});
  const results=await Promise.all([task(),task()]);assert.deepEqual(results.map(r=>r.status).sort(),[0,1]);assert.equal(readFileSync(out,'utf8'),material);assert.ok(results.every(r=>r.stdout===''));assert.equal(readdirSync(dir).some(n=>n.endsWith('.tmp')),false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
