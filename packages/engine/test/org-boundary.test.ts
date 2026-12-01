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

test('F23 company boundary leaves contextual person for model and keeps company names intact',()=>{
 const canon=loadCanon();
 for (const prefix of ['申请人陈嘉言被','本案申请人陈嘉言被','陈嘉言与','原告陈嘉言与','被告陈嘉言及','被告']) {
  const text=prefix+'南方宏图科技有限公司'; const spans=scanCanon(text,canon,{personSpans:prefix==='陈嘉言与'?[{start:0,end:3}]:[]}).filter(s=>s.ruleId==='org.suffix.cn'); assert.equal(spans.length,1);assert.equal(text.slice(spans[0].start,spans[0].end),'南方宏图科技有限公司');assert.equal(spans[0].start,prefix.length);
 }
 for (const company of ['北京宏图科技有限公司','上海小舟有限公司','被服科技有限公司','天与科技有限公司','天及科技有限公司','北京天与科技有限公司','上海天及科技有限公司']) {const spans=scanCanon(company,canon).filter(s=>s.ruleId==='org.suffix.cn');assert.equal(spans.length,1);assert.equal(company.slice(spans[0].start,spans[0].end),company);}
});

test('F23 actual NER pipeline retains both person and company in owner regression sentence',async()=>{
 const engine=createEngine({mode:'alias'});
 try {for(const text of ['申请人陈嘉言被南方宏图科技有限公司','陈嘉言与南方宏图科技有限公司','本案申请人陈嘉言被南方宏图科技有限公司']){const result=await engine.scrubText(text); const persons=result.receipt.spans.filter(s=>s.type==='name');const orgs=result.receipt.spans.filter(s=>s.type==='org_suffix');assert.ok(persons.some(s=>text.slice(s.start,s.end)==='陈嘉言'));assert.ok(orgs.some(s=>text.slice(s.start,s.end)==='南方宏图科技有限公司'));}} finally {await engine.dispose();}
});
