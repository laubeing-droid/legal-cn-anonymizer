// Negative admission fixtures only. No fixture here represents human review.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {createEngine} from '../src/engine.ts';
import {createMcpCore} from '../src/mcp/tools.ts';
import {saveJobRecord,MCP_JOB_SCHEMA,type McpJobRecord} from '../src/mcp/jobs.ts';
import type {VerifyReport} from '../src/verify/verify.ts';
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');

test('MCP legacy delivery: actual cached old wrong-pass reports cannot bypass current utility or receive',async()=>{
 mkdirSync(resolve('施工门禁'),{recursive:true});
 const root=mkdtempSync(resolve('施工门禁/mcp-legacy-delivery-')),vault=join(root,'vault'),core=createMcpCore({vaultRoot:vault,ner:false}),fixtures=JSON.parse(readFileSync(new URL('./fixtures/legacy-utility-approvals.json',import.meta.url),'utf8')).fixtures;
 const store=(index:number,input:string,output:string,verify:VerifyReport)=>{
  const matterId='synthetic-legacy',jobId=`job_legacy_${index}`,sanitizedFile=`matters/${matterId}/jobs/${jobId}.sanitized.txt`;mkdirSync(join(vault,'mcp/workspace'),{recursive:true});writeFileSync(join(vault,`mcp/workspace/input-${index}.txt`),input);mkdirSync(join(vault,'matters',matterId,'jobs'),{recursive:true});writeFileSync(join(vault,...sanitizedFile.split('/')),output);
  const record:McpJobRecord={schemaVersion:MCP_JOB_SCHEMA,jobId,matterId,mode:'full',state:'sanitized',round:1,docRef:`doc_${sha(input).slice(0,16)}`,docSha256:sha(input),categoryFilter:null,counts:null,byCategory:null,verify,maskRenderings:null,outputSha256:sha(output),sanitizedFile,restoredFile:null,restoredCount:null,leftoverCount:null,receivedRound:null,submittedRound:null,reviewPath:false,reviewUrl:null,events:[],createdAt:'',updatedAt:''};saveJobRecord(vault,record);return record;
 };
 const call=async(name:string,jobId:string)=>{const result=await core.callTool(name,{jobId});return{result,payload:JSON.parse(result.content[0]!.text)};};
 try{
  for(const [index,row]of fixtures.entries()){assert.equal(row.syntheticTestOnly,true);assert.equal(row.noHumanReviewClaim,true);assert.equal(row.verification.status,'pass');const record=store(index,row.input,row.output,row.verification),check=await call('pii_check_delivery',record.jobId);assert.equal(check.payload.status,'blocked');assert.equal(check.payload.gates.utility,'fail');const receive=await call('pii_receive_sanitized_document',record.jobId);assert.equal(receive.result.isError,true);assert.equal(receive.payload.error.code,'delivery_blocked');}
  const engine=createEngine({ner:false});try{const input='合同金额100.25元，签订日期2024年5月6日。',actual=await engine.scrubText(input),record=store(3,input,actual.text,actual.receipt.verify);writeFileSync(join(vault,'matters',record.matterId,'jobs',`${record.jobId}.receipt.json`),JSON.stringify(actual.receipt));assert.equal(actual.receipt.ner.available,false);const check=await call('pii_check_delivery',record.jobId);assert.equal(check.payload.status,'blocked');assert.equal(check.payload.gates.automaticQualification,'fail');const receive=await call('pii_receive_sanitized_document',record.jobId);assert.equal(receive.payload.error.code,'delivery_blocked');}finally{await engine.dispose();}
 }finally{await core.close();}
});
