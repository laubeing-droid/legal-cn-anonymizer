import assert from 'node:assert/strict';
import {connect} from 'node:net';
import {mkdtempSync,readFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createEngine} from '../src/engine.ts';
import {CodeLedger} from '../src/ledger/ledger.ts';
import {prepareDocxReview} from '../src/review/document.ts';
import {ReviewSession} from '../src/review/session.ts';
import {ReviewArchive} from '../src/review/archive.ts';
import {startReviewServer} from '../src/review/server.ts';
const evidence=resolve(import.meta.dirname,'../../../../施工门禁');
const original=readFileSync(JSON.parse(readFileSync(join(evidence,'prod-docx-review-ui-session.json'),'utf8')).input);
const root=mkdtempSync(join(evidence,'review-races-')),ledger=new CodeLedger('races'),engine=createEngine({mode:'full',ledger});
try{
 for(const cancellation of [false,true]){
  const document=await prepareDocxReview(original,engine,ledger),detection=await engine.detectText(document.text);assert.equal(detection.ner.available,true);
  const session=new ReviewSession({text:document.text,detection,mode:'full',ledger,archive:ReviewArchive.loadOrCreate(null,'races')});for(const span of session.spansView())session.confirm(span.index);
  const output=join(root,cancellation?'cancelled.docx':'approved.docx');let renderStarted!:()=>void;const began=new Promise<void>(resolve=>renderStarted=resolve);
  const server=await startReviewServer({session,engine,vaultRoot:root,inputBytes:original,outPath:output,renderDocument:async plan=>{renderStarted();return document.render(plan);}});
  try{
   if(cancellation){
    const request=fetch(server.url+'/api/apply',{method:'POST',headers:{'x-lca-review':'1'},body:'{}'}).then(response=>response.status,()=>0);
    await began;server.close();await request;assert.equal(existsSync(output),false,'closing during actual native rendering cannot publish');
   }else{
    const before=JSON.stringify(session.buildPlan());const body=JSON.stringify({op:'annotate',index:0,action:'keep'}),host=new URL(server.url);
    const wire=`POST /api/apply HTTP/1.1\r\nHost: ${host.host}\r\nx-lca-review: 1\r\nContent-Length: 2\r\n\r\n{}POST /api/decision HTTP/1.1\r\nHost: ${host.host}\r\nx-lca-review: 1\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`;
    const response=await new Promise<string>((resolve,reject)=>{let data='';const socket=connect(Number(host.port),host.hostname,()=>socket.write(wire));socket.setTimeout(30000,()=>socket.destroy(Error('http_pipeline_timeout')));socket.on('data',chunk=>data+=chunk);socket.on('end',()=>resolve(data));socket.on('error',reject);});
    const statuses=[...response.matchAll(/HTTP\/1\.1 (\d+)/g)].map(match=>Number(match[1]));assert.deepEqual(statuses,[200,422]);assert.ok(response.includes('review_apply_busy'));assert.equal(JSON.stringify(session.buildPlan()),before);assert.equal(existsSync(output),true);
   }
  }finally{server.close();await server.closed;}
 }
 console.log(JSON.stringify({actualNer:true,actualNativeDocx:true,actualHttpPipelining:true,inFlightDecisionRefused:true,signedPlanUnchanged:true,closeDuringRenderNoPublication:true,productionRelease:false}));
}finally{await engine.dispose();}
