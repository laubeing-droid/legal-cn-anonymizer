import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createEngine } from '../src/engine.ts';
import { CodeLedger } from '../src/ledger/ledger.ts';
import { ReviewSession } from '../src/review/session.ts';
import { ReviewArchive,reviewEventsPath } from '../src/review/archive.ts';
import { startReviewServer } from '../src/review/server.ts';
import { verifyReviewApproval } from '../src/review/approval.ts';
import { scanSurfaceResiduals, verifyDelivery } from '../src/verify/verify.ts';

test('review exemption applies only to the approved occurrence, including preallocated ledger codes',()=>{
 const ledger=new CodeLedger('position-review');const phone='13812345678';ledger.allocateFor({surface:phone,splitTag:null},'手机号');
 const text=`电话${phone}，备用电话${phone}`;const start=text.indexOf(phone);
 const firstOnly=scanSurfaceResiduals(text,ledger,[],new Set(),[{start,end:start+phone.length}]);
 assert.equal(firstOnly.ruleResidual,1);assert.equal(firstOnly.ledgerSurfaceResidual,1);assert.equal(firstOnly.whitelistResidual,1);
 const second=text.lastIndexOf(phone);const both=scanSurfaceResiduals(text,ledger,[],new Set(),[{start,end:start+phone.length},{start:second,end:second+phone.length}]);
 assert.equal(both.ruleResidual,0);assert.equal(both.ledgerSurfaceResidual,0);assert.equal(both.whitelistResidual,2);
});

test('utility independently distinguishes explicit birthdays from unchanged legal-event dates',async()=>{
 const engine=createEngine({mode:'full',ner:false});
 try {
  const input='出生日期1991年4月23日。合同签订日期2025年8月19日。价款100元。';
  const result=await engine.scrubText(input);assert.ok(!result.text.includes('1991'));assert.ok(result.text.includes('2025年8月19日'));assert.ok(result.text.includes('100元'));assert.equal(result.receipt.verify.gates.utility,'pass');
  const changed=verifyDelivery({inputText:input,outputText:result.text.replace('2025年8月19日','2025年8月20日'),spans:result.receipt.spans,ledger:result.ledger});
  assert.equal(changed.gates.utility,'fail');assert.equal(changed.residuals.legalDateInvariantFailures,1);
 } finally {await engine.dispose();}
});

test('actual NER + HTTP review: required decisions, signed final file, origin and tamper rejection',async()=>{
 const root=mkdtempSync(join(tmpdir(),'lca-prod-review-'));const ledger=new CodeLedger('review-prod');
 const engine=createEngine({mode:'full',ledger});let server:Awaited<ReturnType<typeof startReviewServer>>|undefined;
 try{
  const input='申请人陈嘉言，联系电话13812345678。';const detection=await engine.detectText(input);assert.equal(detection.ner.available,true);
  const session=new ReviewSession({text:input,detection,mode:'full',ledger,archive:ReviewArchive.loadOrCreate(reviewEventsPath(root,'review-prod'),'review-prod')});
  const out=join(root,'output.txt');server=await startReviewServer({session,engine,outPath:out,vaultRoot:root});
  const post=(route:string,body:unknown,origin?:string)=>fetch(server!.url+route,{method:'POST',headers:{'content-type':'application/json','x-lca-review':'1',...(origin?{origin}:{})},body:JSON.stringify(body)});
  assert.equal((await post('/api/apply',{})).status,422);assert.equal(existsSync(out),false);
  assert.equal((await post('/api/decision',{op:'confirm',index:0},'https://external.invalid')).status,403);
  const malformed=await fetch(server.url+'/api/decision',{method:'POST',headers:{'x-lca-review':'1'},body:'{'});assert.equal(malformed.status,422);
  for(const span of session.spansView())assert.equal((await post('/api/decision',{op:'confirm',index:span.index})).status,200);
  const applied=await Promise.all([post('/api/apply',{}),post('/api/apply',{})]);assert.deepEqual(applied.map(r=>r.status).sort(),[200,422]);
  const output=readFileSync(out,'utf8');assert.ok(!output.includes('陈嘉言'));assert.ok(!output.includes('13812345678'));
  verifyReviewApproval(root,input,output,session.buildPlan(),'review-prod');
  assert.throws(()=>verifyReviewApproval(root,input,output,session.buildPlan(),'different-matter'));
  assert.throws(()=>verifyReviewApproval(root,input,output,{spans:[]},'review-prod'));
  const approvals=join(root,'review','approvals');const file=join(approvals,readdirSync(approvals)[0]);const original=readFileSync(file,'utf8');const modified=JSON.parse(original);modified.body.reviewer='altered';writeFileSync(file,JSON.stringify(modified));
  assert.throws(()=>verifyReviewApproval(root,input,output,session.buildPlan(),'review-prod'),/signature_invalid/);writeFileSync(file,original);
  const trust=join(root,'review','signing','receipt-signing-private.pem');const key=readFileSync(trust);rmSync(trust);
  verifyReviewApproval(root,input,output,session.buildPlan(),'review-prod');assert.equal(existsSync(trust),false);writeFileSync(trust,key);
  assert.equal(session.applied,true);
 } finally{server?.close();await engine.dispose();rmSync(root,{recursive:true,force:true});}
});
