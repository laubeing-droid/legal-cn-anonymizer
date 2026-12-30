import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMcpCore} from '../src/mcp/tools.ts';
import {acquireMatterLock,releaseMatterLock} from '../src/ledger/matterlock.ts';

for(const concurrent of [false,true])test(`same core reopens an unsigned HTTP-cancelled review (concurrent: ${concurrent})`, {timeout:30000}, async()=>{
 const vault=mkdtempSync(join(tmpdir(),'lca-cancel-resume-')),workspace=join(vault,'mcp/workspace');mkdirSync(workspace,{recursive:true});
 const input=Buffer.from('联系电话13812345678，合同金额100元。'),inputPath=join(workspace,'synthetic.txt');writeFileSync(inputPath,input);
 const core=createMcpCore({vaultRoot:vault,ner:false,legacyTokenPolicy:'balanced'}),observed:Record<string,unknown>={synthetic:true,ner:false};
 const call=async(name:string,args:Record<string,unknown>)=>{const result=await core.callTool(name,args);assert.ok(!result.isError,'MCP request must succeed');return JSON.parse(result.content[0]!.text);};
 const getState=async(url:string)=>{const response=await fetch(url+'/api/state',{signal:AbortSignal.timeout(5000)});assert.equal(response.status,200);return response.json();};
 const post=(url:string,route:string,body:unknown)=>fetch(url+route,{method:'POST',headers:{'content-type':'application/json','x-lca-review':'1'},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
 let urls:string[]=[];
 try{
  const started=await call('pii_start_redaction_for_review',{matterId:'synthetic-cancel-resume',mode:'alias'}),jobId=started.jobId;urls.push(started.reviewUrl);
  const recordPath=join(vault,'matters','synthetic-cancel-resume','jobs',jobId+'.json'),outputPath=join(vault,'matters','synthetic-cancel-resume','jobs',jobId+'.sanitized.txt');
  const initial=await getState(started.reviewUrl),span=initial.spans.find((item:any)=>item.status==='active');assert.ok(span,'synthetic rule hit required');
  const code=initial.codeTable[0]?.code;assert.ok(code,'real alias must be allocated');
  const rename=await post(started.reviewUrl,'/api/decision',{op:'rename_code',code,display:'合成别名甲'});await rename.arrayBuffer();assert.equal(rename.status,200);
  const annotation=await post(started.reviewUrl,'/api/decision',{op:'annotate',index:span.index,action:'fullMask'});await annotation.arrayBuffer();assert.equal(annotation.status,200);
  const confirmed=await post(started.reviewUrl,'/api/decision',{op:'confirm',index:span.index});await confirmed.arrayBuffer();assert.equal(confirmed.status,200);
  const active=await call('pii_resume_task',{jobId});assert.equal(active.reviewUrl,started.reviewUrl,'an open review keeps its URL');
  assert.equal((await getState(active.reviewUrl)).spans.find((item:any)=>item.index===span.index).action,'fullMask','live resume retains in-memory edits');
  const shutdown=await post(started.reviewUrl,'/api/shutdown',{});await shutdown.arrayBuffer();assert.equal(shutdown.status,200);
  // Resume immediately, while the shutdown fetch may retain a keep-alive socket.
  const attempts=await Promise.all(Array.from({length:concurrent?2:1},()=>core.callTool('pii_resume_task',{jobId}))),success=attempts.filter(result=>!result.isError),rejected=attempts.filter(result=>result.isError);
  assert.equal(success.length,1,'one cancelled context creates exactly one reopened review');assert.equal(rejected.length,concurrent?1:0);
  for(const result of rejected)assert.equal(JSON.parse(result.content[0]!.text).error.code,'matter_busy');observed.busyRefusals=rejected.length;
  const resumed=JSON.parse(success[0]!.content[0]!.text);urls.push(resumed.reviewUrl);observed.newUrl=resumed.reviewUrl!==started.reviewUrl;observed.resumed=resumed.resumed===true;
  try{await getState(started.reviewUrl);observed.oldListenerClosed=false;}catch(error){assert.equal((error as Error&{cause?:NodeJS.ErrnoException}).cause?.code,'ECONNREFUSED');observed.oldListenerClosed=true;}
  const state=await getState(resumed.reviewUrl),record=JSON.parse(readFileSync(recordPath,'utf8'));
  observed.jobUrlUpdated=record.reviewUrl===resumed.reviewUrl;observed.resumeEvents=record.events.filter((event:any)=>event.kind==='resume_reopened_review').length;
  observed.decisionRetained=state.events.some((event:any)=>event.kind==='confirm');
  observed.aliasRetained=state.codeTable.some((row:any)=>row.code==='合成别名甲');
  const response=await post(resumed.reviewUrl,'/api/decision',{op:'confirm',index:state.spans.find((item:any)=>item.status==='active').index}),body=await response.json();
  observed.confirmStatus=response.status;observed.confirmError=body.error??null;observed.noUnsignedOutput=!existsSync(outputPath);observed.originalUnchanged=readFileSync(inputPath).equals(input);
  for(const item of state.spans.filter((item:any)=>item.status==='active')){const confirmation=await post(resumed.reviewUrl,'/api/decision',{op:'confirm',index:item.index});await confirmation.arrayBuffer();assert.equal(confirmation.status,200);}
  const apply=await post(resumed.reviewUrl,'/api/apply',{}),refusal=await apply.json();observed.applyStatus=apply.status;observed.applyError=refusal.error;
  assert.equal(observed.newUrl,true,'cancelled review must reopen before resume returns');assert.equal(observed.resumed,true);
  assert.equal(observed.resumeEvents,1);assert.equal(observed.jobUrlUpdated,true);assert.equal(observed.decisionRetained,true);assert.equal(response.status,200,'resumed HTTP review accepts confirmations');
  assert.equal(observed.aliasRetained,true,'HTTP alias rename must persist through cancel and reopen');assert.equal(observed.oldListenerClosed,true);
  assert.equal(apply.status,422);assert.equal(refusal.error,'delivery_blocked','NER-disabled diagnostic must remain fail closed');assert.equal(existsSync(outputPath),false);
  assert.equal(observed.noUnsignedOutput,true);assert.equal(observed.originalUnchanged,true);
 }finally{
  await core.close();observed.coreClosed=true;
  for(const url of new Set(urls)){let closed=false;try{await getState(url);}catch(error){assert.equal((error as Error&{cause?:NodeJS.ErrnoException}).cause?.code,'ECONNREFUSED');closed=true;}assert.equal(closed,true,'core close releases every review listener');}
  const lock=acquireMatterLock(vault,'synthetic-cancel-resume');releaseMatterLock(lock);observed.lockReleased=true;
  if(process.env.LCA_CANCEL_RESUME_EVIDENCE)writeFileSync(process.env.LCA_CANCEL_RESUME_EVIDENCE+`.${concurrent?'concurrent':'single'}.json`,JSON.stringify(observed,null,2));
 }
});
