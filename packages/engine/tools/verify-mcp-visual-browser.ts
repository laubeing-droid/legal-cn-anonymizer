import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,existsSync,readdirSync,cpSync,mkdirSync,symlinkSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {createCanvas,GlobalFonts} from '@napi-rs/canvas';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {findJobRecord} from '../dist/mcp/jobs.js';
import {verifyReviewApproval} from '../dist/review/approval.js';
import {atomicWriteFileSync} from '../dist/storage.js';
import {installOfflineBundle} from '../dist/dist/offline.js';
import {commitStagedRelease,writeInstallRecord} from '../dist/dist/vault.js';
import {sha256File} from '../dist/dist/release.js';
import {findMasterOcrDir} from '../dist/ocr/models.js';
import {findMasterModelDir} from '../dist/ner/model-source.js';
import type {ChildProcess} from 'node:child_process';

const root=mkdtempSync(resolve('施工门禁/mcp-visual-browser-')),vault=join(root,'vault'),statePath=join(root,'state.json'),sourcePath=join(root,'synthetic.png');
const hash=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex');
GlobalFonts.registerFromPath(resolve(import.meta.dirname,'../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf'),'VisualSynthetic');
const canvas=createCanvas(1100,600),ctx=canvas.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,1100,600);ctx.fillStyle='#000000';ctx.font='48px VisualSynthetic';
for(const [i,text]of ['联系电话：13812345678','出生日期：1990年3月7日','签订日期：2024年5月6日','合同金额：100.25元','合成普通材料'].entries())ctx.fillText(text,70,110+i*100);
const original=await canvas.encode('png');writeFileSync(sourcePath,original);
let client:Client,transport:StdioClientTransport,phase='starting',jobId='',reviewUrl='',intentionalKills=0;
const passed=new Set<string>(),check=(value:unknown,name:string)=>{assert.ok(value,name);passed.add(name);};
const state:Record<string,any>={root,vault,sourcePath,actualCompiledMcp:true,actualOfficialSdk:true,reviewDecisionsPostedByTool:false,requiresInAppBrowser:true,productionQualification:false};
let entry=resolve(import.meta.dirname,'../dist/mcp/stdio.js');
const isolatedBundle=process.argv[2];
if(isolatedBundle){
 const runtime=join(root,'isolated-runtime');mkdirSync(runtime);cpSync(resolve(import.meta.dirname,'../dist'),join(runtime,'dist'),{recursive:true});cpSync(resolve(import.meta.dirname,'../package.json'),join(runtime,'package.json'));cpSync(resolve(import.meta.dirname,'../rules'),join(runtime,'rules'),{recursive:true});symlinkSync(resolve(import.meta.dirname,'../node_modules'),join(runtime,'node_modules'),'junction');entry=join(runtime,'dist/mcp/stdio.js');
 assert.equal(findMasterOcrDir(join(runtime,'dist/ocr')),null);assert.equal(findMasterModelDir(join(runtime,'dist/ner')),null);
 const missing=await connection();try{const result=await missing.sdk.callTool({name:'pii_scrub_image',arguments:{matterId:'synthetic-missing-models',imageBase64:original.toString('base64')}}),value=JSON.parse((result.content as any[])[0].text);check(result.isError===true&&value.error.code==='model_unavailable','actual_isolated_runtime_missing_models_closed');}finally{await missing.sdk.close();await missing.wire.close();}
 await installOfflineBundle(resolve(isolatedBundle),vault);
 const master=resolve(import.meta.dirname,'../../../models/ner-cn-v3'),stage=join(root,'ner-stage');cpSync(master,stage,{recursive:true});const manifest=JSON.parse(readFileSync(join(stage,'manifest.json'),'utf8'));
 writeInstallRecord(stage,{assetId:'ner-cn-v3',modelReleaseTag:manifest.modelReleaseTag,files:{...manifest.files,'manifest.json':await sha256File(join(stage,'manifest.json'))},installedAt:new Date().toISOString()});await commitStagedRelease(stage,vault,'ner-cn-v3',manifest.modelReleaseTag);
 state.isolatedCompiledRuntimeWithoutMaster=true;state.actualInstalledPerception=true;state.actualInstalledPrimaryNer=true;
}
state.runtimeSha256=Object.fromEntries(['mcp/tools.js','mcp/visual.js','mcp/jobs.js','review/visual.js','verify/verify.js','seal/models.js','signature/models.js'].map(path=>[path,hash(readFileSync(join(dirname(dirname(entry)),path)))]));
state.runtimeEntry=entry;
const save=()=>atomicWriteFileSync(statePath,JSON.stringify({...state,phase,jobId,reviewUrl,driverPid:process.pid,mcpPid:transport?.pid,passed:[...passed]},null,2));
async function connection(){const wire=new StdioClientTransport({command:process.execPath,args:[entry],env:{...Object.fromEntries(Object.entries(process.env).filter((entry):entry is[string,string]=>entry[1]!==undefined)),LCA_VAULT_ROOT:vault},stderr:'pipe'});wire.stderr?.on('data',()=>{});const sdk=new Client({name:'synthetic-mcp-visual-acceptance',version:'1'});try{await sdk.connect(wire);}catch(error){await wire.close();throw error;}
 // Test-only process witness: verified against this installed SDK's actual
 // stdio.js spawn/_process implementation; no production API depends on it.
 const child=(wire as unknown as{_process?:ChildProcess})._process;assert.ok(child?.pid,'actual_sdk_owned_child_observable');const pid=child.pid;child.once('exit',(code,signal)=>{(state.processExits??=[]).push({pid,code,signal});});return{wire,sdk};}
