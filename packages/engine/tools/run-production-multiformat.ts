import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {PDFDocument,PDFDict,PDFName,PDFNumber,PDFRawStream,decodePDFRawStream} from '@cantoo/pdf-lib';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {openPdf} from '../src/writeback/pdf-read.ts';
import {inspectPdfHidden} from '../src/writeback/pdf.ts';
import {assertGold,assertForward,assertWorkload,assertPixelOutput,checkTextOutput} from './production-multiformat-checks.ts';
import {verifyPackagedReviewRecovery} from './verify-packaged-review-recovery.ts';
import {verifyPackagedPayloadRefusals} from './verify-packaged-payload-refusals.ts';

// Actual packaged entries and an explicit synthetic operator. Gold corrects
// proposals here; this measures delivery/endurance, NEVER recognition quality.
const portable=resolve(process.argv[2]),corpus=resolve(process.argv[3]),smoke=process.argv.includes('--smoke'),hours=smoke?0:8;
const onlyIdIndex=process.argv.indexOf('--only-id'),onlyId=onlyIdIndex<0?undefined:process.argv[onlyIdIndex+1];assert.ok(onlyIdIndex<0||smoke&&typeof onlyId==='string'&&!onlyId.startsWith('--'),'single_input_diagnostic_requires_smoke_and_id');
const manifestBytes=readFileSync(join(corpus,'manifest.json')),manifest=JSON.parse(manifestBytes.toString('utf8')),freeze=JSON.parse(readFileSync(join(corpus,'freeze.json'),'utf8'));
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
assert.equal(digest(manifestBytes),freeze.manifestSha256,'acceptance_manifest_freeze_mismatch');assertWorkload(manifest,smoke);
const selected=onlyId?manifest.documents.filter((row:any)=>row.id===onlyId):smoke?manifest.documents.filter((row:any,index:number,all:any[])=>all.filter((prior:any,i:number)=>i<=index&&prior.format===row.format).length<=2):manifest.documents;if(onlyId)assert.equal(selected.length,1,'diagnostic_input_id_must_exist_once');
const groups=[...new Set<string>(selected.map((doc:any)=>doc.format))].map(format=>selected.filter((doc:any)=>doc.format===format));
const documents=Array.from({length:Math.max(...groups.map(group=>group.length))},(_,index)=>groups.map(group=>group[index]).filter(Boolean)).flat();
assert.equal(manifest.schema,'production-multiformat-corpus-v1');if(!smoke)assert.equal(documents.length,1000);
const root=mkdtempSync(resolve('施工门禁/production-multiformat-run-')),vault=join(root,'vault'),workspace=join(vault,'mcp','workspace');mkdirSync(workspace,{recursive:true});
const node=join(portable,'node.exe'),app=join(portable,'app'),env={...process.env,PATH:join(process.env.SystemRoot!,'System32'),NODE_PATH:'',NODE_OPTIONS:'',LCA_VAULT_ROOT:vault,LCA_RELEASE_CHANNEL:join(portable,'models')};
const api=await import(pathToFileURL(join(app,'dist/review/approval.js')).href);
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex'),pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const transport=new StdioClientTransport({command:node,args:[join(app,'dist/mcp/stdio.js')],env,stderr:'pipe'}),client=new Client({name:'synthetic-multiformat-endurance',version:'1'});
transport.stderr?.on('data',()=>{});
const started=Date.now(),rows:any[]=[],unique=new Set<string>();let attempt=0,activeChild:ReturnType<typeof spawn>|undefined,loadStarted=0,completedResult:any,inPositiveAttempt=false,negativePhase:'cancellationRecovery'|'payloadRefusals'|undefined;
let mcpChild:ReturnType<typeof spawn>|undefined,mcpClosed:Promise<void>|undefined;
const mcpExit:any={exitObserved:false,closeObserved:false,cleanupKilled:false};
const negativeControls={positiveDenominator:false,cancellationRecovery:{status:smoke?'NOT_RUN':'PENDING',afterSuccessfulAttempts:18,checks:0,evidence:join(root,'review-recovery')},payloadRefusals:{status:smoke?'NOT_RUN':'PENDING',afterSuccessfulAttempts:500,cases:0,evidence:join(root,'payload-refusals')}};
const negativePath=join(root,'negative-controls.json');writeFileSync(negativePath,JSON.stringify(negativeControls,null,2));
async function stopOwned(child:ReturnType<typeof spawn>){
 if(child.exitCode!==null||child.signalCode!==null)return;
 let timer:ReturnType<typeof setTimeout>|undefined;const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill();
 try{await Promise.race([exited,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('owned_child_exit_timeout')),10000);})]);}finally{if(timer)clearTimeout(timer);}
}
const livePath=join(root,'live-processes.json'),stopPath=join(root,'monitor-stop.flag');writeFileSync(livePath,'[]');
const quote=(text:string)=>"'"+text.replaceAll("'","''")+"'";
const monitorScript=`$ErrorActionPreference='Stop';while(-not(Test-Path -LiteralPath ${quote(stopPath)})){$ids=Get-Content -Raw -LiteralPath ${quote(livePath)}|ConvertFrom-Json;$samples=@();foreach($processId in $ids){$p=Get-Process -Id $processId -ErrorAction SilentlyContinue;if($p){$samples+=@{pid=$p.Id;cpuSeconds=$p.CPU;rssBytes=$p.WorkingSet64;privateBytes=$p.PrivateMemorySize64;handles=$p.HandleCount;threads=$p.Threads.Count}}};@{at=[DateTime]::UtcNow.ToString('o');processes=$samples}|ConvertTo-Json -Depth 4 -Compress;Start-Sleep -Seconds 5}`;
const monitor=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',monitorScript],{stdio:['ignore','pipe','pipe'],windowsHide:true}),monitorExited=new Promise<number|null>(resolve=>monitor.once('exit',resolve));monitor.stdout!.on('data',chunk=>appendFileSync(join(root,'process-telemetry.jsonl'),chunk));monitor.stderr!.on('data',chunk=>appendFileSync(join(root,'monitor-errors.log'),chunk));
const call=async(name:string,args:Record<string,unknown>)=>{const result=await client.callTool({name,arguments:args},undefined,{timeout:180000});const payload=JSON.parse((result.content as any[])[0].text);assert.notEqual(result.isError,true,`mcp_${payload.error?.code??'failure'}`);return payload;};
const json=async(url:string,route:string,body?:unknown)=>{const response=await fetch(url.replace(/\/$/,'')+'/api/'+route,{...(body===undefined?{}:{method:'POST',headers:{origin:new URL(url).origin,'x-lca-review':'1','content-type':'application/json'},body:JSON.stringify(body)}),signal:AbortSignal.timeout(180000)}),value:any=await response.json();if(response.status!==200)writeFileSync(join(root,'last-http-error.json'),JSON.stringify({attempt,route,operation:(body as any)?.op,status:response.status,code:/^[a-z_]+$/.test(value.error)?value.error:'http_request_failed'}));assert.equal(response.status,200,`http_${value.error??response.status}`);return value;};
function intervals(text:string,surfaces:any[]){const types:Record<string,string>={person:'name',organization:'org_suffix',address:'address_label'};return surfaces.flatMap(item=>{const out=[];let at=0;while((at=text.indexOf(item.surface,at))>=0){out.push({start:at,end:at+item.surface.length,type:types[item.category]??item.category});at+=item.surface.length;}return out;}).filter((value:any,index:number,all:any[])=>all.findIndex(other=>other.start===value.start&&other.end===value.end)===index);}
async function reviewText(url:string,gold:any){
 assertGold(gold);
 let state=await json(url,'state'),targets=intervals(state.text,gold.protectedSurfaces),accepted=0,dropped=0,patched=0;
 assert.ok(targets.length,'acceptance_review_targets_empty');for(const target of gold.protectedSurfaces.filter((item:any)=>item.location.surface==='body'))assert.ok(state.text.includes(target.surface),'acceptance_body_gold_missing_from_review');
 const covered=new Set<string>();
 for(const span of state.spans.filter((s:any)=>s.status==='active')){const match=targets.find((target:any)=>target.start===span.start&&target.end===span.end);if(match){await json(url,'decision',{op:'annotate',index:span.index,action:'fullMask'});covered.add(`${span.start}:${span.end}`);accepted++;}else{await json(url,'decision',{op:'drop',index:span.index});dropped++;}}
 for(const target of targets)if(!covered.has(`${target.start}:${target.end}`)){await json(url,'decision',{op:'patch_add',...target,action:'fullMask'});patched++;}
 state=await json(url,'state');for(const span of state.spans.filter((s:any)=>s.status==='active'))await json(url,'decision',{op:'confirm',index:span.index});
 const result=await json(url,'apply',{});assert.equal(result.ner.available,true);assert.equal(result.verify.status,'pass');return{accepted,dropped,patched,result};
}
async function reviewVisual(url:string,gold:any){
 assertGold(gold);
 let state=await json(url,'state'),added=0,kept=0;
 assert.equal(state.pages.length,gold.pageSizesPixels.length,'acceptance_visual_page_count_changed');
 for(let page=0;page<state.pages.length;page++){
  assert.equal(state.pages[page].width,gold.pageSizesPixels[page].width,'acceptance_visual_width_changed');assert.equal(state.pages[page].height,gold.pageSizesPixels[page].height,'acceptance_visual_height_changed');
  const protect=gold.visualRegions.filter((r:any)=>r.pageIndex===page&&r.role==='protect');assert.ok(protect.length,'acceptance_visual_page_targets_missing');
  // Explicitly keep proposals, then place the exact gold masks. A merely
  // intersecting model box may otherwise erase ordinary unmarked text.
  for(const box of state.pages[page].boxes){await json(url,'decision',{op:'remove',page,revision:state.pages[page].revision,id:box.id});state=await json(url,'state');kept++;}
  for(const region of protect){await json(url,'decision',{op:'add',page,revision:state.pages[page].revision,box:{...region.rect,shape:'rect'}});state=await json(url,'state');added++;}
  for(const view of ['original','candidate']){const response=await fetch(url.replace(/\/$/,'')+`/api/page?page=${page}&view=${view}&revision=${state.pages[page].revision}`,{signal:AbortSignal.timeout(180000)});assert.equal(response.status,200);await response.arrayBuffer();}
  await json(url,'decision',{op:'confirm',page,revision:state.pages[page].revision});
 }
 const result=await json(url,'apply',{});return{added,kept,result};
}
async function finalCheck(input:Buffer,output:Buffer,format:string,gold:any,matter:string){
 assertGold(gold);
 const approval=api.verifyReviewApproval(vault,input,output,undefined,matter),plan=JSON.parse(approval.body.plan);assert.equal(hash(output),approval.body.outputSha256);
 if(['png','jpeg','jpg','pdf'].includes(format)){
  assert.equal(plan.pages.length,gold.pageSizesPixels.length,'acceptance_final_page_count_changed');
  const images:Buffer[]=[];if(format==='pdf'){const pdf=await PDFDocument.load(output,{updateMetadata:false});assert.equal(pdf.getPageCount(),gold.pageSizesPixels.length);for(const [index,page]of pdf.getPages().entries()){assert.equal(page.node.has(PDFName.of('Annots')),false);const objects=page.node.Resources()!.lookup(PDFName.of('XObject'),PDFDict).entries();assert.equal(objects.length,1);const stream=pdf.context.lookup(objects[0][1]);assert.ok(stream instanceof PDFRawStream);assert.equal(stream.dict.lookup(PDFName.of('Width'),PDFNumber).asNumber(),plan.pages[index].width);assert.equal(stream.dict.lookup(PDFName.of('Height'),PDFNumber).asNumber(),plan.pages[index].height);assert.equal(stream.dict.lookup(PDFName.of('BitsPerComponent'),PDFNumber).asNumber(),8);assert.equal(String(stream.dict.lookup(PDFName.of('ColorSpace'))),'/DeviceRGB');assert.equal(stream.dict.has(PDFName.of('SMask')),false);images.push(Buffer.from(decodePDFRawStream(stream).decode()));}const delivered=await openPdf(output);try{assert.equal(delivered.pageCount,gold.pageSizesPixels.length);assert.equal(delivered.joinedText.trim(),'','acceptance_pdf_hidden_text_remaining');}finally{await delivered.destroy();}const hidden=await inspectPdfHidden(output);assert.ok(!Object.values(hidden).some(value=>Array.isArray(value)?value.length>0:typeof value==='number'?value>0:value===true),'acceptance_pdf_hidden_payload_remaining');}else{const decoded=await sharp(output).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});assert.equal(decoded.info.channels,3);assert.equal(decoded.info.width,plan.pages[0].width);assert.equal(decoded.info.height,plan.pages[0].height);images.push(decoded.data);}
  const originalImages:Buffer[]=[];
  if(format==='pdf'){const source=await openPdf(input);try{for(let page=0;page<source.pageCount;page++)originalImages.push(await sharp(await source.rasterizePage(page,[],{scale:2,jpegQuality:100})).rotate().flatten({background:'#fff'}).removeAlpha().toColourspace('srgb').raw().toBuffer());}finally{await source.destroy();}}
  else originalImages.push(await sharp(input).rotate().flatten({background:'#fff'}).removeAlpha().toColourspace('srgb').raw().toBuffer());
  assert.equal(originalImages.length,gold.pageSizesPixels.length);assert.equal(images.length,gold.pageSizesPixels.length);
  for(const [page,size]of gold.pageSizesPixels.entries()){assert.equal(plan.pages[page].width,size.width);assert.equal(plan.pages[page].height,size.height);assertPixelOutput(originalImages[page],images[page],size.width,size.height,gold.visualRegions.filter((region:any)=>region.pageIndex===page));}
  for(const report of plan.verification.reports){assert.equal(report.pixels.outsideChanged,0);assert.equal(report.rescan.residuals,0);if(format==='pdf')assert.equal(report.finalBinaryPageRescan.residuals,0);}
  return{approval:true,manualGoldRegionPixelsChecked:true,inference:plan.verification.reports.map((r:any)=>r.initial.primaryNerInference??null)};
 }
 const checked=await checkTextOutput(input,output,format,gold);
 return{approval:true,...checked,inference:plan.nerMeta??null};
}
try{
 const connecting=client.connect(transport);mcpChild=(transport as unknown as{_process?:ReturnType<typeof spawn>})._process;
 assert.ok(mcpChild?.pid&&mcpChild.stdin,'actual_sdk_owned_process_missing');mcpExit.pid=mcpChild.pid;
 mcpChild.once('exit',(code,signal)=>Object.assign(mcpExit,{exitObserved:true,exitCode:code,exitSignal:signal}));
 mcpClosed=new Promise<void>(resolve=>mcpChild!.once('close',(code,signal)=>{Object.assign(mcpExit,{closeObserved:true,closeCode:code,closeSignal:signal});resolve();}));
 await connecting;const initialMcpPid=transport.pid;assert.ok(initialMcpPid);writeFileSync(livePath,JSON.stringify([initialMcpPid]));assert.equal((await client.listTools()).tools.length,13);
 loadStarted=Date.now();
 writeFileSync(join(root,'session.json'),JSON.stringify({root,corpus,portable,startedAt:new Date(started).toISOString(),hours,smoke,singleInputDiagnostic:onlyId??false,persistentMcpPid:initialMcpPid,syntheticHttpOperator:true,naturalPersonReview:false,recognitionQualification:false},null,2));console.log(JSON.stringify({phase:'running',root,hours,documents:documents.length,singleInputDiagnostic:onlyId??false,persistentMcpPid:initialMcpPid}));
 do{
  inPositiveAttempt=true;
  const doc=documents[attempt%documents.length],goldBytes=readFileSync(join(corpus,doc.goldPath)),gold=JSON.parse(goldBytes.toString('utf8')),input=readFileSync(join(corpus,doc.path));assert.equal(hash(goldBytes),freeze.goldSha256[doc.goldPath],'acceptance_gold_freeze_mismatch');assert.equal(gold.id,doc.id);assert.equal(gold.format,doc.format);assertGold(gold);assert.equal(input.length,doc.byteLength);assert.equal(hash(input),doc.sha256);
  const matter=`endurance-${attempt}`,dir=join(root,`attempt-${attempt}`);mkdirSync(dir);const begin=Date.now();let output:Buffer,operator:any;
  if(doc.format==='txt'){
   writeFileSync(join(workspace,`synthetic-${attempt}.${doc.format}`),input);const documentRef='doc_'+hash(input).slice(0,16),job=await call('pii_start_redaction_for_review',{matterId:matter,mode:'full',documentRef});
   operator=await reviewText(job.reviewUrl,gold);assert.equal((await call('pii_continue_review',{jobId:job.jobId})).state,'sanitized');await call('pii_check_delivery',{jobId:job.jobId});const delivered=await call('pii_receive_sanitized_document',{jobId:job.jobId});output=Buffer.from(delivered.document.text);writeFileSync(join(dir,'sanitized.txt'),output);assert.equal(transport.pid,initialMcpPid);
  }else{
   const out=join(dir,`sanitized.${['jpg','jpeg'].includes(doc.format)?'png':doc.format}`),log=join(dir,'cli.log');let stdout='';
   activeChild=spawn(node,[join(app,'dist/cli/lca.js'),'review','--matter',matter,'--in',join(corpus,doc.path),'--out',out,'--mode','full'],{env,stdio:['ignore','pipe','pipe'],windowsHide:true});const child=activeChild,exited=new Promise<number|null>(resolve=>child.once('exit',resolve));writeFileSync(livePath,JSON.stringify([initialMcpPid,child.pid]));
   child.stdout!.on('data',chunk=>{stdout+=String(chunk);appendFileSync(log,chunk)});child.stderr!.on('data',chunk=>appendFileSync(log,chunk));const deadline=Date.now()+180000;let url='';
   try{while(!url){const match=/review panel: (http:\/\/127\.0\.0\.1:\d+(?:\/[a-f0-9]+\/)?)/.exec(stdout);if(match)url=match[1];else{assert.equal(child.exitCode,null,'cli_exited_before_review');assert.ok(Date.now()<deadline,'cli_panel_timeout');await pause(100);}}
    assert.equal(existsSync(out),false);operator=['pdf','png','jpeg','jpg'].includes(doc.format)?await reviewVisual(url,gold):await reviewText(url,gold);output=readFileSync(out);await json(url,'shutdown',{});
    while(child.exitCode===null){assert.ok(Date.now()<deadline+180000,'cli_close_timeout');await pause(100);}assert.equal(await exited,0);writeFileSync(join(dir,'process-exit.json'),JSON.stringify({pid:child.pid,code:child.exitCode}));
   }finally{await stopOwned(child);activeChild=undefined;writeFileSync(livePath,JSON.stringify([initialMcpPid]));}
  }
  assert.equal(readFileSync(join(corpus,doc.path)).equals(input),true);const checked=await finalCheck(input,output!,doc.format,gold,matter);assertForward(checked.inference,['pdf','png','jpeg','jpg'].includes(doc.format)?gold.pageSizesPixels.length:1);unique.add(doc.id);
  const row={attempt,id:doc.id,format:doc.format,family:doc.family,sizeClass:doc.sizeClass,inputBytes:input.length,outputBytes:output!.length,elapsedMs:Date.now()-begin,operator:{accepted:operator.accepted,dropped:operator.dropped,patched:operator.patched,added:operator.added,kept:operator.kept},...checked};appendFileSync(join(root,'attempts.jsonl'),JSON.stringify(row)+'\n');rows.push(row);attempt++;inPositiveAttempt=false;
  if(!smoke&&attempt===18){
   negativePhase='cancellationRecovery';negativeControls.cancellationRecovery.status='RUNNING';writeFileSync(negativePath,JSON.stringify(negativeControls,null,2));
   const recovery=await verifyPackagedReviewRecovery(portable,negativeControls.cancellationRecovery.evidence);
   assert.equal(recovery.status,'pass');assert.equal(recovery.allOwnedProcessesExited,true);assert.equal(recovery.allNormalProcessesExitZero,true);
   Object.assign(negativeControls.cancellationRecovery,{status:'pass',checks:recovery.checks});writeFileSync(negativePath,JSON.stringify(negativeControls,null,2));negativePhase=undefined;
   console.log(JSON.stringify({phase:'negative_completed',kind:'cancellationRecovery',afterSuccessfulAttempts:attempt,checks:recovery.checks,positiveDenominator:false}));
  }
  if(!smoke&&attempt===500){
   negativePhase='payloadRefusals';negativeControls.payloadRefusals.status='RUNNING';writeFileSync(negativePath,JSON.stringify(negativeControls,null,2));
   const attacks=verifyPackagedPayloadRefusals(portable,corpus,negativeControls.payloadRefusals.evidence);
   assert.equal(attacks.status,'pass');assert.equal(attacks.cases,4);
   Object.assign(negativeControls.payloadRefusals,{status:'pass',cases:attacks.cases});writeFileSync(negativePath,JSON.stringify(negativeControls,null,2));negativePhase=undefined;
   console.log(JSON.stringify({phase:'negative_completed',kind:'payloadRefusals',afterSuccessfulAttempts:attempt,cases:attacks.cases,positiveDenominator:false}));
  }
  writeFileSync(join(root,'progress.json'),JSON.stringify({attempts:attempt,successfulAttempts:attempt,unique:unique.size,elapsedMs:Date.now()-loadStarted,persistentMcpPid:initialMcpPid,negativeControls,byFormat:Object.fromEntries([...new Set(rows.map(r=>r.format))].map(format=>[format,rows.filter(r=>r.format===format).length]))},null,2));
 }while(attempt<documents.length||Date.now()-loadStarted<hours*3600000);
 assert.equal(unique.size,documents.length,'acceptance_unique_input_quota_missing');assert.ok(Date.now()-loadStarted>=hours*3600000,'acceptance_endurance_duration_missing');assert.equal((await client.listTools()).tools.length,13,'acceptance_persistent_mcp_unavailable');assert.equal(transport.pid,initialMcpPid);
 const uniqueByFormat=Object.fromEntries([...new Set<string>(documents.map((doc:any)=>doc.format))].map(format=>[format,new Set(rows.filter(row=>row.format===format).map(row=>row.id)).size]));for(const format of Object.keys(uniqueByFormat))assert.equal(uniqueByFormat[format],documents.filter((doc:any)=>doc.format===format).length,'acceptance_unique_format_quota_missing');
 if(!smoke){assert.equal(negativeControls.cancellationRecovery.status,'pass','acceptance_recovery_checkpoint_missing');assert.equal(negativeControls.payloadRefusals.status,'pass','acceptance_payload_checkpoint_missing');assert.equal(negativeControls.payloadRefusals.cases,4);}
 completedResult={status:'pass',scope:'delivery_endurance_workload_only',p8Acceptance:'PARTIAL',cancellationRecovery:negativeControls.cancellationRecovery.status,attackCases:negativeControls.payloadRefusals.status,negativeControls,uniqueInputs:unique.size,uniqueByFormat,attempts:attempt,successfulAttempts:attempt,failedAttempts:0,elapsedMs:Date.now()-loadStarted,startupMs:loadStarted-started,requiredHours:hours,smoke,singleInputDiagnostic:onlyId??false,actualPackagedEntries:true,persistentMcp:true,syntheticOperatorCorrectsModelProposals:true,naturalPersonReview:false,recognitionQualification:false,productionRelease:false};
}catch(error){if(negativePhase){negativeControls[negativePhase].status='fail';writeFileSync(negativePath,JSON.stringify(negativeControls,null,2));}writeFileSync(join(root,'failure.json'),JSON.stringify({attempt,attempted:attempt+(inPositiveAttempt?1:0),successfulAttempts:attempt,failedAttempts:inPositiveAttempt?1:0,failedNegativeRuns:negativePhase?1:0,failureStage:negativePhase??(inPositiveAttempt?'positive':'startup_or_final'),negativeControls,unique:unique.size,elapsedMs:Date.now()-(loadStarted||started),code:error instanceof Error?error.message.split(':',1)[0]:'runner_failed'},null,2));throw error;}
finally{
 let mcpCleanupFailure:unknown;
 try{
  if(mcpChild&&mcpClosed){
   mcpChild.stdin!.end();let deadline:ReturnType<typeof setTimeout>|undefined;
   try{await Promise.race([mcpClosed,new Promise<never>((_,reject)=>{deadline=setTimeout(()=>reject(Error('persistent_mcp_eof_timeout')),30000);})]);}
   finally{if(deadline)clearTimeout(deadline);}
   assert.ok(mcpExit.exitObserved&&mcpExit.closeObserved&&mcpExit.exitCode===0&&mcpExit.closeCode===0&&mcpExit.exitSignal===null&&mcpExit.closeSignal===null&&!mcpChild.killed,'persistent_mcp_normal_exit_required');
  }
 }catch(error){mcpCleanupFailure=error;if(mcpChild&&!mcpExit.closeObserved){mcpExit.cleanupKilled=true;try{await stopOwned(mcpChild);}catch(cleanupError){mcpCleanupFailure=cleanupError;}}}
 const cleanup=await Promise.allSettled([activeChild?stopOwned(activeChild):Promise.resolve(),client.close(),transport.close()]);
 writeFileSync(join(root,'mcp-process-exit.json'),JSON.stringify({...mcpExit,killed:mcpChild?.killed},null,2));
 writeFileSync(stopPath,'stop');let timer:ReturnType<typeof setTimeout>|undefined;
 try{assert.equal(await Promise.race([monitorExited,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('process_monitor_exit_timeout')),10000);})]),0,'actual_process_monitor_exit');}
 catch{writeFileSync(join(root,'cleanup-failure.json'),JSON.stringify({code:'process_monitor_cleanup_failed'}));throw Error('process_monitor_cleanup_failed');}
 finally{if(timer)clearTimeout(timer);await stopOwned(monitor);}
 if(cleanup.some(result=>result.status==='rejected')){writeFileSync(join(root,'cleanup-failure.json'),JSON.stringify({rejected:cleanup.filter(result=>result.status==='rejected').length}));throw Error('owned_process_cleanup_failed');}
 if(mcpCleanupFailure){writeFileSync(join(root,'cleanup-failure.json'),JSON.stringify({code:'persistent_mcp_normal_exit_failed'}));throw mcpCleanupFailure;}
}
if(completedResult){writeFileSync(join(root,'result.json'),JSON.stringify(completedResult,null,2));console.log(JSON.stringify({phase:'completed',root,unique:unique.size,attempts:attempt,p8Acceptance:'PARTIAL'}));}
