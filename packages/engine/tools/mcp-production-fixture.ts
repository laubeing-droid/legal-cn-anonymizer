import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {fileURLToPath} from 'node:url';

/** Actual official SDK subprocess; no model, transport or approval substitutes. */
export async function connectProductionMcp(vaultRoot:string,ner=true){
 const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../src/mcp/stdio.ts',import.meta.url)),...(!ner?['--no-ner']:[])],env:{...Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined)),LCA_VAULT_ROOT:vaultRoot},stderr:'pipe'});
 const client=new Client({name:'synthetic-production-acceptance',version:'1.0.0'});let stderr='';transport.stderr?.on('data',chunk=>{stderr=(stderr+String(chunk)).slice(-4000)});
 try{await client.connect(transport)}catch(error){await transport.close();throw error}
 let resolveClosed!:()=>void;const exited=new Promise<void>(resolve=>{resolveClosed=resolve}),previousClose=transport.onclose;
 transport.onclose=()=>{previousClose?.();resolveClosed()};
 return{client,transport,stderr:()=>stderr,async close(){await client.close();await transport.close();let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([exited,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('production_mcp_child_did_not_exit')),5000);})]);}finally{if(timer)clearTimeout(timer)}}};
}

export async function sdkCall(client:Client,name:string,args:Record<string,unknown>={}){
 const result=await client.callTool({name,arguments:args});const text=(result.content as {type:string;text:string}[])[0]!.text;
 return{isError:result.isError===true,payload:JSON.parse(text),text};
}

/** Synthetic operator drives the real local HTTP review and its real signing. */
export async function reviewThroughHttp(url:string,signal?:AbortSignal){
 const state=await(await fetch(url+'/api/state',{signal})).json() as {mode:string;spans:{index:number;status:string;action:string}[]};
 const post=(route:string,body:unknown)=>fetch(url+route,{method:'POST',headers:{'content-type':'application/json','x-lca-review':'1'},body:JSON.stringify(body),signal});
 if(state.mode==='alias')for(const span of state.spans.filter(span=>span.status==='active'&&span.action!=='keep'&&span.action!=='code')){const response=await post('/api/decision',{op:'annotate',index:span.index,action:'code'});await response.arrayBuffer();assert.equal(response.status,200,'actual operator chooses reversible alias for review candidate');}
 for(const span of state.spans.filter(span=>span.status==='active')){const response=await post('/api/decision',{op:'confirm',index:span.index});await response.arrayBuffer();assert.equal(response.status,200,'actual HTTP confirmation accepted');}
 const response=await post('/api/apply',{}),result=await response.json() as any;
 assert.equal(response.status,200,`actual local apply failed: ${result.error??'unknown'}`);assert.equal(result.ner.available,true,'positive path uses actual available NER');assert.equal(result.verify.status,'pass');
 return result;
}
