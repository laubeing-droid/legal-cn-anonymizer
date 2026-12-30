// Actual compiled package / SDK child-process acceptance. Synthetic input only.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createLocalAnonymizerService } from '../dist/index.js';
const root = mkdtempSync(join(tmpdir(),'lca-prod-egress-'));
const material = '申请人陈嘉言，联系电话13812345678。';
let checks=0;
try {
 const out=join(root,'result.txt');
 const child=spawnSync(process.execPath,['dist/cli/lca.js','scrub','--no-ner','--out',out],{input:material,encoding:'utf8',env:{...process.env,LCA_VAULT_ROOT:join(root,'cli')},timeout:120000});
 assert.notEqual(child.status,0);assert.equal(child.stdout,'');assert.equal(existsSync(out),false);checks+=3;
 for(const disabled of [true,false]) {
  const vault=join(root,disabled?'disabled':'full'); const workspace=join(vault,'mcp','workspace');mkdirSync(workspace,{recursive:true});writeFileSync(join(workspace,'synthetic.txt'),material);
  const client=new Client({name:'production-egress-acceptance',version:'1'});
  const env=Object.fromEntries(Object.entries({...process.env,LCA_VAULT_ROOT:vault}).filter((entry):entry is [string,string]=>entry[1]!==undefined));
  const transport=new StdioClientTransport({command:process.execPath,args:[resolve('dist/mcp/stdio.js'),...(disabled?['--no-ner']:[])],env,stderr:'pipe'});
  try {
   await client.connect(transport);
   const start=await client.callTool({name:'pii_start_redaction',arguments:{matterId:'production-egress'}});
   const content=start.content as Array<{type:string;text?:string}>;const payload=JSON.parse(content.find(c=>c.type==='text')!.text!);
   assert.equal(payload.state,'blocked');assert.equal(payload.deliveryAvailable,false);assert.equal(JSON.stringify(start).includes(material),false);
   const received=await client.callTool({name:'pii_receive_sanitized_document',arguments:{jobId:payload.jobId}});
   assert.equal(received.isError,true);assert.equal(JSON.stringify(received).includes(material),false);checks+=5;
  } finally {await client.close();}
 }
 const vault=join(root,'dsh');const service=createLocalAnonymizerService({vaultDir:vault});
 await assert.rejects(()=>service.scrub({text:material}),/delivery_(blocked|review_required)/);
 assert.equal(readdirSync(vault).some(name=>name.endsWith('.map.json')),false);checks+=2;
 console.log(JSON.stringify({acceptance:'compiled-cli-sdk-dsh-egress',checks,failed:0,claim:'failure and unreviewed output containment only; production readiness is not established'}));
} finally {rmSync(root,{recursive:true,force:true});}
