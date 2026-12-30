import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync}from'node:child_process';
import{once}from'node:events';
import{mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync,watch,readdirSync}from'node:fs';
import{join}from'node:path';import{tmpdir}from'node:os';import{fileURLToPath}from'node:url';
import{sealLapx,unsealLapx}from'../src/compat/lapx.ts';import{CodeLedger}from'../src/ledger/ledger.ts';
const cli=fileURLToPath(new URL('../src/cli/lca.ts',import.meta.url));
const fixture=JSON.parse(readFileSync(new URL('fixtures/oldrepo-portable-sample.lapx',import.meta.url),'utf8'));
const original=unsealLapx(fixture,'synthetic-pass-тExperiment-01').state as any;
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function stop(c:ReturnType<typeof spawn>){if(c.exitCode===null&&c.signalCode===null&&!c.killed){c.kill('SIGKILL');await once(c,'exit')}}
function spawnCli(args:string[],vault:string,password='synthetic'){const c=spawn(process.execPath,[cli,'lapx',...args,'--password-stdin'],{env:{...process.env,LCA_VAULT_ROOT:vault},stdio:['pipe','pipe','pipe']});c.stdin!.end(password+'\n');return c}
async function outcome(c:ReturnType<typeof spawn>){let out='',err='';c.stdout!.on('data',v=>out+=v);c.stderr!.on('data',v=>err+=v);const[code,signal]=await once(c,'exit');return{code,signal,out,err}}

