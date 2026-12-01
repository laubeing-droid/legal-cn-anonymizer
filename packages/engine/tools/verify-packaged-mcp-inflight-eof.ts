import assert from 'node:assert/strict';
import {mkdirSync,readdirSync,readFileSync,writeFileSync,existsSync,watch,type FSWatcher} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import type {ChildProcess} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {reviewThroughHttp} from './mcp-production-fixture.ts';

/** Future packaged NN acceptance only. EOF follows the real matter-owner lock,
 * before a private job exists and while the SDK request remains pending;
 * this does not establish which inference batch, if any, was running at that instant. */
export async function verifyPackagedMcpInflightEof(portablePath:string,evidencePath:string){
 const portable=resolve(portablePath),root=resolve(evidencePath),vault=join(root,'vault'),matter='synthetic-inflight-eof',jobs=join(vault,'matters',matter,'jobs'),locks=join(vault,'.locks'),lockPath=join(locks,`${matter}.json`),ledgerPath=join(vault,'matters',matter,'code-table.json'),entry=join(portable,'app/dist/mcp/stdio.js');
 mkdirSync(root,{recursive:true});assert.equal(readdirSync(root).length,0,'exclusive_evidence_directory_required');
 const required=['packaged_runtime_present','first_process_connected','owned_lock_request_pending_before_private_job','no_output_at_eof','original_unchanged_at_eof','first_exit_and_close_zero_without_kill','no_output_after_disconnect','recovery_path_recorded','unsigned_receive_named_refusal','actual_ner_http_apply','actual_primary_batches_observed','signed_approval_verified','synthetic_targets_removed','live_signed_review_adopted','signed_bytes_received','duplicate_receive_named_rejection','original_input_unchanged','ledger_consistent','all_owned_processes_exit_close_zero'];
 const passed=new Set<string>(),owned:any[]=[],state:any={schema:'packaged-mcp-inflight-eof-v1',root,entry,scenarioDenominator:1,checkDenominator:required.length,positiveDenominator:false,actualOfficialSdk:true,syntheticHttpOperator:true,naturalPersonReview:false,recognitionQualification:false,productionRelease:false,eofObservation:'accepted in-flight request EOF',inferenceBatchCompletionAtEof:'UNKNOWN',processes:[]};
 let stage='prepared',failure:unknown,watcher:FSWatcher|undefined;
 const save=()=>writeFileSync(join(root,'evidence.json'),JSON.stringify({...state,stage,checks:passed.size,passed:[...passed]},null,2));
 const check=(value:unknown,name:string)=>{assert.ok(value,name);passed.add(name);save();};
 const hash=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex');
 const privateJobs=()=>readdirSync(jobs).filter(name=>/^job_[A-Za-z0-9_-]+\.json$/.test(name));
 const noPublishedOutput=()=>!readdirSync(jobs).some(name=>name.endsWith('.sanitized.txt'));
 const original=Buffer.from('申请人陈嘉言，联系电话13812345678。合同金额100元，签订日期2025年1月1日。'),inputPath=join(vault,'mcp/workspace/synthetic.txt');
 async function bounded<T>(promise:Promise<T>,ms:number,code:string){let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error(code)),ms);})]);}finally{if(timer)clearTimeout(timer);}}
 async function connect(){
  const wire=new StdioClientTransport({command:join(portable,'node.exe'),args:[entry],cwd:join(portable,'app'),env:{...Object.fromEntries(Object.entries(process.env).filter((value):value is[string,string]=>value[1]!==undefined)),PATH:join(process.env.SystemRoot!,'System32'),NODE_PATH:'',NODE_OPTIONS:'',LCA_VAULT_ROOT:vault,LCA_RELEASE_CHANNEL:join(portable,'models')},stderr:'pipe'}),client=new Client({name:'synthetic-inflight-eof',version:'1'});
  const ready=client.connect(wire),child=(wire as unknown as{_process?:ChildProcess})._process;assert.ok(child?.pid&&child.stdin,'actual_sdk_owned_process_missing');
  const record:any={pid:child.pid,stdinEofSent:false,exitObserved:false,closeObserved:false,stderrBytes:0,stdoutBytes:0,cleanupKilled:false};
  child.once('exit',(code,signal)=>{Object.assign(record,{exitObserved:true,exitCode:code,exitSignal:signal});save();});
  const closed=new Promise<void>(resolve=>child.once('close',(code,signal)=>{Object.assign(record,{closeObserved:true,closeCode:code,closeSignal:signal,killed:child.killed});save();resolve();}));
  const connection={client,wire,child,record,closed};owned.push(connection);state.processes.push(record);wire.stderr?.on('data',bytes=>{record.stderrBytes+=bytes.length;});child.stdout?.on('data',bytes=>{record.stdoutBytes+=bytes.length;});
  await bounded(ready,30000,'packaged_mcp_connect_timeout');save();return connection;
 }
 async function eof(connection:any){connection.record.stdinEofSent=true;connection.child.stdin.end();save();await bounded(connection.closed,30000,'packaged_mcp_eof_close_timeout');}
 async function cleanup(connection:any){if(connection.record.closeObserved)return;connection.record.stdinEofSent=true;connection.child.stdin.end();try{await bounded(connection.closed,10000,'cleanup_eof_timeout');}catch{connection.record.cleanupKilled=true;connection.child.kill('SIGKILL');await bounded(connection.closed,10000,'cleanup_process_close_timeout');throw Error('cleanup_required_kill');}}
 async function call(connection:any,name:string,args:Record<string,unknown>){const response=await connection.client.callTool({name,arguments:args},undefined,{timeout:30000});return{isError:response.isError===true,payload:JSON.parse((response.content as{type:string;text:string}[])[0]!.text)};}
 save();
 try{
  check(existsSync(entry)&&existsSync(join(portable,'node.exe')),'packaged_runtime_present');state.entrySha256=hash(readFileSync(entry));state.inputSha256=hash(original);
  mkdirSync(join(vault,'mcp/workspace'),{recursive:true});mkdirSync(jobs,{recursive:true});mkdirSync(locks,{recursive:true});writeFileSync(inputPath,original,{flag:'wx'});
  stage='starting_inflight_review';const first=await connect();check(true,'first_process_connected');let settled=false,jobId='';
  const observed=new Promise<void>((resolve,reject)=>{watcher=watch(locks,()=>{try{if(!existsSync(lockPath))return;const owner=JSON.parse(readFileSync(lockPath,'utf8'));assert.equal(owner.pid,first.child.pid,'unexpected_lock_owner');assert.equal(owner.matterId,matter,'unexpected_lock_matter');if(settled||privateJobs().length){reject(Error('inflight_eof_window_not_observed'));return;}state.requestSettledAtEof=false;state.privateJobCountAtEof=0;state.lockOwnerPidAtEof=owner.pid;state.noOutputAtEof=noPublishedOutput();state.originalUnchangedAtEof=readFileSync(inputPath).equals(original);state.ledgerSha256AtEof=existsSync(ledgerPath)?hash(readFileSync(ledgerPath)):null;watcher?.close();watcher=undefined;first.record.stdinEofSent=true;first.child.stdin!.end();resolve();}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')reject(error);}});});
  const pending=call(first,'pii_start_redaction_for_review',{matterId:matter,mode:'full'}).then(result=>{settled=true;return{result};},()=>{settled=true;return{connectionEnded:true};});
  try{await bounded(observed,30000,'owned_lock_not_observed_while_request_pending');}finally{watcher?.close();watcher=undefined;}
  check(state.lockOwnerPidAtEof===first.child.pid&&state.privateJobCountAtEof===0&&state.requestSettledAtEof===false,'owned_lock_request_pending_before_private_job');
  check(state.noOutputAtEof,'no_output_at_eof');check(state.originalUnchangedAtEof,'original_unchanged_at_eof');
  stage='awaiting_inflight_eof_exit';save();await bounded(first.closed,30000,'inflight_eof_process_did_not_close');const outcome=await bounded(pending,30000,'disconnected_request_did_not_settle');state.firstRequestReplyAfterEof='result'in outcome;check(first.record.exitObserved&&first.record.exitCode===0&&first.record.exitSignal===null&&first.record.closeObserved&&first.record.closeCode===0&&first.record.closeSignal===null&&!first.child.killed,'first_exit_and_close_zero_without_kill');
  check(noPublishedOutput()&&!('result'in outcome&&outcome.result.payload.document),'no_output_after_disconnect');
  const ledgerApi=await import(pathToFileURL(join(portable,'app/dist/ledger/ledger.js')).href),previousLedger=existsSync(ledgerPath)?ledgerApi.CodeLedger.load(ledgerPath):undefined;
  if(previousLedger)assert.equal(previousLedger.matterId,matter,'ledger_matter_mismatch');state.ledgerSha256AfterDisconnect=existsSync(ledgerPath)?hash(readFileSync(ledgerPath)):null;
  stage='recovering_or_restarting_review';save();const second=await connect(),records=privateJobs();assert.ok(records.length<=1,'unexpected_private_job_count');let resumed;
  if(records.length){const record=JSON.parse(readFileSync(join(jobs,records[0]),'utf8'));assert.equal(record.matterId,matter,'unexpected_job_matter');assert.equal(record.docSha256,state.inputSha256,'unexpected_job_document');jobId=record.jobId;state.recoveryPath='resume_existing_private_job';state.sameJobResumed=true;resumed=await call(second,'pii_resume_task',{jobId});assert.equal(resumed.payload.jobId,jobId,'resumed_job_mismatch');}
  else{state.recoveryPath='restart_review_no_private_job';state.sameJobResumed=false;resumed=await call(second,'pii_start_redaction_for_review',{matterId:matter,mode:'full'});jobId=resumed.payload.jobId;}
  state.jobId=jobId;check(!resumed.isError&&/^job_[A-Za-z0-9_-]+$/.test(jobId)&&resumed.payload.state==='reviewing'&&typeof resumed.payload.reviewUrl==='string','recovery_path_recorded');const outputPath=join(jobs,`${jobId}.sanitized.txt`),planPath=join(jobs,`${jobId}.review-plan.json`);
  const unsigned=await call(second,'pii_receive_sanitized_document',{jobId}),unsignedCode=unsigned.payload.error?.code;state.unsignedReceiveCode=typeof unsignedCode==='string'&&/^[a-z0-9_]+$/.test(unsignedCode)?unsignedCode:'invalid_error_code';check(unsigned.isError&&state.unsignedReceiveCode!=='invalid_error_code'&&!unsigned.payload.document&&!existsSync(outputPath),'unsigned_receive_named_refusal');
  stage='reviewing_signing_and_receiving';save();const applied=await reviewThroughHttp(resumed.payload.reviewUrl.replace(/\/$/,''),AbortSignal.timeout(30000));check(applied.ner.available===true&&applied.verify.status==='pass','actual_ner_http_apply');
  const plan=JSON.parse(readFileSync(planPath,'utf8')),batches=(plan.nerMeta?.pass1?.batches??0)+(plan.nerMeta?.pass2?.batches??0);state.actualPrimaryBatches=batches;state.primaryModelSha256=plan.nerMeta?.modelSha256;check(batches>0&&/^[a-f0-9]{64}$/.test(state.primaryModelSha256??''),'actual_primary_batches_observed');
  const published=readFileSync(outputPath),approvalApi=await import(pathToFileURL(join(portable,'app/dist/review/approval.js')).href);approvalApi.verifyTextReviewApproval(vault,original.toString('utf8'),published.toString('utf8'),plan,matter);check(true,'signed_approval_verified');check(!published.includes(Buffer.from('13812345678'))&&!published.includes(Buffer.from('陈嘉言')),'synthetic_targets_removed');state.outputSha256=hash(published);
  const adopted=await call(second,'pii_continue_review',{jobId});check(!adopted.isError&&adopted.payload.state==='sanitized','live_signed_review_adopted');
  const delivered=await call(second,'pii_receive_sanitized_document',{jobId});check(!delivered.isError&&delivered.payload.state==='delivered'&&typeof delivered.payload.document?.text==='string'&&Buffer.from(delivered.payload.document.text).equals(published),'signed_bytes_received');const duplicate=await call(second,'pii_receive_sanitized_document',{jobId});check(duplicate.isError&&duplicate.payload.error?.code==='job_already_received'&&!duplicate.payload.document,'duplicate_receive_named_rejection');
  await eof(second);check(readFileSync(inputPath).equals(original),'original_input_unchanged');
  const ledger=ledgerApi.CodeLedger.load(ledgerPath);state.finalLedgerSha256=hash(readFileSync(ledgerPath));check(ledger.matterId===matter&&(!previousLedger||previousLedger.entriesView().every((entry:any)=>ledger.fwd({surface:entry.surface,splitTag:entry.splitTag})===entry.display)),'ledger_consistent');
 }catch(error){failure=error;state.failureStage=stage;state.failureCode=error instanceof Error&&/^[a-z0-9_]+$/.test(error.message)?error.message:'packaged_inflight_eof_failed';}
 finally{watcher?.close();const cleanupResults=await Promise.allSettled(owned.map(cleanup));state.cleanupFailures=cleanupResults.filter(result=>result.status==='rejected').length;if(state.cleanupFailures){if(!failure)state.failureStage='cleanup';failure??=Error('owned_process_cleanup_failed');}state.originalUnchanged=existsSync(inputPath)&&readFileSync(inputPath).equals(original);}
 state.allOwnedProcessesExited=owned.every(connection=>connection.record.exitObserved&&connection.record.closeObserved);state.allNormalProcessesExitZero=owned.every(connection=>connection.record.exitCode===0&&connection.record.exitSignal===null&&connection.record.closeCode===0&&connection.record.closeSignal===null&&!connection.child.killed&&!connection.record.cleanupKilled);
 if(state.allOwnedProcessesExited&&state.allNormalProcessesExitZero&&owned.length===2){passed.add('all_owned_processes_exit_close_zero');}else failure??=Error('owned_process_exit_contract_failed');
 if(!state.originalUnchanged)failure??=Error('original_input_changed');if(required.some(name=>!passed.has(name)))failure??=Error('acceptance_checks_incomplete');
 stage=failure?'failed':'completed';state.status=failure?'fail':'pass';state.scenarioPassed=failure?0:1;save();if(failure)throw Error(state.failureCode??'packaged_inflight_eof_failed');return{...state,checks:passed.size,passed:[...passed]};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){const result=await verifyPackagedMcpInflightEof(process.argv[2]??'',process.argv[3]??'');console.log(JSON.stringify({status:result.status,root:result.root,checks:result.checks,productionRelease:false}));}
