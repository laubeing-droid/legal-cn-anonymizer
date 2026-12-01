import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,cpSync,existsSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {atomicWriteFileSync} from '../dist/storage.js';

const workspace=resolve(import.meta.dirname,'../../../..'),repo=join(workspace,'legal-cn-anonymizer'),mode=process.argv[2]??'start';
if(!['start','fresh','resume'].includes(mode)||mode==='resume'&&!process.argv[3])throw new Error('dsh_signed_probe_usage');
const SOURCE='合成材料：联系邮箱 synthetic.person@example.com，联系电话13812345678；合同金额100.25元，签订日期2024年5月6日。';
const stateFile=mode==='resume'?resolve(process.argv[3]!):join(mkdtempSync(join(workspace,'施工门禁/dsh-signed-host-')),'state.json');
let state:Record<string,any>=mode==='resume'?JSON.parse(readFileSync(stateFile,'utf8')):{root:resolve(stateFile,'..'),phase:'starting',productionQualification:false};
const root=state.root,vault=join(root,'vault'),hostRoot=process.env.LCA_DSH_HOST_ROOT??resolve(workspace,'../juscite工作区/juscite'),hostDist=join(hostRoot,'runtime/dist'),source=join(root,'bundle');
const passed=new Set<string>(),check=(condition:unknown,name:string)=>{assert.ok(condition,name);passed.add(name);};
const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
async function listenerGone(url:string){for(let attempt=0;attempt<100;attempt++){try{await fetch(url,{method:'HEAD',signal:AbortSignal.timeout(200)});}catch(error){if((error as Error&{cause?:{code?:string}}).cause?.code==='ECONNREFUSED')return true;}await new Promise(resolve=>setTimeout(resolve,30));}return false;}
const save=()=>atomicWriteFileSync(stateFile,JSON.stringify(state,null,2));state.pid=process.pid;stateFile&&save();
console.log(JSON.stringify({phase:'initializing_real_host',mode,pid:process.pid,stateFile}));
const load=(path:string)=>import(pathToFileURL(path).href);
const {openStore}=await load(join(hostDist,'store/db.js')),{EventBus}=await load(join(hostDist,'server/events.js')),{ApprovalGate}=await load(join(hostDist,'server/approval-gate.js')),{UserInputGate}=await load(join(hostDist,'server/user-input-gate.js')),{DshPluginHost}=await load(join(hostDist,'host/dsh/host.js'));
const {findJobRecord}=await load(join(repo,'packages/engine/dist/mcp/jobs.js')),{verifyReviewApproval}=await load(join(repo,'packages/engine/dist/review/approval.js'));
if(!existsSync(source))cpSync(join(repo,'dsh-bundle'),source,{recursive:true});
const store=openStore(join(root,'host-data')),bus=new EventBus(store),threadId='thread_dsh_signed',turnId='turn_dsh_signed';
if(!store.getThread(threadId)){store.createThread({id:threadId,title:'Synthetic DSH signed review',status:'idle',mode:'agent'});store.createTurn({id:turnId,thread_id:threadId,status:'running'});}
const host=new DshPluginHost({dataDir:join(root,'host-data'),store,bus,gate:new ApprovalGate(store,bus,{timeoutMs:5000}),userInputGate:new UserInputGate(),approvalPolicy:'auto'});
try{
const mounted=await host.mountPackage(source,{config:{anonymizerRoot:repo,vaultDir:vault,policy:'balanced'}});assert.equal(mounted[0]?.status,'started','actual current host mounts generated bundle');
const tools=host.moduleHost().toolsOf('juscite.bridge.legal-cn-anonymizer'),scrub=tools.find((tool:any)=>tool.name==='pii_scrub_text'),rehydrate=tools.find((tool:any)=>tool.name==='pii_rehydrate_text');assert.ok(scrub&&rehydrate);
let sequence=0;const scope=()=>({threadId,turnId,mode:'agent',callId:`dsh_signed_${++sequence}`});
const signed=()=>{const {record}=findJobRecord(vault,state.jobId),path=join(vault,...record.sanitizedFile.split('/'));assert.ok(existsSync(path),'actual signed publication must exist');const text=readFileSync(path,'utf8'),approval=verifyReviewApproval(vault,SOURCE,text,undefined,record.matterId);assert.equal(approval.body.verification?.status,'pass');assert.equal(typeof approval.body.plan,'string');const plan=JSON.parse(approval.body.plan);assert.equal(plan.ner?.available,true,'actual primary NER is bound into the signed complete plan');return{record,path,text,approval,plan};};
if(mode!=='resume'){
 writeFileSync(join(root,'synthetic-source.txt'),SOURCE);const result=await scrub.run({text:SOURCE},scope());assert.equal(result.status,'review_required');assert.equal(result.deliveryAvailable,false);assert.equal('sanitizedText'in result,false);
 state={...state,phase:'review_required',jobId:result.jobId,reviewUrl:result.reviewUrl,reviewDecisionsPostedByTool:false,requiresInAppBrowser:true};save();
}else{
 check(state.intentionalCrash===true,'prior_real_process_intentionally_killed');
 const original=signed(),mapPath=join(vault,'matters',original.record.matterId,'jobs',`${state.jobId}.map.json`),planPath=join(vault,'matters',original.record.matterId,'jobs',`${state.jobId}.review-plan.json`),approvals=join(vault,'review','approvals');
 check(original.record.state==='reviewing','persisted_signed_job_not_settled_before_process_restart');
 check(!existsSync(mapPath),'no_map_published_before_signed_delivery');
 const receipts=readdirSync(approvals).filter((path:string)=>path.endsWith('.json'));check(receipts.length===1,'one_actual_local_approval_for_this_synthetic_job');const receiptPath=join(approvals,receipts[0]!),receiptBytes=readFileSync(receiptPath),checkpoint=readFileSync(planPath),outputBytes=readFileSync(original.path);
 const {createLocalAnonymizerService}=await load(join(repo,'packages/engine/dist/index.js'));
 const rejectTamper=async(label:string,path:string,changed:Uint8Array,restored:Uint8Array)=>{
  atomicWriteFileSync(path,changed);
  try{let outerRefused=false;try{const value=await scrub.run({jobId:state.jobId},scope());outerRefused=value.status!=='done'&&!('sanitizedText'in value);}catch{outerRefused=true;}check(outerRefused,`${label}_actual_registered_bundle_refused`);
   // Read the actual compiled service's closed cause rather than infer it
   // from the bundle's intentionally generic public error.
   const actual=createLocalAnonymizerService({vaultDir:vault,policy:'balanced'});let code='';try{await actual.scrub({jobId:state.jobId});}catch(error){code=(error as Error).message;}finally{await actual.close();}check(code==='review_recovery_approval_invalid',`${label}_actual_compiled_service_approval_rejection`);check(!existsSync(mapPath),`${label}_no_private_map_created`);
  }finally{atomicWriteFileSync(path,restored);}
 };
 await rejectTamper('output_bytes',original.path,Buffer.concat([outputBytes,Buffer.from('\nTAMPERED')]),outputBytes);
 const alteredPlan=JSON.parse(checkpoint.toString('utf8'));check(alteredPlan.spans.length>0,'actual_full_plan_contains_reviewed_spans');alteredPlan.spans[0].action=alteredPlan.spans[0].action==='keep'?'code':'keep';await rejectTamper('full_plan',planPath,Buffer.from(JSON.stringify(alteredPlan)),checkpoint);
 const alteredReceipt=JSON.parse(receiptBytes.toString('utf8')),signature=Buffer.from(alteredReceipt.signature.signature,'base64');signature[0]^=1;alteredReceipt.signature.signature=signature.toString('base64');await rejectTamper('ed25519_signature',receiptPath,Buffer.from(JSON.stringify(alteredReceipt)),receiptBytes);
 let inputRefused=false;try{verifyReviewApproval(vault,SOURCE+' changed',original.text,undefined,original.record.matterId);}catch{inputRefused=true;}check(inputRefused,'actual_approval_rejects_changed_original_bytes');
 const done=await scrub.run({jobId:state.jobId},scope());check(done.status==='done'&&done.exitCode===0&&typeof done.sanitizedText==='string','actual_registered_host_receives_signed_job_after_restart');
 check(!done.sanitizedText.includes('13812345678')&&!done.sanitizedText.includes('synthetic.person@example.com'),'signed_output_contains_no_synthetic_phone_or_email');check(done.sanitizedText.includes('100.25元')&&done.sanitizedText.includes('2024年5月6日'),'signed_output_preserves_contract_amount_and_event_date');
 check(done.mapHandle===`${state.jobId}.map.json`&&done.reportHandle===`${state.jobId}.report.md`,'closed_map_and_report_handles_match_the_persistent_job');
 check(existsSync(mapPath)&&!existsSync(join(vault,done.mapHandle)),'actual_new_map_exists_only_inside_private_matter_jobs');const mapBytes=readFileSync(mapPath),map=JSON.parse(mapBytes.toString('utf8'));check(map.vaultengine_map_version===1&&Object.keys(map.tokens).length>=2,'actual_private_map_retains_v1_and_both_complete_aliases');
 const recovered=findJobRecord(vault,state.jobId).record;check(recovered.events.some((event:any)=>event.kind==='signed_review_recovered'),'actual_journal_records_signed_review_recovery');check(recovered.state==='delivered'&&recovered.receivedRound===recovered.round,'actual_job_records_single_consumption');
 let duplicateRefused=false;try{const again=await scrub.run({jobId:state.jobId},scope());duplicateRefused=again.status!=='done'&&!('sanitizedText'in again);}catch{duplicateRefused=true;}check(duplicateRefused,'actual_registered_tool_refuses_second_receipt');check(readFileSync(mapPath).equals(mapBytes),'repeat_attempt_does_not_change_private_mapping_bytes');
 const restored=await rehydrate.run({text:done.sanitizedText,mapHandle:done.mapHandle},scope());check(restored.status==='done'&&restored.exitCode===0&&restored.leftoverCount===0,'actual_registered_tool_restores_complete_signed_mapping');check(!('restoredText'in restored)&&!JSON.stringify(restored).includes('13812345678')&&!JSON.stringify(restored).includes('synthetic.person@example.com'),'restoration_original_not_present_in_tool_payload');
 const response=await fetch(restored.restoreUrl);check(response.status===200&&(await response.text())===SOURCE,'actual_token_protected_local_viewer_matches_full_original');check(readFileSync(join(root,'synthetic-source.txt'),'utf8')===SOURCE,'original_synthetic_source_file_unchanged');
 const compatibility={emailLegacy:/EMAIL_\d+/.test(done.sanitizedText),phoneLegacy:/PHONE_\d+/.test(done.sanitizedText)};
 state={...state,phase:'restore_ready',pid:process.pid,recoveredJobId:done.jobId,restoreUrl:restored.restoreUrl,mapHandle:done.mapHandle,reportHandle:done.reportHandle,outputSha256:hash(done.sanitizedText),privateMapSha256:hash(mapBytes),postRestartAssertions:[...passed],compatibility,legacyCompatibility:compatibility.emailLegacy&&compatibility.phoneLegacy?'pass':'partial',reviewDecisionsPostedByTool:false,productionQualification:false};save();
}
let origin='',ending=false;const token=randomBytes(32).toString('hex');
const control=createServer((req,res)=>{void(async()=>{
 const send=(status:number,value:unknown)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
 if(req.headers.host!==origin.slice(7)||req.headers.origin!==undefined&&req.headers.origin!==origin||!req.url?.startsWith(`/${token}/`)){send(403,{error:'probe_origin_rejected'});return;}
 const path=req.url.slice(token.length+2);if(req.method==='GET'&&path==='state'){send(200,state);return;}
 if(req.method!=='POST'||req.headers['x-lca-dsh-probe']!=='1'){send(403,{error:'probe_write_guard'});return;}
 if(mode!=='resume'&&(path==='check'||path==='crash')){const proof=signed();state={...state,phase:mode==='fresh'?'signed_ready':'signed_before_restart',signedPlanBound:true,actualPrimaryNer:true,stateBeforeRestart:proof.record.state,reviewDecisionsPostedByTool:false};save();if(path==='crash'){state.intentionalCrash=true;state.crashedPid=process.pid;save();res.once('finish',()=>process.kill(process.pid,'SIGKILL'));}send(200,{signed:true,jobId:state.jobId,phase:state.phase,intentionalCrash:path==='crash'});return;}
 if(mode==='fresh'&&path==='receive'){signed();const done=await scrub.run({jobId:state.jobId},scope());check(done.status==='done'&&done.exitCode===0,'actual_fresh_signed_delivery');check(/PHONE_\d+/.test(done.sanitizedText)&&/EMAIL_\d+/.test(done.sanitizedText),'new_signed_job_uses_phone_and_email_legacy_tokens');check(!done.sanitizedText.includes('13812345678')&&!done.sanitizedText.includes('synthetic.person@example.com'),'new_signed_job_has_no_original_phone_email');check(done.sanitizedText.includes('100.25元')&&done.sanitizedText.includes('2024年5月6日'),'new_signed_job_preserves_contract_facts');const restored=await rehydrate.run({text:done.sanitizedText,mapHandle:done.mapHandle},scope());check(!('restoredText'in restored)&&!JSON.stringify(restored).includes('13812345678'),'fresh_restore_tool_payload_contains_no_original');check((await(await fetch(restored.restoreUrl)).text())===SOURCE,'fresh_local_view_restores_complete_original');state={...state,phase:'restore_ready',restoreUrl:restored.restoreUrl,compatibility:{emailLegacy:true,phoneLegacy:true},legacyCompatibility:'pass',freshAssertions:[...passed]};save();send(200,{phase:state.phase,restoreUrl:state.restoreUrl,legacyCompatibility:'pass'});return;}
 if((mode==='resume'||mode==='fresh')&&path==='finish'){host.disposeAll();check(await listenerGone(state.restoreUrl),'actual_local_restore_listener_closed_after_host_unmount');check(host.connectionFetchRoutesList().length===0&&host.clientBundles().length===0,'actual_host_unregisters_fetch_and_client_slots');state={...state,phase:'complete',...(mode==='resume'?{postRestartAssertions:[...passed],postRestartAssertionCount:passed.size}:{freshAssertions:[...passed],freshAssertionCount:passed.size}),hostAwaitedAsyncDisposer:false,actualListenerClosed:true,rootBrowserWitnessRecordedSeparately:true,reviewDecisionsPostedByTool:false};save();atomicWriteFileSync(join(root,'evidence.json'),JSON.stringify(state,null,2));console.log(JSON.stringify({phase:'complete',stateFile,checks:passed.size,legacyCompatibility:state.legacyCompatibility,productionQualification:false}));res.once('finish',()=>close());send(200,{complete:true,checks:passed.size,legacyCompatibility:state.legacyCompatibility,productionQualification:false});return;}
 send(404,{error:'probe_not_found'});
 })().catch(error=>{console.error(error);if(!res.headersSent){res.writeHead(409,{'content-type':'application/json'});res.end(JSON.stringify({error:'dsh_signed_probe_step_failed'}));}});});
await new Promise<void>((resolve,reject)=>{control.once('error',reject);control.listen(0,'127.0.0.1',resolve);});const address=control.address();assert.ok(address&&typeof address!=='string');origin=`http://127.0.0.1:${address.port}`;state.controlUrl=`${origin}/${token}/`;save();console.log(JSON.stringify({phase:state.phase,pid:process.pid,stateFile,jobId:state.jobId,reviewUrl:state.reviewUrl,controlUrl:state.controlUrl,requiresInAppBrowser:true,reviewDecisionsPostedByTool:false}));
const close=()=>{if(ending)return;ending=true;host.disposeAll();control.close();control.closeAllConnections();};
process.once('SIGINT',close);process.once('SIGTERM',close);const deadline=setTimeout(()=>{state.phase='deadline_failed';save();process.exitCode=1;close();},900000);
try{await new Promise<void>(resolve=>control.once('close',resolve));}finally{clearTimeout(deadline);host.disposeAll();}
}finally{host.disposeAll();if(state.reviewUrl)await listenerGone(state.reviewUrl);if(state.restoreUrl)await listenerGone(state.restoreUrl);}
