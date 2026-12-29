import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import ExcelJS from 'exceljs';
import {createEngine,CodeLedger,ReviewSession,ReviewArchive} from '../src/index.ts';
import {prepareDocumentReview} from '../src/review/document.ts';
import {startReviewServer} from '../src/review/server.ts';
import {reviewColumns} from '../src/review/phone-column.ts';

test('explicit contact range excludes other sheets, mixed cells, formulas, repeated conflicts and modified decisions',async()=>{
  const book=new ExcelJS.Workbook(),s=book.addWorksheet('合成表');
  const n=(i:number)=>String(13900000000+i);
  s.getCell('B1').value='联系方式';
  s.getCell('B2').value=n(1);
  s.getCell('B3').value=n(1);
  s.getCell('B4').value=n(2);
  s.getCell('B5').value='2026年2月1日';
  s.getCell('B6').value='电话'+n(3);
  s.getCell('B7').value={formula:'"'+n(4)+'"',result:n(4)};
  s.getCell('B8').value=n(5);
  s.getCell('B9').value=n(6);
  s.getCell('B10').value=n(7);
  s.getCell('B11').value={text:n(15),hyperlink:'https://example.invalid/'};
  s.getCell('B12').value=n(16);
  s.getCell('B12').note='附加信息';
  const other=book.addWorksheet('另一表');
  other.getCell('B2').value=n(2);
  other.getCell('B3').value=n(9);
  const root=mkdtempSync(join(tmpdir(),'column-review-')),outPath=join(root,'copy.xlsx');
  const inputBytes=Buffer.from(await book.xlsx.writeBuffer());
  const ledger=new CodeLedger('test'),archive=ReviewArchive.loadOrCreate(null,'test');
  const engine=createEngine({mode:'alias',ner:false,ledger});
  try{
    const doc=await prepareDocumentReview(inputBytes,engine,ledger,'xlsx');
    const detection=await doc.detect!((v,o)=>engine.detectText(v,o));
    const uncertain=detection.spans.find(v=>doc.text.slice(v.start,v.end)===n(5))!;
    uncertain.reviewRequired=true;
    const session=new ReviewSession({text:doc.text,detection,mode:'alias',ledger,archive});
    const cols=reviewColumns(doc.text,doc.headings!);
    assert.equal(cols.length,2);
    assert.equal(cols[0]!.last,10);
    assert.equal(reviewColumns(doc.text,[]).length,0);
    const edited=session.spansView().find(v=>v.surface===n(6))!;
    session.annotate(edited.index,'keep');
    const check=session.previewColumn(cols[0]!,2,10,'code');
    assert.deepEqual(check.summary.selected.map(v=>v.row),[2,3,10]);
    assert.deepEqual(check.summary.issues.map(v=>v.row),[4,5,6,7,8,9]);
    assert.equal(check.summary.groups,2);
    assert.equal(session.previewColumn(cols[0]!,2,2,'code').summary.selected.length,0);
    assert.throws(()=>session.previewColumn(cols[0]!,2,11,'code'),/range_invalid/);
    const before=session.archiveRevision();
    const save=archive.save;
    archive.save=()=>{throw Error('archive_unwritable');};
    assert.throws(()=>session.previewColumn(cols[0]!,2,10,'fullMask').commit(),/archive_unwritable/);
    assert.throws(()=>session.confirm(edited.index),/archive_unwritable/);
    assert.throws(()=>session.confirmGroup(n(1),null),/archive_unwritable/);
    archive.save=save;
    assert.equal(session.archiveRevision(),before);
    assert.ok(session.snapshot().spans.every(v=>!v.confirmed));
    assert.equal(session.previewColumn(cols[0]!,2,10,'code').summary.selected.length,3);
    const server=await startReviewServer({inputBytes,renderDocument:doc.render,nonContent:doc.headings,outPath,vaultRoot:root,session,engine});
    try{
      const post=async(body:object,path='decision')=>{
        const r=await fetch(server.url+'/api/'+path,{method:'POST',headers:{'x-lca-review':'1','content-type':'application/json'},body:JSON.stringify(body)});
        return {status:r.status,result:await r.json()};
      };
      const scope={op:'preview_phone_column',sheet:1,column:'B',from:2,to:10,type:'phone',action:'fullMask'};
      const apply={op:'confirm_phone_column',revisionId:session.archiveRevision()};
      assert.equal((await post({...apply,indices:[0,1,2]})).status,422);
      assert.equal((await post({...scope})).status,422);
      for(const changed of [{sheet:3},{column:'C'},{type:'date'},{action:'keep'},{from:0},{to:5000}]){
        assert.equal((await post({...scope,revisionId:session.archiveRevision(),...changed})).status,422);
      }
      const preview=await post({...scope,revisionId:session.archiveRevision()});
      assert.equal(preview.status,200);
      assert.equal(archive.eventsView().filter(e=>e.kind==='confirm').length,0);
      session.confirm(edited.index);
      assert.throws(()=>check.commit(),/revision_stale/);
      assert.equal((await post({...apply,previewId:preview.result.previewId})).status,409);
      const next=await post({...scope,revisionId:session.archiveRevision()});
      assert.equal(next.result.reset,1);
      assert.equal((await post({...apply,previewId:preview.result.previewId,revisionId:session.archiveRevision()})).status,422);
      const approval=await post({...apply,previewId:next.result.previewId,revisionId:session.archiveRevision()});
      assert.equal(approval.status,200);
      assert.equal((await post({...apply,previewId:next.result.previewId,revisionId:session.archiveRevision()})).status,422);
      const confirmed=session.snapshot().spans.filter(v=>v.confirmed);
      assert.equal(confirmed.length,3);
      assert.ok(confirmed.every(v=>v.action==='fullMask'&&v.type==='phone'));
      assert.equal(archive.eventsView().filter(e=>e.kind==='confirm_group'&&e.detail?.scope).length,2);
      assert.equal((await post({},'apply')).status,422);
      assert.equal(existsSync(outPath),false);
      session.undo();
      const restored=session.snapshot().spans;
      assert.ok(restored.every(v=>!v.confirmed));
      assert.ok(confirmed.every(v=>restored[v.index]!.action==='code'));
      assert.equal(restored[edited.index]!.action,'keep');
      session.redo();
      assert.ok(session.snapshot().spans.every(v=>!v.confirmed));
    }finally{server.close();await server.closed;}
  }finally{await engine.dispose();rmSync(root,{recursive:true,force:true});}
});

