import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,cpSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {Script} from 'node:vm';

const workspace=resolve(import.meta.dirname,'../../../..'),repo=join(workspace,'legal-cn-anonymizer'),bundle=join(repo,'dsh-bundle'),root=mkdtempSync(join(workspace,'施工门禁/dsh-bundle-host-')),vault=join(root,'vault');
const hostRoot=process.env.LCA_DSH_HOST_ROOT??resolve(workspace,'../juscite工作区/juscite'),hostDist=join(hostRoot,'runtime/dist');
let checks=0;const checked=(condition:unknown,name:string)=>{assert.ok(condition,name);checks++;};
const digest=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex');
const generated=['index.js','client/client.js'].map(path=>join(bundle,path)),before=generated.map(digest),build=spawnSync(process.execPath,[join(repo,'packages/engine/tools/build-dsh-bundle.ts')],{cwd:workspace,windowsHide:true,encoding:'utf8',timeout:30000});
checked(build.status===0,'actual bundle compiler exits zero');assert.deepEqual(generated.map(digest),before);checks++;new Script(readFileSync(generated[1]!,'utf8'));checks++;
const {createAnonymizerService}=await import(pathToFileURL(join(bundle,'index.js')).href);
for(const mode of ['unconfigured','missing','broken'] as const){
 const configured=join(root,mode);mkdirSync(configured);if(mode==='broken'){mkdirSync(join(configured,'packages/engine/dist'),{recursive:true});writeFileSync(join(configured,'packages/engine/dist/index.js'),'export const invalid = ;');}
 const service=createAnonymizerService(mode==='unconfigured'?{anonymizerRoot:''}:{anonymizerRoot:configured,vaultDir:join(root,'unused-vault')});
 try{let code='';try{await service.scrub({text:'Synthetic'});}catch(error){code=(error as Error).message;}
  checked(code===({unconfigured:'anonymizer_root_not_configured',missing:'anonymizer_engine_dist_missing',broken:'anonymizer_engine_import_failed'}[mode]),`actual ${mode} dist fails with a closed code`);checked(!JSON.stringify(service.status()).includes(configured),'status does not expose configured filesystem paths');
 }finally{await service.close();}
}
const {openStore}=await import(pathToFileURL(join(hostDist,'store/db.js')).href),{EventBus}=await import(pathToFileURL(join(hostDist,'server/events.js')).href),{ApprovalGate}=await import(pathToFileURL(join(hostDist,'server/approval-gate.js')).href),{UserInputGate}=await import(pathToFileURL(join(hostDist,'server/user-input-gate.js')).href),{DshPluginHost}=await import(pathToFileURL(join(hostDist,'host/dsh/host.js')).href);
const data=join(root,'host-data'),source=join(root,'bundle');cpSync(bundle,source,{recursive:true});const store=openStore(data),bus=new EventBus(store);store.createThread({id:'thread_synthetic',title:'Synthetic',status:'idle',mode:'agent'});store.createTurn({id:'turn_synthetic',thread_id:'thread_synthetic',status:'running'});
const host=new DshPluginHost({dataDir:data,store,bus,gate:new ApprovalGate(store,bus,{timeoutMs:5000}),userInputGate:new UserInputGate(),approvalPolicy:'auto'});let restoreUrl='';
try{
 const reports=await host.mountPackage(source,{config:{anonymizerRoot:repo,vaultDir:vault,policy:'balanced'}});checked(reports[0]?.status==='started','actual current Juscite host mounts the generated four-piece bundle');
 const tools=host.moduleHost().toolsOf('juscite.bridge.legal-cn-anonymizer');assert.deepEqual(tools.map((tool:{name:string})=>tool.name).sort(),['pii_rehydrate_text','pii_scrub_text']);checks++;
 const routes=host.connectionFetchRoutesList();assert.deepEqual(routes.map((route:{path:string})=>route.path).sort(),['/api/legal-cn-anonymizer/rehydrate','/api/legal-cn-anonymizer/scrub','/api/legal-cn-anonymizer/state']);checks++;
 checked(host.clientBundles().length===1,'actual host exports one generated client entry');
 const scope={threadId:'thread_synthetic',turnId:'turn_synthetic',mode:'agent',callId:'synthetic_call'},scrub=tools.find((tool:{name:string})=>tool.name==='pii_scrub_text'),rehydrate=tools.find((tool:{name:string})=>tool.name==='pii_rehydrate_text');
 let bothRejected=false;try{await scrub.run({text:'Synthetic',jobId:'job_synthetic'},scope);}catch(error){bothRejected=(error as Error).message.includes('scrub_text_or_job_required');}checked(bothRejected,'actual registered scrub rejects ambiguous text plus jobId without inference');
 const state=host.connectionFetchResolve('/api/legal-cn-anonymizer/state'),stateResponse=await state.fetch(new Request('http://127.0.0.1/api/legal-cn-anonymizer/state'));const status=await stateResponse.json();checked(status.ok===true&&status.engine==='local'&&!('engineEntry'in status)&&!('launcher'in status),'actual registered state handler exposes no engine path/alternate launcher');
 const route=host.connectionFetchResolve('/api/legal-cn-anonymizer/rehydrate'),invalid=await route.fetch(new Request('http://127.0.0.1/api/legal-cn-anonymizer/rehydrate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:'PHONE_1',mapHandle:'../SYNTHETIC-PATH-MARKER.map.json'})}));const invalidBody=await invalid.json();checked(invalid.status===400&&invalidBody.error==='map_handle_invalid'&&!JSON.stringify(invalidBody).includes('SYNTHETIC-PATH-MARKER'),'actual host registered handler refuses invalid paths without echo');
 const foreign=await route.fetch(new Request('http://127.0.0.1/api/legal-cn-anonymizer/rehydrate',{method:'POST',headers:{origin:'https://example.invalid'},body:'{}'}));checked(foreign.status===403,'actual registered handler refuses foreign origin');
 // An absent map initializes the actual configured engine/vault without neural inference.
 const absent=await route.fetch(new Request('http://127.0.0.1/api/legal-cn-anonymizer/rehydrate',{method:'POST',body:JSON.stringify({text:'PHONE_1',mapHandle:'synthetic.map.json'})}));checked(absent.status===404,'actual local service reports missing private map');
 let resumed=false;try{await scrub.run({jobId:'job_SYNTHETIC_UNRECOGNIZED_MARKER'},scope);}catch(error){resumed=(error as Error).message==='job_not_found';}checked(resumed,'actual registered tool forwards jobId into persistent lookup without reflecting the requested id');
 const map=join(vault,'synthetic.map.json'),originalMap=JSON.stringify({vaultengine_map_version:1,policy:'balanced',tokens:{PHONE_1:{surface:'13812345678',category:'contact',kind:'cn-mobile',count:1,aliases:[]}}});writeFileSync(map,originalMap);
 const restored=await rehydrate.run({text:'联系 PHONE_1。',mapHandle:'synthetic.map.json'},scope);checked(restored.status==='done'&&restored.exitCode===0&&!('restoredText'in restored)&&!JSON.stringify(restored).includes('13812345678'),'actual registered tool returns only the local restoration URL/counts');restoreUrl=restored.restoreUrl;
 const response=await fetch(restoreUrl);checked(response.status===200&&(await response.text()).includes('13812345678'),'actual token-protected local HTTP viewer contains the synthetic restoration');checked(readFileSync(map,'utf8')===originalMap,'actual legacy mapping input remains unchanged');
 host.disposeAll();checked(host.connectionFetchRoutesList().length===0&&host.clientBundles().length===0,'actual host unmount removes fetch and client registrations');let portClosed=false;
 for(let attempt=0;attempt<50&&!portClosed;attempt++){try{await fetch(restoreUrl,{signal:AbortSignal.timeout(200)});await new Promise(resolve=>setTimeout(resolve,20));}catch{portClosed=true;}}
 checked(portClosed,'local restoration listener actually disappears after the synchronous host invokes the async disposer');
 const retired=await route.fetch(new Request('http://127.0.0.1/api/legal-cn-anonymizer/rehydrate',{method:'POST',body:JSON.stringify({text:'PHONE_1',mapHandle:'synthetic.map.json'})}));checked(retired.status===503,'retired handler cannot restart the service');
 const evidence={checks,actualJusciteHost:true,actualGeneratedBundle:true,actualTwoTools:true,actualThreeFetchHandlers:true,actualClientManifestRegistration:true,actualPrivateRestoreViewer:true,rawRestorationNotInToolPayload:true,deterministicBuild:true,distFailureClosed:true,asyncDisposerInvoked:true,hostAwaitedDisposer:false,actualListenerClosed:true,neuralInference:false,actualBrowserClientUi:false,signedScrubPath:'NOT_RUN: root will perform actual primary NER and in-app browser signing',productionRelease:false,root};writeFileSync(join(root,'evidence.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
}finally{host.disposeAll();}
