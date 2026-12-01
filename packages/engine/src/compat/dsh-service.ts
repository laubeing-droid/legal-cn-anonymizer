// DSH uses the same persistent signed review path as MCP. Raw restoration is local-only.
import {randomUUID,randomBytes} from 'node:crypto';
import {createServer,type Server} from 'node:http';
import {existsSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createMcpCore} from '../mcp/tools.ts';
import {findJobRecord,mcpJobDir,mcpWorkspaceDir,handleFor,sha256Hex,resolveWorkspaceDoc,McpToolError} from '../mcp/jobs.ts';
import {CodeLedger,matterLedgerPath} from '../ledger/ledger.ts';
import {ensurePrivateVault} from '../ledger/security.ts';
import {acquireMatterLock,releaseMatterLock} from '../ledger/matterlock.ts';
import {atomicWriteFileSync} from '../storage.ts';
import {verifyReviewApproval} from '../review/approval.ts';
import {VaultMap,CATEGORY_OF_TYPE,type Policy,type MapDoc} from './vaultmap.ts';

export const DSH_SERVICE_NOTICE='本地识别结果须完成本地复核并签署后领取；还原稿只在本机打开，原值不进入工具返回。';
const MAP_HANDLE_RE=/^[A-Za-z0-9_-]+\.map\.json$/;
export class DshServiceError extends Error{readonly anonymizerStatus:number;constructor(code:string,status=400){super(code);this.name='DshServiceError';this.anonymizerStatus=status;}}
export interface DshServiceConfig{vaultDir:string;policy?:Policy;allowDegraded?:boolean;maxChars?:number;}
export interface DshScrubResult{status:'done';jobId:string;mapHandle:string;reportHandle:string;exitCode:0;sanitizedText:string;notice:string;}
export interface DshReviewResult{status:'review_required';jobId:string;reviewUrl:string;deliveryAvailable:false;notice:string;}
export interface DshRehydrateResult{status:'done'|'partial';exitCode:0|6;restoreUrl:string;restoredChars:number;leftoverCount:number;error?:string;}
export interface DshService{
 status():{configured:true;engine:'local';policy:Policy;notice:string};
 scrub(input:{text?:unknown;jobId?:unknown}):Promise<DshScrubResult|DshReviewResult>;
 rehydrate(input:{text?:unknown;mapHandle?:unknown}):Promise<DshRehydrateResult>;
 close():Promise<void>;
}
const requireText=(input:{text?:unknown})=>{if(typeof input?.text!=='string'||!input.text.length)throw new DshServiceError('text_required');return input.text;};
async function publicOperation<T>(operation:()=>Promise<T>):Promise<T>{try{return await operation();}catch(error){if(error instanceof DshServiceError)throw error;if(error instanceof McpToolError)throw new DshServiceError(error.code,error.code==='job_not_found'?404:503);throw new DshServiceError('operation_failed',503);}}