test('business facts require an explicit column, valid calendar, original keep action and no identity conflict',async()=>{
  const book=new ExcelJS.Workbook(),s=book.addWorksheet('合成清单');
  s.addRow(['说明','签订日期','金额','出生日期','日期']);
  for(let i=2;i<=11;i++)s.addRow(['','2024年2月'+i+'日',i+'00元','1998年5月'+i+'日','2025年3月'+i+'日']);
  s.getCell('B3').value='2024年2月30日';
  s.getCell('C3').value='12,34元';
  s.getCell('A4').value='生 日';
  s.getCell('A5').value='110101199102309999';
  s.getCell('C6').value='13900000103元';
  s.getCell('B6').value='签约2024年2月6日';
  s.getCell('C7').value='7.0000元';
  s.getCell('B7').value=s.getCell('D2').value;
  const ledger=new CodeLedger('facts'),archive=ReviewArchive.loadOrCreate(null,'facts');
  const engine=createEngine({mode:'alias',ner:false,ledger});
  try{
    const input=Buffer.from(await book.xlsx.writeBuffer());
    const doc=await prepareDocumentReview(input,engine,ledger,'xlsx');
    const cols=reviewColumns(doc.text,doc.headings!);
    assert.deepEqual(cols.map(c=>[c.column,c.type]),[['B','date'],['C','money']]);
    const detection=await doc.detect!((v,o)=>engine.detectText(v,o));
    const byValue=(v:string)=>detection.spans.find(s=>doc.text.slice(s.start,s.end)===v)!;
    byValue('800元').reviewRequired=true;
    byValue('2024年2月8日').reviewRequired=true;
    byValue('900元').provenance='checksumCandidate';
    byValue('2024年2月9日').reason='keep_rule_conflict';
    const session=new ReviewSession({text:doc.text,detection,mode:'alias',ledger,archive});
    for(const value of ['1000元','2024年2月10日']){
      session.annotate(session.spansView().find(v=>v.surface===value)!.index,'fullMask');
    }
    for(const c of cols){
      assert.throws(()=>session.previewColumn(c,2,11,'code'),/range_invalid/);
      assert.throws(()=>session.previewColumn(c,2,11,'fullMask'),/range_invalid/);
      const {summary,commit}=session.previewColumn(c,2,11,'keep');
      assert.deepEqual(summary.selected.map(v=>v.row),[2,11]);
      assert.equal(summary.changed,0);
      assert.equal(summary.reset,0);
      assert.equal(summary.issues.length,8);
      commit();
    }
    const confirmed=session.snapshot().spans.filter(v=>v.confirmed);
    assert.equal(confirmed.length,4);
    assert.ok(confirmed.every(v=>v.action==='keep'&&v.surface===v.preview));
    assert.throws(()=>session.assertReviewComplete(),/confirmation_required/);
    session.undo();
    assert.ok(session.snapshot().spans.every(v=>!v.confirmed));
  }finally{await engine.dispose();}
});
