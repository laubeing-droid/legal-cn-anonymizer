import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Engine} from '../engine.ts';
import {CodeLedger,matterLedgerPath} from '../ledger/ledger.ts';
import {acquireMatterLock,releaseMatterLock,MatterBusyError} from '../ledger/matterlock.ts';
import {atomicWriteFileSync,publishNewFileSync} from '../storage.ts';
import {prepareVisualReview,startVisualReviewServer} from '../review/visual.ts';
import {verifyReviewApproval} from '../review/approval.ts';
import {MCP_JOB_SCHEMA,McpToolError,appendJobEvent,findJobRecord,mcpJobDir,newJobId,saveJobRecord,type McpJobRecord} from './jobs.ts';
import type {Mode} from '../modes.ts';
import {assertVaultPath} from '../ledger/security.ts';

const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const json=(path:string):unknown=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path)));
type Server=Awaited<ReturnType<typeof startVisualReviewServer>>;
type Live={record:McpJobRecord;server:Server;cleanup:Promise<void>};

/** The visual server owns its matter lock. No caller may wrap open/settle in
 * another matter lock. Only the signed final binary crosses the MCP face. */
export function createMcpVisual(options:{vaultRoot:string;nerEnabled:boolean;engine:(mode:Mode,ledger:CodeLedger,file:string)=>Engine}){
 const {vaultRoot}=options,live=new Map<string,Live>(),closing=new Set<Promise<void>>(),failures:unknown[]=[];
 const path=(record:McpJobRecord,suffix:string)=>{const target=join(mcpJobDir(vaultRoot,record.matterId),`${record.jobId}.${suffix}`);assertVaultPath(vaultRoot,target);return target;};
 const input=(record:McpJobRecord)=>{const bytes=readFileSync(path(record,'input'));if(hash(bytes)!==record.docSha256)throw new McpToolError('visual_input_mismatch');return bytes;};
 const summary=(record:McpJobRecord)=>({schemaVersion:'pii-scrub-image-v2',jobId:record.jobId,matterId:record.matterId,mediaKind:'image',mode:record.mode,round:record.round,state:record.state,deliveryAvailable:record.state==='sanitized',productionQualification:false,...(record.reviewUrl?{reviewUrl:record.reviewUrl}:{}),...(record.outputSha256?{outputSha256:record.outputSha256}:{}),nextActions:record.state==='reviewing'?['open_local_review','pii_resume_task']:record.state==='sanitized'?['pii_check_delivery','pii_receive_sanitized_document']:[]});
 function approved(record:McpJobRecord){
  try{
   const source=input(record),output=readFileSync(path(record,'sanitized.png')),plan=json(path(record,'review-plan.json')) as Record<string,any>;
   verifyReviewApproval(vaultRoot,source,output,plan,record.matterId);
   // These are the actual visual report and complete plan, not text gates or
   // a replacement assessment of model quality.
   if(plan.schemaVersion!=='visual-review-plan-v1'||plan.format!=='image'||plan.inputSha256!==record.docSha256||plan.outputSha256!==hash(output)||plan.verification?.status!=='pass'||plan.verification?.productionQualification!==false||!Array.isArray(plan.pages)||plan.pages.length!==1||plan.pages.some((p:any)=>p.page!==0||p.confirmedRevision!==p.revision)||!Array.isArray(plan.verification.reports)||plan.verification.reports.length!==1||record.outputSha256!==null&&record.outputSha256!==hash(output))throw new Error('invalid');
   return{output,plan};
  }catch{throw new McpToolError('visual_approval_invalid');}
 }
 function recover(record:McpJobRecord):boolean{
  if(!existsSync(path(record,'sanitized.png')))return false;
  const {output}=approved(record);
  if(record.state==='reviewing'){
   record.state='sanitized';record.outputSha256=hash(output);record.reviewUrl=null;
   appendJobEvent(record,'signed_visual_review_recovered',{outputSha256:record.outputSha256});saveJobRecord(vaultRoot,record);
  }
  return true;
 }
 async function settle(jobId:string):Promise<McpJobRecord>{
  const context=live.get(jobId);
  if(context){
   const record=context.record;
   if(recover(record)){context.server.close();await context.cleanup;}
   return record;
  }
  const found=findJobRecord(vaultRoot,jobId);
  if(found.record.mediaKind!=='image')throw new McpToolError('job_media_kind_unsupported');
  let lock:string;
  try{lock=acquireMatterLock(vaultRoot,found.matterId);}catch(error){if(error instanceof MatterBusyError)throw new McpToolError('matter_busy');throw error;}
  try{const {record}=findJobRecord(vaultRoot,jobId);if(record.state==='reviewing')recover(record);else approved(record);return record;}finally{releaseMatterLock(lock);}
 }
 async function open(record:McpJobRecord,bytes:Uint8Array,fresh:boolean){
  if(!options.nerEnabled)throw new McpToolError('model_unavailable');
  if([...live.values()].some(ctx=>ctx.record.matterId===record.matterId))throw new McpToolError('matter_busy');
  const session=await prepareVisualReview(bytes,{format:'image'});
  let server:Server;
  try{server=await startVisualReviewServer({session,vaultRoot,matterId:record.matterId,outPath:path(record,'sanitized.png'),onDraft:draft=>atomicWriteFileSync(path(record,'visual-draft.json'),JSON.stringify(draft)),onPlan:plan=>atomicWriteFileSync(path(record,'review-plan.json'),JSON.stringify(plan))});}
  catch(error){await session.dispose();if(error instanceof MatterBusyError)throw new McpToolError('matter_busy');throw error;}
  let engine:Engine|undefined;
  const context:Live={record,server,cleanup:Promise.resolve()};live.set(record.jobId,context);
  // The handler attaches immediately so externally closing a panel cannot
  // create an unhandled rejected cleanup promise.
  const cleanup=(async()=>{let failure:unknown;try{await server.closed;}catch(error){failure=error;}try{await engine?.dispose();}catch(error){throw failure===undefined?error:new AggregateError([failure,error],'visual_cleanup_failed');}if(failure!==undefined)throw failure;})().finally(()=>{if(live.get(record.jobId)===context)live.delete(record.jobId);closing.delete(cleanup);});
  context.cleanup=cleanup;closing.add(cleanup);void cleanup.catch(error=>failures.push(error));
  try{
   if(fresh)publishNewFileSync(path(record,'input'),bytes);else if(hash(input(record))!==hash(bytes))throw new McpToolError('visual_input_mismatch');
   const ledgerPath=matterLedgerPath(vaultRoot,record.matterId),ledger=CodeLedger.loadOrCreate(ledgerPath,record.matterId);
   engine=options.engine(record.mode,ledger,record.docRef);
   record.reviewUrl=server.url;saveJobRecord(vaultRoot,record);
   await session.detect(engine,{vaultRoot});ledger.save(ledgerPath);
   if(!fresh&&existsSync(path(record,'visual-draft.json')))session.restoreDraft(json(path(record,'visual-draft.json')));
   atomicWriteFileSync(path(record,'visual-draft.json'),JSON.stringify(session.draft()));
   appendJobEvent(record,fresh?'visual_review_started':'visual_review_reopened');saveJobRecord(vaultRoot,record);
   return summary(record);
  }catch(error){server.close();try{await cleanup;}catch{throw new McpToolError('visual_cleanup_failed');}if(error instanceof McpToolError)throw error;if(error instanceof Error&&/^visual_[a-z0-9_]+$/.test(error.message))throw new McpToolError(error.message);if(error instanceof Error&&/ModelUnavailableError$/.test(error.name))throw new McpToolError('model_unavailable');throw new McpToolError('visual_review_initialization_failed');}
 }
 return{
  busy:(matterId:string)=>[...live.values()].some(context=>context.record.matterId===matterId),
  jobs:()=>[...live.keys()],
  async start(matterId:string,mode:Mode,bytes:Uint8Array){
   const now=new Date().toISOString(),sha=hash(bytes),record:McpJobRecord={schemaVersion:MCP_JOB_SCHEMA,mediaKind:'image',jobId:newJobId(),matterId,mode,state:'reviewing',round:1,docRef:`img_${sha.slice(0,16)}`,docSha256:sha,categoryFilter:null,counts:null,byCategory:null,verify:null,maskRenderings:null,outputSha256:null,sanitizedFile:null,restoredFile:null,restoredCount:null,leftoverCount:null,receivedRound:null,submittedRound:null,reviewPath:true,reviewUrl:null,events:[],createdAt:now,updatedAt:now};
   record.sanitizedFile=`matters/${matterId}/jobs/${record.jobId}.sanitized.png`;
   return open(record,Uint8Array.from(bytes),true);
  },
  settle,
  async resume(jobId:string){const record=await settle(jobId);if(record.state!=='reviewing'||live.has(jobId))return summary(record);return open(record,input(record),false);},
  check(record:McpJobRecord){if(record.state==='reviewing')throw new McpToolError('job_not_ready');approved(record);return{status:'pass',gates:{signedVisualReport:'pass'},residuals:{},productionQualification:false,note:'Actual signed pixel and perception report; recognition and independent semantic quality remain unqualified.'};},
  binary(record:McpJobRecord){return approved(record).output;},
  async close(){const contexts=[...live.values()];for(const ctx of contexts)ctx.server.close();const results=await Promise.allSettled([...closing]);if(results.some(result=>result.status==='rejected')||failures.length)throw new McpToolError('visual_cleanup_failed');},
 };
}