export function createLocalAnonymizerService(config:DshServiceConfig):DshService{
 const configured=String(config?.vaultDir??'').trim();if(!configured)throw new DshServiceError('vault_not_configured',503);
 const vaultDir=resolve(configured),policy=config.policy??'balanced',maxChars=config.maxChars??200000;
 if(!['light','balanced','max'].includes(policy))throw new DshServiceError('policy_invalid');
 ensurePrivateVault(vaultDir);
 const core=createMcpCore({vaultRoot:vaultDir,legacyTokenPolicy:policy}),views=new Map<Server,Promise<void>>();let closed=false;
 const call=async(name:string,args:Record<string,unknown>)=>{if(closed)throw new DshServiceError('service_closed',503);const result=await core.callTool(name,args),value=JSON.parse(result.content[0]!.text);if(result.isError)throw new DshServiceError(value.error?.code??'operation_failed',503);return value;};
 const mapPath=(handle:unknown)=>{
  if(typeof handle!=='string'||!MAP_HANDLE_RE.test(handle))throw new DshServiceError('map_handle_invalid');
  const jobId=handle.slice(0,-'.map.json'.length);
  if(/^job_[A-Za-z0-9_-]+$/.test(jobId)){const {record}=findJobRecord(vaultDir,jobId);if(!record.matterId.startsWith('dsh-'))throw new DshServiceError('job_scope_invalid');return join(mcpJobDir(vaultDir,record.matterId),handle);}
  return join(vaultDir,handle);
 };
 const localView=async(text:string)=>{
  const token=randomBytes(32).toString('hex');let origin='';
  const server=createServer((req,res)=>{if(req.method!=='GET'||req.url!==`/${token}/`||req.headers.host!==origin.slice(7)||req.headers.origin!==undefined&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site'){res.writeHead(403);res.end();return;}res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; frame-ancestors 'none'"});res.end(text);});
  const finished=new Promise<void>(resolve=>server.once('close',()=>{views.delete(server);resolve();}));views.set(server,finished);
  try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}catch{views.delete(server);throw new DshServiceError('local_view_unavailable',503);}
  const address=server.address();if(!address||typeof address==='string')throw new DshServiceError('local_view_unavailable',503);origin=`http://127.0.0.1:${address.port}`;return`${origin}/${token}/`;
 };
 const service:DshService={
  status(){return{configured:true,engine:'local',policy,notice:DSH_SERVICE_NOTICE};},
  async scrub(input){
   if(closed)throw new DshServiceError('service_closed',503);
   if((input?.text!==undefined)===(input?.jobId!==undefined))throw new DshServiceError('scrub_text_or_job_required');
   if(input?.jobId===undefined){const text=requireText(input);if(text.length>maxChars)throw new DshServiceError('text_too_long');const matterId=`dsh-${randomUUID()}`,digest=sha256Hex(text);atomicWriteFileSync(join(mcpWorkspaceDir(vaultDir),`${digest}.txt`),text);const started=await call('pii_start_redaction_for_review',{matterId,mode:'alias',documentRef:handleFor(digest)});return{status:'review_required',jobId:started.jobId,reviewUrl:started.reviewUrl,deliveryAvailable:false,notice:DSH_SERVICE_NOTICE};}
   const jobId=input.jobId;if(typeof jobId!=='string'||!/^job_[A-Za-z0-9_-]{1,80}$/.test(jobId))throw new DshServiceError('job_id_invalid');
   const before=findJobRecord(vaultDir,jobId).record;if(!before.matterId.startsWith('dsh-'))throw new DshServiceError('job_scope_invalid');
   const resumed=await call('pii_resume_task',{jobId});if(resumed.state==='reviewing')return{status:'review_required',jobId,reviewUrl:resumed.reviewUrl,deliveryAvailable:false,notice:DSH_SERVICE_NOTICE};
   const checked=await call('pii_check_delivery',{jobId});if(checked.status!=='pass')throw new DshServiceError('delivery_blocked',503);
   const {record}=findJobRecord(vaultDir,jobId),lock=acquireMatterLock(vaultDir,record.matterId);let prepared:{text:string;mapHandle:string;reportHandle:string};
   try{
    if(!record.sanitizedFile)throw new DshServiceError('job_not_ready',503);
    const text=readFileSync(join(vaultDir,...record.sanitizedFile.split('/')),'utf8'),ledger=CodeLedger.load(matterLedgerPath(vaultDir,record.matterId));
    const original=resolveWorkspaceDoc(vaultDir,record.docRef).content,approval=verifyReviewApproval(vaultDir,original,text,undefined,record.matterId);
    if(!approval.body.plan)throw new DshServiceError('signed_plan_required',503);
    const plan=JSON.parse(approval.body.plan),data:MapDoc={vaultengine_map_version:1,policy,tokens:{}};
    for(const span of plan.spans)if(span.action==='code'){
     const surface=original.slice(span.start,span.end),token=ledger.fwd({surface,splitTag:span.role??null});
     if(!token||!text.includes(token))throw new DshServiceError('signed_mapping_mismatch',503);
     data.tokens[token]={surface,...(CATEGORY_OF_TYPE[span.type]??{category:'other' as const,kind:''}),count:0,aliases:[]};
    }
    const map=VaultMap.fromMap(data);map.countHits(text);const mapHandle=`${jobId}.map.json`,reportHandle=`${jobId}.report.md`,dir=mcpJobDir(vaultDir,record.matterId);
    atomicWriteFileSync(join(dir,mapHandle),JSON.stringify(map.toMap(),null,2));atomicWriteFileSync(join(dir,reportHandle),`# 本地脱敏复核报告\n\n- 状态：完整本地复核与签署后领取\n- 代号：${map.tokenCount}\n- 交付检查：${checked.status}\n- 自动识别生产资格：未认定\n`);
    prepared={text,mapHandle,reportHandle};
   }finally{releaseMatterLock(lock);}
   const received=await call('pii_receive_sanitized_document',{jobId});if(received.document.text!==prepared.text)throw new DshServiceError('signed_output_mismatch',503);
   return{status:'done',jobId,mapHandle:prepared.mapHandle,reportHandle:prepared.reportHandle,exitCode:0,sanitizedText:prepared.text,notice:DSH_SERVICE_NOTICE};
  },
  async rehydrate(input){
   if(closed)throw new DshServiceError('service_closed',503);const text=requireText(input);if(text.length>maxChars)throw new DshServiceError('text_too_long');
   const path=mapPath(input.mapHandle);let map:VaultMap;try{if(!existsSync(path))throw new Error('missing');map=VaultMap.load(path);}catch{throw new DshServiceError('map_unavailable',404);}
   const walk=(value:unknown):unknown=>typeof value==='string'?map.rehydrateText(value):Array.isArray(value)?value.map(walk):typeof value==='object'&&value!==null?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,walk(item)])):value;
   let parsed:unknown;try{parsed=JSON.parse(text);}catch{parsed=text;}const restored=typeof parsed==='object'?JSON.stringify(walk(parsed),null,2):map.rehydrateText(text),leftovers=map.leftoverTokens(restored);
   const id=`dsh-${randomUUID()}`,lock=acquireMatterLock(vaultDir,id);try{atomicWriteFileSync(join(mcpJobDir(vaultDir,id),'restored.txt'),restored);}finally{releaseMatterLock(lock);}
   const restoreUrl=await localView(restored);return{status:leftovers.length?'partial':'done',exitCode:leftovers.length?6:0,restoreUrl,restoredChars:restored.length,leftoverCount:leftovers.length,...(leftovers.length?{error:'unrestored_tokens'}:{})};
  },
  async close(){if(closed)return;closed=true;await Promise.all([...views].map(([server,finished])=>{server.close();server.closeAllConnections();return finished;}));await core.close();},
 };
 return{...service,scrub:input=>publicOperation(()=>service.scrub(input)),rehydrate:input=>publicOperation(()=>service.rehydrate(input))};
}