test('production LAPX import: actual CLI killed after staged ledger publication yields whole project or retryable absence',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-lapx-crash-'));let actualKills=0;
 try{
  for(let round=0;round<5;round++){
   const vault=join(dir,`vault-${round}`),matters=join(vault,'matters');mkdirSync(matters,{recursive:true});
   const state={...structuredClone(original),matter_id:'crash-project',padding:'x'.repeat(4000000)},input=join(dir,`in-${round}.lapx`);writeFileSync(input,JSON.stringify(sealLapx(state,'crash-project','synthetic')));
   let c:ReturnType<typeof spawn>|undefined;const inner:ReturnType<typeof watch>[]=[];
   const outer=watch(matters,()=>{for(const name of readdirSync(matters)){if(name.startsWith('.import-')){try{const w=watch(join(matters,name),()=>{if(c&&existsSync(join(matters,name,'code-table.json'))&&!c.killed){c.kill('SIGKILL');actualKills++}});inner.push(w)}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}}}});
   let result;
   try{c=spawnCli(['import','--in',input],vault);result=await outcome(c)}finally{outer.close();for(const w of inner)w.close();if(c)await stop(c)}
   const target=join(matters,'crash-project');
   if(!existsSync(target)){const retry=spawnCli(['import','--in',input],vault);const r=await outcome(retry);assert.equal(r.code,0,r.err)}
   assert.ok(existsSync(join(target,'code-table.json'))&&existsSync(join(target,'lapx-private.json')));CodeLedger.load(join(target,'code-table.json'));assert.deepEqual(JSON.parse(readFileSync(join(target,'lapx-private.json'),'utf8')),state);
   assert.ok(result!.code===0||result!.signal==='SIGKILL');
  }
  assert.ok(actualKills>0);console.log(JSON.stringify({importCrashRounds:5,actualImportKills:actualKills,halfProjects:0,retryFailures:0}));
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('production LAPX concurrent CLI imports produce one complete immutable project',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-lapx-race-')),vault=join(dir,'vault'),input=join(dir,'in.lapx');
 try{
  const state={...structuredClone(original),matter_id:'race-project'};writeFileSync(input,JSON.stringify(sealLapx(state,'race-project','synthetic')));
  const results=await Promise.all([outcome(spawnCli(['import','--in',input],vault)),outcome(spawnCli(['import','--in',input],vault))]);assert.equal(results.filter(r=>r.code===0).length,1);assert.ok(results.some(r=>r.code===1||r.code===4));
  const target=join(vault,'matters','race-project');CodeLedger.load(join(target,'code-table.json'));assert.deepEqual(JSON.parse(readFileSync(join(target,'lapx-private.json'),'utf8')),state);console.log(JSON.stringify({importProcesses:2,successfulImports:1,halfProjects:0}));
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('production LAPX concurrent export uses one locked ledger/private snapshot under real mutating writer',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-lapx-snapshot-')),vault=join(dir,'vault'),input=join(dir,'in.lapx');let worker:ReturnType<typeof spawn>|undefined;
 try{
  const state={...structuredClone(original),matter_id:'snapshot-project',generation:0,padding:'x'.repeat(500000)};writeFileSync(input,JSON.stringify(sealLapx(state,'snapshot-project','synthetic')));assert.equal((await outcome(spawnCli(['import','--in',input],vault))).code,0);
  const lockUrl=new URL('../src/ledger/matterlock.ts',import.meta.url).href,storageUrl=new URL('../src/storage.ts',import.meta.url).href;
  const script=`import{acquireMatterLock,releaseMatterLock,MatterBusyError}from ${JSON.stringify(lockUrl)};import{atomicWriteFileSync}from ${JSON.stringify(storageUrl)};import{readFileSync,existsSync}from'node:fs';import{join}from'node:path';const root=process.argv[1],dir=join(root,'matters','snapshot-project'),pause=ms=>new Promise(r=>setTimeout(r,ms));let busy=0,writes=0;console.log('ready');const until=Date.now()+30000;while(!existsSync(join(root,'stop'))&&Date.now()<until){let lock;try{lock=acquireMatterLock(root,'snapshot-project')}catch(e){if(!(e instanceof MatterBusyError))throw e;busy++;await pause(2);continue}try{const table=JSON.parse(readFileSync(join(dir,'code-table.json'),'utf8'));const state=JSON.parse(readFileSync(join(dir,'lapx-private.json'),'utf8'));state.generation=++writes;table.entries[0].display='Generation'+writes;atomicWriteFileSync(join(dir,'code-table.json'),JSON.stringify(table));await pause(4);atomicWriteFileSync(join(dir,'lapx-private.json'),JSON.stringify(state))}finally{releaseMatterLock(lock)}await pause(12)}console.log(JSON.stringify({busy,writes}));`;
  worker=spawn(process.execPath,['--input-type=module','-e',script,vault],{stdio:['ignore','pipe','pipe']});let workerText='',workerError='';worker.stdout!.on('data',v=>workerText+=v);worker.stderr!.on('data',v=>workerError+=v);await once(worker.stdout!,'data');
  let exports=0;
  for(let attempt=0;attempt<8&&exports<3;attempt++){
   const output=join(dir,`export-${attempt}.lapx`),r=await outcome(spawnCli(['export','--matter','snapshot-project','--out',output],vault));
   if(r.code===4){assert.equal(existsSync(output),false);continue}assert.equal(r.code,0,r.err);
   const back=unsealLapx(JSON.parse(readFileSync(output,'utf8')),'synthetic').state as any;assert.equal(back.lca_portable.codeTable.entries[0].display,'Generation'+back.generation);exports++;
  }
  assert.ok(exports>=1);writeFileSync(join(vault,'stop'),'stop');const code=worker.exitCode!==null?worker.exitCode:worker.signalCode!==null?null:(await once(worker,'exit'))[0];assert.equal(code,0,workerError);const stats=JSON.parse(workerText.trim().split('\n').at(-1)!);assert.ok(stats.writes>0);assert.ok(stats.busy>0);console.log(JSON.stringify({successfulExports:exports,concurrentWriterUpdates:stats.writes,writerBusyWhileExport:stats.busy,inconsistentSnapshots:0}));
 }finally{if(worker)await stop(worker);rmSync(dir,{recursive:true,force:true})}
});

test('production LAPX refuses authenticated outer/inner matter mismatch even with matching --matter override',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-lapx-identity-')),vault=join(dir,'vault'),input=join(dir,'in.lapx');
 try{
  const state={...structuredClone(original),matter_id:'inner-project'};writeFileSync(input,JSON.stringify(sealLapx(state,'outer-project','synthetic')));
  const result=await outcome(spawnCli(['import','--in',input,'--matter','inner-project'],vault));
  assert.notEqual(result.code,0,'must refuse conflicting authenticated envelope and state identities');assert.match(result.err,/portable_project_matter_mismatch/);
  assert.equal(existsSync(join(vault,'matters','inner-project')),false);assert.equal(existsSync(join(vault,'matters','outer-project')),false);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
