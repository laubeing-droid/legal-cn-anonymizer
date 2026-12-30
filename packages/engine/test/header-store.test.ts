import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

test('F21 stored header rows auto-apply, explicit/default/disabled provenance and CLI', async () => {
 const dir=mkdtempSync(join(tmpdir(),'lca-f21-')); const engine=createEngine({ner:false,mode:'partial'});
 try {
  const store=join(dir,'rules.json'); writeFileSync(store,JSON.stringify({...emptyRulesStore(),spreadsheetHeaderSearchRows:[2]}));
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('sheet'); ws.addRow(['title']); ws.addRow(['银行卡号']); ws.addRow(['1111111111111111']);
  const input=new Uint8Array(await wb.xlsx.writeBuffer());
  const priorVault=process.env.LCA_VAULT_ROOT;
  process.env.LCA_VAULT_ROOT=join(dir,'vault');
  writeFileSync(join(dir,'custom-rules.json'),readFileSync(store));
  try { const automatic=await scrubXlsxBuffer(input,engine); assert.equal(automatic.writeback.rulesApplied?.source,'store');assert.equal(automatic.writeback.headerHits,1); } finally { if(priorVault===undefined) delete process.env.LCA_VAULT_ROOT; else process.env.LCA_VAULT_ROOT=priorVault; }
  const empty=await scrubXlsxBuffer(input,engine,{rulesStorePath:join(dir,'missing-store.json')}); assert.equal(empty.writeback.rulesApplied?.source,'default');
  const auto=await scrubXlsxBuffer(input,engine,{rulesStorePath:store});
  assert.equal(auto.writeback.rulesApplied?.source,'store'); assert.equal(auto.writeback.headerHits,1);
  const off=await scrubXlsxBuffer(input,engine,{rulesStorePath:store,storeRules:false}); assert.equal(off.writeback.rulesApplied?.source,'default'); assert.equal(off.writeback.headerHits,0);
  const explicit=await scrubXlsxBuffer(input,engine,{rulesStorePath:store,spreadsheetHeaderSearchRows:[1]}); assert.equal(explicit.writeback.rulesApplied?.source,'parameter'); assert.equal(explicit.writeback.headerHits,0);
  const src=join(dir,'in.xlsx'),out=join(dir,'out.xlsx'); writeFileSync(src,input);
  for (const disabled of [false,true]) {
   const run=spawnSync(process.execPath,[fileURLToPath(new URL('../src/cli/lca.ts',import.meta.url)),'scrub','--in',src,'--out',out,'--no-ner','--rules',store,...(disabled?['--no-store-rules']:[])],{encoding:'utf8'});
   assert.equal(run.status,5,run.stderr);assert.equal(run.stdout,'');assert.match(run.stderr,/ner_disabled/);assert.equal(existsSync(out),false);
  }
  const missing=spawnSync(process.execPath,[fileURLToPath(new URL('../src/cli/lca.ts',import.meta.url)),'scrub','--in',src,'--out',out,'--model-dir',join(dir,'absent-model')],{encoding:'utf8',env:{...process.env,LCA_VAULT_ROOT:join(dir,'vault')}});assert.equal(missing.status,5);assert.ok(missing.stderr.includes('model_unavailable'));
 } finally {await engine.dispose();rmSync(dir,{recursive:true,force:true});}
});

