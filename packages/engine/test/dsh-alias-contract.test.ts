import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMcpCore} from '../src/mcp/tools.ts';
import {VaultMap} from '../src/compat/vaultmap.ts';

test('DSH real review preallocation keeps phone aliases and avoids existing literal token collisions',async()=>{
 const vault=mkdtempSync(join(tmpdir(),'lca-dsh-alias-'));mkdirSync(join(vault,'mcp/workspace'),{recursive:true});
 writeFileSync(join(vault,'mcp/workspace/synthetic.txt'),'原文占位 EMAIL_1；联系电话13812345678；联系邮箱synthetic.person@example.com；金额100.25元。');
 const core=createMcpCore({vaultRoot:vault,ner:false,legacyTokenPolicy:'balanced'});
 try{const response=await core.callTool('pii_start_redaction_for_review',{matterId:'dsh-alias',mode:'alias'});assert.ok(!response.isError,'real review start must succeed');const started=JSON.parse(response.content[0].text),state=await(await fetch(started.reviewUrl+'/api/state')).json();
  assert.ok(state.codeTable.some((row:any)=>row.code==='PHONE_1'),'phone must receive the legacy PHONE token');
  assert.ok(state.codeTable.some((row:any)=>row.code==='EMAIL_2'),'literal EMAIL_1 must not collide with a generated alias');
  assert.ok(!state.codeTable.some((row:any)=>row.code==='EMAIL_1'),'existing literal token remains reserved');
 }finally{await core.close();}
});

test('DSH v1 map generation skips reserved tokens and remains reversible',()=>{
 const map=new VaultMap('balanced',['EMAIL_1','PHONE_1']);const pairs=map.assign([{surface:'synthetic.person@example.com',category:'contact',kind:'email'},{surface:'13812345678',category:'contact',kind:'cn-mobile'}]);
 assert.ok(Object.values(pairs).includes('EMAIL_2')&&Object.values(pairs).includes('PHONE_2'));
 const original='synthetic.person@example.com 13812345678',masked=map.apply(original,pairs);assert.ok(map.rehydrateText(masked)===original,'v1 map reversibility must hold');
});
