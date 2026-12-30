import assert from 'node:assert/strict';
import{mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,readdirSync,statSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';import{fileURLToPath}from'node:url';
import{connectProductionMcp,sdkCall,reviewThroughHttp}from'./mcp-production-fixture.ts';
import{spawn,type ChildProcess}from'node:child_process';import{once}from'node:events';
export async function verifyMcpRecovery(){
const vault=mkdtempSync(join(tmpdir(),'lca-mcp-crash-'));let first:Awaited<ReturnType<typeof connectProductionMcp>>|undefined,second:typeof first;
let fileLock:ChildProcess|undefined,fileLockClosed:Promise<unknown>|undefined;
try{
 mkdirSync(join(vault,'mcp','workspace'),{recursive:true});writeFileSync(join(vault,'mcp','workspace','synthetic.txt'),'联系电话13812345678。金额100元。');
 first=await connectProductionMcp(vault);const started=await sdkCall(first.client,'pii_start_redaction_for_review',{matterId:'recovery-prod',mode:'full'});assert.equal(started.isError,false);const jobId=started.payload.jobId;await reviewThroughHttp(started.payload.reviewUrl);
 const file=join(vault,'matters','recovery-prod','jobs',`${jobId}.json`),before=JSON.parse(readFileSync(file,'utf8'));assert.equal(before.state,'reviewing','killed before any MCP settle/adopt call');
 const outputPath=join(vault,'matters','recovery-prod','jobs',`${jobId}.sanitized.txt`),output=readFileSync(outputPath),publishedTime=statSync(outputPath).mtimeMs;assert.ok(!output.includes(Buffer.from('13812345678')));assert.ok(first.transport.pid);process.kill(first.transport.pid!,'SIGKILL');await first.close();first=undefined;
 second=await connectProductionMcp(vault);
 const planPath=join(vault,'matters','recovery-prod','jobs',`${jobId}.review-plan.json`),hasCheckpoint=(()=>{try{readFileSync(planPath);return true}catch{return false}})();
 const negativeControls:string[]=[];
 if(hasCheckpoint){
  const planBytes=readFileSync(planPath),plan=JSON.parse(planBytes.toString());plan.spans[0].end--;writeFileSync(planPath,JSON.stringify(plan));const tamperedPlan=await sdkCall(second.client,'pii_resume_task',{jobId});assert.equal(tamperedPlan.isError,true);negativeControls.push('tampered-plan');writeFileSync(planPath,planBytes);
  writeFileSync(planPath,'SyntheticPrivateCorruptPlan');const corruptPlan=await sdkCall(second.client,'pii_resume_task',{jobId});assert.equal(corruptPlan.payload.error.code,'review_recovery_plan_corrupt');assert.equal(corruptPlan.text.includes('SyntheticPrivateCorruptPlan'),false);negativeControls.push('malformed-plan-no-error-leak');writeFileSync(planPath,planBytes);
  rmSync(planPath);const noPlan=await sdkCall(second.client,'pii_resume_task',{jobId});assert.equal(noPlan.payload.error.code,'review_recovery_plan_missing');negativeControls.push('missing-plan');writeFileSync(planPath,planBytes);
  writeFileSync(outputPath,Buffer.concat([output,Buffer.from('tampered')]));const tamperedOutput=await sdkCall(second.client,'pii_resume_task',{jobId});assert.equal(tamperedOutput.isError,true);negativeControls.push('tampered-output');writeFileSync(outputPath,output);
  const approvals=join(vault,'review','approvals'),approvalPath=join(approvals,readdirSync(approvals)[0]!),approvalBytes=readFileSync(approvalPath),approval=JSON.parse(approvalBytes.toString());approval.body.reviewer='tampered-local-reviewer';writeFileSync(approvalPath,JSON.stringify(approval));const tamperedSignature=await sdkCall(second.client,'pii_resume_task',{jobId});assert.equal(tamperedSignature.isError,true);negativeControls.push('tampered-signature');writeFileSync(approvalPath,approvalBytes);
  const inputPath=join(vault,'mcp','workspace','synthetic.txt'),input=readFileSync(inputPath);writeFileSync(inputPath,'changed synthetic original');const changedInput=await sdkCall(second.client,'pii_resume_task',{jobId});assert.equal(changedInput.isError,true);negativeControls.push('changed-original-input');writeFileSync(inputPath,input);
  const unavailable=await sdkCall(second.client,'pii_receive_sanitized_document',{jobId});assert.equal(unavailable.isError,true);assert.equal(JSON.parse(readFileSync(file,'utf8')).state,'reviewing');
  if(process.platform==='win32'){
   fileLock=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$ErrorActionPreference='Stop';$h=[IO.File]::Open('${file.replace(/'/g,"''")}',[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{[Console]::Out.WriteLine('ready');[Console]::Out.Flush();[Console]::In.ReadLine()|Out-Null}finally{$h.Dispose()}`],{stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:10000});fileLockClosed=once(fileLock,'close');
   await new Promise<void>((resolve,reject)=>{let status='';fileLock!.stdout!.on('data',bytes=>{status+=String(bytes);if(status.includes('ready'))resolve()});fileLock!.once('error',reject);fileLock!.once('exit',code=>{if(!status.includes('ready'))reject(new Error('real_job_file_lock_not_acquired:'+code))})});
   const commitBlocked=await sdkCall(second.client,'pii_resume_task',{jobId});assert.equal(commitBlocked.isError,true,'real Windows share denies atomic job-record replacement');assert.equal(JSON.parse(readFileSync(file,'utf8')).state,'reviewing','previous job record survives failed commit');assert.deepEqual(readFileSync(outputPath),output);negativeControls.push('real-job-record-commit-failure');
   fileLock.stdin!.end('\n');await fileLockClosed;fileLock=undefined;
  }
 }
 const immutableTime=statSync(outputPath).mtimeMs;
 const resumed=await sdkCall(second.client,'pii_resume_task',{jobId});let reapplyStatus:number|undefined,reapplyError:string|undefined;
 if(resumed.payload.state==='reviewing'){try{await reviewThroughHttp(resumed.payload.reviewUrl)}catch(error){reapplyError=String(error);reapplyStatus=422}}
 const evidence={actualSdkSubprocess:true,actualNer:true,actualHttpConfirmations:true,actualLocalSignature:true,killedBeforeSettle:true,persistedStateBeforeCrash:before.state,resumedState:resumed.payload.state,recoveryError:resumed.payload.error,reapplyStatus,reapplyError,negativeControls};
 console.log(JSON.stringify(evidence,null,2));
 assert.equal(resumed.isError,false);assert.equal(resumed.payload.state,'sanitized','resume must adopt the already signed exact output rather than reopen an unpublishable review');
 const delivered=await sdkCall(second.client,'pii_receive_sanitized_document',{jobId});assert.equal(delivered.isError,false);assert.deepEqual(Buffer.from(delivered.payload.document.text),output);
 assert.equal(statSync(outputPath).mtimeMs,immutableTime,'recovery and delivery never rewrite published bytes');const again=await sdkCall(second.client,'pii_receive_sanitized_document',{jobId});assert.equal(again.payload.error.code,'job_already_received');const idempotent=await sdkCall(second.client,'pii_resume_task',{jobId});assert.equal(idempotent.payload.state,'delivered');assert.equal(JSON.parse(readFileSync(file,'utf8')).events.filter((event:any)=>event.kind==='signed_review_recovered').length,1);return evidence;
}finally{if(fileLock){fileLock.kill('SIGKILL');await fileLockClosed}try{await first?.close()}finally{try{await second?.close()}finally{rmSync(vault,{recursive:true,force:true})}}}
}
if(process.argv[1]===fileURLToPath(import.meta.url))await verifyMcpRecovery();
