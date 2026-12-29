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

test('employment clauses keep the role and verb when NER agrees on both employer boundaries', () => {
  const canon = loadCanon();
  const company = '北京宏图科技有限公司';
  for (const [prefix, position] of [
    ['被告为', '职员'], ['原告系', '员工'], ['被申请人是', '的职工'],
  ]) {
    const text = prefix + company + position + '林晓梅，月工资4500元。';
    const expected = { start: prefix.length, end: prefix.length + company.length };
    const hits = scanCanon(text, canon, { organizationSpans: [expected] })
      .filter(s => s.ruleId === 'org.suffix.cn');
    assert.deepEqual(hits.map(({ start, end }) => ({ start, end })), [expected]);
  }
  // A verb-like character may actually belong to the company. An employment
  // noun, the party label and an exact model boundary must all be present.
  for (const [prefix, tail, modelOffset] of [
    ['被告', '支付货款。', 1], ['被告', '职员。', 0], ['被告', '职员。', 2],
    ['', '职员。', 1], ['被告', '职员。', null],
  ] as const) {
    const name = '为民科技有限公司';
    const text = prefix + name + tail;
    const end = prefix.length + name.length;
    const organizationSpans = modelOffset === null ? [] : [{ start: prefix.length + modelOffset, end }];
    const hits = scanCanon(text, canon, { organizationSpans }).filter(s => s.ruleId === 'org.suffix.cn');
    assert.deepEqual(hits.map(s => [s.start, s.end]), [[prefix.length, end]]);
  }
});

test('agency on a receipt survives without trimming a registered name or trusting a partial model tail', () => {
  const canon = loadCanon();
  const company = '远帆航运有限公司';
  const scan = (left:string, prefix:string, right:string, offset:number) => {
    const start=left.length, end=start+prefix.length+company.length;
    const text=left+prefix+company+right;
    const orgs=scanCanon(text,canon,{organizationSpans:[{start:start+offset,end}]}).filter(v=>v.ruleId==='org.suffix.cn');
    assert.equal(orgs.length,1);
    assert.equal(orgs[0]!.end,end);
    return orgs[0]!.start-start;
  };
  assert.equal(scan('已付人民币12,650.80元，','系代','收取。',2),2);
  assert.equal(scan('已付500元，','是代','垫付。',3),2);
  assert.equal(scan('收款人：','系代','收取。',2),0);
  assert.equal(scan('已付500元，','系代','开具收据。',2),0);
  assert.equal(scan('已付500元，','系代','收取。',0),0);
});
