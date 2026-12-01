import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cpSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createMcpCore} from '../src/mcp/tools.ts';
import {findJobRecord,saveJobRecord} from '../src/mcp/jobs.ts';
import {ensurePrivateVault} from '../src/ledger/security.ts';
if(process.argv[2]==='--worker'){
 const core=createMcpCore({vaultRoot:process.argv[3],ner:false});
 process.once('message',async()=>{try{const result=await core.callTool('pii_receive_sanitized_document',{jobId:process.argv[4]}),body=JSON.parse(result.content[0].text);process.send!({success:!result.isError,code:body.error?.code});}finally{await core.close();process.disconnect();}});process.send!({ready:true});
}else{
 const prior=JSON.parse(readFileSync(resolve(process.argv[2]),'utf8')),root=mkdtempSync(resolve('施工门禁/mcp-receive-concurrency-')),vault=join(root,'vault');
 cpSync(prior.vault,vault,{recursive:true});ensurePrivateVault(vault);
 const {record}=findJobRecord(vault,prior.jobId);record.state='sanitized';record.receivedRound=null;record.events.splice(0,record.events.length,...record.events.filter(event=>event.kind!=='sanitized_document_received'));saveJobRecord(vault,record);
 const children=Array.from({length:8},()=>spawn(process.execPath,[import.meta.filename,'--worker',vault,prior.jobId],{stdio:['ignore','ignore','pipe','ipc'],windowsHide:true}));
 const exits=children.map(child=>once(child,'close'));
 try{await Promise.all(children.map(child=>new Promise<void>((resolve,reject)=>{child.once('error',reject);child.once('message',(value:any)=>value.ready?resolve():reject(Error('worker_not_ready')));})));const replies=children.map(child=>new Promise<any>(resolve=>child.once('message',resolve)));for(const child of children)child.send({go:true});const results=await Promise.all(replies);const status=await Promise.all(exits),successes=results.filter(result=>result.success).length,final=findJobRecord(vault,prior.jobId).record;const evidence={actualProcesses:8,actualSavedSignedReview:true,resetOnlyCopiedTestJobReceiptState:true,successes,results,actualExitCodes:status.map(value=>value[0]),finalReceivedEvents:final.events.filter(event=>event.kind==='sanitized_document_received').length,productionRelease:false};writeFileSync(join(root,'evidence.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify({root,...evidence}));assert.equal(successes,1,'one signed round must be returned only once across processes');assert.equal(evidence.finalReceivedEvents,1);assert.ok(status.every(value=>value[0]===0));}finally{for(const child of children)if(child.exitCode===null)child.kill();}
}
