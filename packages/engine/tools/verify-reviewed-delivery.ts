import assert from 'node:assert/strict';import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,existsSync,readdirSync}from'node:fs';import{join,resolve}from'node:path';import{createHash}from'node:crypto';
import{Client}from'@modelcontextprotocol/sdk/client/index.js';import{StdioClientTransport}from'@modelcontextprotocol/sdk/client/stdio.js';
const workspaceRoot=resolve(import.meta.dirname,'../../../../施工门禁');const root=mkdtempSync(join(workspaceRoot,'production-mcp-ui-'));const vault=join(root,'vault'),workspace=join(vault,'mcp','workspace');mkdirSync(workspace,{recursive:true});writeFileSync(join(workspace,'synthetic.txt'),'申请人陈嘉言，联系电话13812345678。');
const client=new Client({name:'production-reviewed-delivery',version:'1'});const env=Object.fromEntries(Object.entries({...process.env,LCA_VAULT_ROOT:vault}).filter((entry):entry is[string,string]=>entry[1]!==undefined));
const transport=new StdioClientTransport({command:process.execPath,args:[resolve(import.meta.dirname,'../dist/mcp/stdio.js')],env,stderr:'pipe'});
const payload=(r:any)=>JSON.parse(r.content.find((c:any)=>c.type==='text').text);const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
try{
 await client.connect(transport);const start=await client.callTool({name:'pii_start_redaction_for_review',arguments:{matterId:'review-delivery'}});assert.notEqual(start.isError,true);const job=payload(start);
 const forged=await client.callTool({name:'pii_submit_reviewed_document',arguments:{jobId:job.jobId,roundId:1,sanitizedText:'unapproved',contentSha256:hash('unapproved')}});assert.equal(forged.isError,true);
 writeFileSync(join(workspaceRoot,'prod-mcp-ui-session.json'),JSON.stringify({root,vault,url:job.reviewUrl,jobId:job.jobId}));console.log(JSON.stringify({phase:'awaiting-local-browser-review',url:job.reviewUrl}));
 const deadline=Date.now()+300000;while(!existsSync(join(root,'ui-observed.flag'))){if(Date.now()>deadline)throw Error('browser_review_acceptance_timeout');await new Promise(r=>setTimeout(r,500));}
 const continued=await client.callTool({name:'pii_continue_review',arguments:{jobId:job.jobId}});assert.equal(payload(continued).state,'sanitized');
 const approved=readFileSync(join(vault,'matters','review-delivery','jobs',`${job.jobId}.sanitized.txt`),'utf8');
 const changed=approved+'changed';const bad=await client.callTool({name:'pii_submit_reviewed_document',arguments:{jobId:job.jobId,roundId:1,sanitizedText:changed,contentSha256:hash(changed)}});assert.equal(bad.isError,true);
 const accepted=await client.callTool({name:'pii_submit_reviewed_document',arguments:{jobId:job.jobId,roundId:1,sanitizedText:approved,contentSha256:hash(approved)}});assert.notEqual(accepted.isError,true);
 const received=await client.callTool({name:'pii_receive_sanitized_document',arguments:{jobId:job.jobId}});assert.notEqual(received.isError,true);const text=payload(received).document.text;assert.equal(text,approved);assert.ok(!text.includes('陈嘉言'));assert.ok(!text.includes('13812345678'));
 const dir=join(vault,'review','approvals'),path=join(dir,readdirSync(dir)[0]),original=readFileSync(path,'utf8'),tampered=JSON.parse(original);tampered.body.reviewer='altered';writeFileSync(path,JSON.stringify(tampered));
 const check=await client.callTool({name:'pii_check_delivery',arguments:{jobId:job.jobId}});assert.equal(check.isError,true);writeFileSync(path,original);
 console.log(JSON.stringify({actualBrowserWorkflow:true,actualSdkRoundtrip:true,unapprovedSubmissionBlocked:true,changedSubmissionBlocked:true,approvedBytesReceived:true,tamperedSignatureBlocked:true,productionRelease:false}));
}finally{await client.close();}
