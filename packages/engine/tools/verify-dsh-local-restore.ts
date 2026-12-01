import assert from 'node:assert/strict';
import{mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync}from'node:fs';
import{join,resolve}from'node:path';
import{pathToFileURL}from'node:url';
import{request}from'node:http';
const {createLocalAnonymizerService}=await import(pathToFileURL(resolve(import.meta.dirname,'../dist/compat/dsh-service.js')).href);
const root=mkdtempSync(resolve('施工门禁/dsh-local-restore-')),vault=join(root,'vault');mkdirSync(vault);
const mapHandle='dsh-test-01.map.json',path=join(vault,mapHandle),original=JSON.stringify({vaultengine_map_version:1,policy:'balanced',tokens:{PHONE_1:{surface:'13812345678',category:'contact',kind:'cn-mobile',count:1,aliases:[]}}});writeFileSync(path,original);
assert.throws(()=>createLocalAnonymizerService({vaultDir:''}),{message:'vault_not_configured'});
const service=createLocalAnonymizerService({vaultDir:vault});let checks=0;
const status=(url:string,headers:Record<string,string>)=>new Promise<number>((resolve,reject)=>{const req=request(url,{headers},res=>{res.resume();res.once('end',()=>resolve(res.statusCode!));});req.once('error',reject);req.end();});
try{
 await assert.rejects(service.rehydrate({text:'PHONE_1',mapHandle:'../private-original-13912345678.map.json'}),{message:'map_handle_invalid'});checks++;
 const result=await service.rehydrate({text:'联系 PHONE_1。',mapHandle});assert.equal(result.status,'done');assert.equal(result.exitCode,0);assert.equal('restoredText'in result,false);assert.equal(JSON.stringify(result).includes('13812345678'),false);checks++;
 const response=await fetch(result.restoreUrl);assert.equal(response.status,200);assert.ok(response.headers.get('content-type')?.startsWith('text/plain'));assert.equal(await response.text(),'联系 13812345678。');checks++;
 assert.equal(await status(result.restoreUrl,{host:'example.invalid'}),403);checks++;
 assert.equal(await status(result.restoreUrl,{origin:'https://example.invalid'}),403);checks++;
 assert.equal(await status(result.restoreUrl,{'sec-fetch-site':'cross-site'}),403);checks++;
 const partial=await service.rehydrate({text:'PHONE_1 与 PHONE_999',mapHandle});assert.equal(partial.status,'partial');assert.equal(partial.exitCode,6);assert.equal(partial.leftoverCount,1);assert.equal(JSON.stringify(partial).includes('13812345678'),false);checks++;
 const structured=await service.rehydrate({text:JSON.stringify({items:['PHONE_1',{amount:100.25}],active:true}),mapHandle});const data=await(await fetch(structured.restoreUrl)).json();assert.equal(data.items[0],'13812345678');assert.equal(data.items[1].amount,100.25);assert.equal(data.active,true);checks++;
 assert.equal(readFileSync(path,'utf8'),original);checks++;
 writeFileSync(join(vault,'dsh-test-02.map.json'),'{}');await assert.rejects(service.rehydrate({text:'PHONE_1',mapHandle:'dsh-test-02.map.json'}),{message:'map_unavailable'});checks++;
 await service.close();await assert.rejects(service.scrub({text:'unused'}),{message:'service_closed'});assert.equal(existsSync(join(vault,'mcp','workspace')),false);checks++;
 console.log(JSON.stringify({actualCompiledService:true,actualLegacyV1Map:true,actualPrivateLocalHttpView:true,rawRestorationNotInToolPayload:true,sourceMapUnchanged:true,invalidMapRefused:true,hostOriginAndCrossSiteRejected:true,cleanClose:true,checks,neuralInference:false,productionRelease:false}));
}finally{await service.close();}