async function connect(){const value=await connection();transport=value.wire;client=value.sdk;}
async function call(name:string,args:Record<string,unknown>){const result=await client.callTool({name,arguments:args});return{isError:result.isError===true,payload:JSON.parse((result.content as any[])[0].text)};}
async function killOwned(){const pid=transport.pid;assert.ok(pid);(state.intentionalKillPids??=[]).push(pid);process.kill(pid,'SIGKILL');intentionalKills++;await transport.close();await client.close();check(intentionalKills>0,'owned_actual_mcp_process_killed');}
function files(){const {record}=findJobRecord(vault,jobId),dir=join(vault,'matters',record.matterId,'jobs');return{record,dir,input:join(dir,`${jobId}.input`),output:join(dir,`${jobId}.sanitized.png`),plan:join(dir,`${jobId}.review-plan.json`),draft:join(dir,`${jobId}.visual-draft.json`)};}
function signed(){const f=files(),output=readFileSync(f.output),plan=JSON.parse(readFileSync(f.plan,'utf8'));verifyReviewApproval(vault,original,output,plan,f.record.matterId);check(plan.verification.status==='pass'&&plan.verification.productionQualification===false,'actual_signed_visual_report_unqualified_quality_explicit');check(plan.pages[0].confirmedRevision===plan.pages[0].revision,'actual_signed_page_confirmed');if(isolatedBundle){const initial=plan.verification.reports[0].initial;check(['ocr','face','seal','signature'].every(kind=>initial[kind].origin==='vault'),'actual_all_four_perception_models_infer_from_installed_asset');check(initial.primaryNer.available===true,'actual_installed_primary_ner_infers_without_master');}return{...f,outputBytes:output,planValue:plan};}
try{await connect();const created=await call('pii_scrub_image',{matterId:'synthetic-visual-sdk',mode:'full',imageBase64:original.toString('base64')});assert.equal(created.isError,false);jobId=created.payload.jobId;reviewUrl=created.payload.reviewUrl;assert.ok(reviewUrl);check(!('document'in created.payload)&&created.payload.deliveryAvailable===false,'no_early_binary_in_actual_sdk_payload');phase=isolatedBundle?'awaiting_sign_browser':'awaiting_draft_browser';}catch(error){try{await client?.close();}finally{await transport?.close();}throw error;}
const token=randomBytes(24).toString('hex');let controlUrl='';
const server=createServer(async(req,res)=>{
 try{
  if(req.url!==`/${token}/check`&&req.url!==`/${token}/crash-draft`&&req.url!==`/${token}/crash-signed`&&req.url!==`/${token}/finish`){res.writeHead(404).end();return;}
  if(req.url.endsWith('/check')){const f=files();if(existsSync(f.output)){signed();phase='signed_before_settle';}save();res.end(JSON.stringify({phase,jobId,reviewUrl,signed:existsSync(f.output)}));return;}
  if(req.url.endsWith('/crash-draft')){
   const f=files(),draft=JSON.parse(readFileSync(f.draft,'utf8'));check(draft.pages[0].boxes.some((box:any)=>box.kind==='manual'),'actual_browser_manual_box_persisted_before_crash');check(!existsSync(f.output),'draft_process_has_no_published_output');await killOwned();await connect();const resumed=await call('pii_resume_task',{jobId});assert.equal(resumed.isError,false);reviewUrl=resumed.payload.reviewUrl;const current=await(await fetch(reviewUrl+'api/state')).json();check(current.pages[0].boxes.some((box:any)=>box.kind==='manual'),'manual_decision_survives_actual_process_restart');check(!current.pages[0].confirmed&&!current.pages[0].previewed,'actual_restart_clears_confirmation_and_preview');phase='awaiting_sign_browser';save();res.end(JSON.stringify({phase,reviewUrl}));return;
  }
  if(req.url.endsWith('/crash-signed')){
   const f=signed();check(f.record.state==='reviewing','actual_signed_publication_precedes_job_settlement');await killOwned();await connect();
   const receipts=readdirSync(join(vault,'review','approvals')).filter(name=>name.endsWith('.json'));assert.equal(receipts.length,1);const receipt=join(vault,'review','approvals',receipts[0]!);
   const reject=async(name:string,path:string,bytes:Uint8Array)=>{const old=readFileSync(path);atomicWriteFileSync(path,bytes);try{const result=await call('pii_resume_task',{jobId});check(result.isError&&result.payload.error.code==='visual_approval_invalid',name);}finally{atomicWriteFileSync(path,old);}};
   const output=Buffer.from(f.outputBytes);output[output.length-1]^=1;await reject('actual_changed_output_refused',f.output,output);
   const plan=structuredClone(f.planValue);plan.pages[0].boxes[0].decision=plan.pages[0].boxes[0].decision==='keep'?'mask':'keep';await reject('actual_changed_complete_plan_refused',f.plan,Buffer.from(JSON.stringify(plan)));
   const source=Buffer.from(original);source[source.length-1]^=1;await reject('actual_changed_original_refused',f.input,source);
   const approval=JSON.parse(readFileSync(receipt,'utf8')),signature=Buffer.from(approval.signature.signature,'base64');signature[0]^=1;approval.signature.signature=signature.toString('base64');await reject('actual_changed_signature_refused',receipt,Buffer.from(JSON.stringify(approval)));
   const resumed=await call('pii_resume_task',{jobId});check(!resumed.isError&&resumed.payload.state==='sanitized','actual_signed_job_recovered_after_kill');const readiness=await call('pii_check_delivery',{jobId});check(!readiness.isError&&readiness.payload.status==='pass','actual_binary_delivery_check_passes');
   let received:Awaited<ReturnType<typeof call>>;
   if(isolatedBundle){const workers=await Promise.all(Array.from({length:8},()=>connection()));state.concurrentReceivePids=workers.map(worker=>worker.wire.pid);try{const responses=await Promise.all(workers.map(async worker=>{const result=await worker.sdk.callTool({name:'pii_receive_sanitized_document',arguments:{jobId}});return{isError:result.isError===true,payload:JSON.parse((result.content as any[])[0].text)};}));const successes=responses.filter(response=>!response.isError);state.concurrentReceive={workers:8,successes:successes.length,errors:responses.filter(response=>response.isError).map(response=>response.payload.error.code)};check(successes.length===1,'eight_actual_processes_receive_exactly_one_signed_png');check(responses.every(response=>!response.isError||['matter_busy','job_already_received'].includes(response.payload.error.code)),'all_other_actual_receivers_refused_by_lock_or_consumption');received=successes[0]!;}finally{await Promise.all(workers.map(async worker=>{await worker.sdk.close();await worker.wire.close();}));}}
   else received=await call('pii_receive_sanitized_document',{jobId});
   check(!received.isError&&received.payload.state==='delivered','actual_sdk_receives_signed_png_once');const bytes=Buffer.from(received.payload.document.imageBase64,'base64');check(hash(bytes)===hash(f.outputBytes)&&received.payload.document.mediaType==='image/png','actual_received_binary_equals_signed_bytes');writeFileSync(join(root,'received.png'),bytes);
   const duplicate=await call('pii_receive_sanitized_document',{jobId});check(duplicate.isError&&duplicate.payload.error.code==='job_already_received','actual_duplicate_receive_refused');const restore=await call('pii_start_restoration',{jobId});check(restore.isError&&restore.payload.error.code==='image_pixels_irreversible','actual_pixel_restore_explicitly_refused');check(readFileSync(sourcePath).equals(original),'original_file_unchanged');phase='received';save();res.end(JSON.stringify({phase,assertions:passed.size}));return;
  }
  assert.equal(phase,'received');await client.close();await transport.close();check(state.processExits?.length===(isolatedBundle?11:3),'all_actual_owned_child_exits_observed');check(state.processExits.every((exit:any)=>state.intentionalKillPids.includes(exit.pid)||exit.code===0&&exit.signal===null),'all_normal_owned_mcp_children_exit_zero');try{await fetch(reviewUrl,{signal:AbortSignal.timeout(1000)});throw new Error('visual_listener_still_open');}catch(error){check((error as Error&{cause?:{code?:string}}).cause?.code==='ECONNREFUSED','actual_review_listener_closed');}phase='closed';state.intentionalOwnedProcessKills=intentionalKills;save();atomicWriteFileSync(join(root,'evidence.json'),JSON.stringify({...state,phase,assertions:passed.size,passed:[...passed]},null,2));res.end(JSON.stringify({phase,assertions:passed.size}));server.close();
 }catch(error){save();res.writeHead(500).end(JSON.stringify({error:(error as Error).message}));}
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address!=='string');controlUrl=`http://127.0.0.1:${address.port}/${token}`;state.controlUrl=controlUrl;save();console.log(JSON.stringify({phase,reviewUrl,controlUrl,statePath,mcpPid:transport.pid,root}));
const timer=setTimeout(()=>{void(async()=>{try{await client.close();await transport.close();}finally{server.close();process.exitCode=1;}})();},900000);timer.unref();server.on('close',()=>clearTimeout(timer));
