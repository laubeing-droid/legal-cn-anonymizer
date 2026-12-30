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

test('代付、代收、核对须有关系语境与独立边界，不截相似名称',async()=>{
  const {companyClauseStart}=await import('../src/rules/organizations.ts');
  const start=(before:string,word:string,after:string,n=word.length)=>{
    const firm='北辰澄远贸易有限公司';
    return companyClauseStart(before+word+firm+after,before.length,before.length+word.length+firm.length,before.length+n)-before.length;
  };
  for(const [before,word,after] of [['甲辰机械有限公司','委托','代付。'],['费用123.45 ','元由','代收。'],['请跟进，','核对','原始凭证。']]) {
    assert.equal(start(before,word,after),word.length);
    assert.equal(start(before,word,after,0),0);
    assert.equal(start(before,word,after,word.length+1),0);
    assert.equal(start(before,word,'签收。'),0);
    assert.equal(start('企业全称：',word,after),0);
  }
});

test('只连接一个单元格内有完整候选的同类机构片段，不跨格或改保留项',async()=>{
  const {joinCellCompanies}=await import('../src/rules/organizations.ts');
  const text='苏州川宁\n科技有限公司';
  const regions=[{start:0,end:text.length}];
  const span={start:0,end:5,type:'org_suffix',track:'replace' as const,role:null,codeLabel:'机构名',provenance:'rule' as const};
  const first={...span,sourceSpans:[{...regions[0],type:span.type}]};
  const last={...span,start:5,end:text.length};
  const matches=joinCellCompanies(text,[first,last],regions);
  assert.deepEqual(matches.map(s=>[s.start,s.end,s.reviewRequired]),[[0,text.length,true]]);
  assert.deepEqual(joinCellCompanies(text,[span,last],regions),[span,last]);
  assert.deepEqual(joinCellCompanies(text,[first,last],[{start:0,end:5},{start:5,end:text.length}]),[first,last]);
  for (const other of [{...last,track:'keep' as const},{...last,type:'name'},{...last,role:'原告'}])
    assert.deepEqual(joinCellCompanies(text,[first,other],regions),[first,other]);
});

test('demand letters leave the operative clause and job title only with a matching company proposal', () => {
  const canon = loadCanon();
  const name = '宁川新桥商贸有限公司';
  for (const [lead, clause, tail] of [
    ['我方', '就买卖合同事宜向买受人', '致函。'],
    ['核实后，', '用人单位', '的负责人出庭。'],
    ['留存。', '原始凭证由', '经办人保管。'],
  ]) {
    const text = lead + clause + name + tail;
    const start = lead.length + clause.length;
    const end = start + name.length;
    const scan = (proposal: number) => scanCanon(text, canon, {
      organizationSpans: [{start:proposal, end}]
    }).find(s => s.ruleId === 'org.suffix.cn')!;
    assert.equal(scan(start).start,start);
    // A model that missed the first character must never make the rule drop it.
    assert.ok(scan(start + 1).start <= start);
  }
});

test('counsel after a litigation role and the assigned judge keep their distinct defaults', async () => {
  const text = '委托诉讼代理人郑晓岚律师已向承办法官苏锦文提交凭证。';
  for (const maskCounsel of [false,true]) {
    const engine = createEngine({mode:'alias', maskCounsel});
    try {
      const result = await engine.scrubText(text);
      assert.ok(result.receipt.ner.available);
      assert.equal(result.text.includes('郑晓岚'),!maskCounsel);
      assert.ok(result.text.includes('承办法官苏锦文'));
      const agent = await engine.scrubText('委托诉讼代理人郑晓岚，系当事人姐姐。');
      assert.ok(!agent.text.includes('郑晓岚'));
    } finally { await engine.dispose(); }
  }
});
