// Usage: taskset -c 3,4 node snapshot.mjs OLD_KIT ENGINE_TEST_FIXTURE OUTPUT NEW_KIT
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
const [kit,fixture,out]=process.argv.slice(2,5).map(v=>resolve(v));
const file=f=>readFileSync(f,'utf8');
const json=f=>JSON.parse(file(f));
const clock=()=>Number(process.hrtime.bigint()/1000n);
function check(ok,code){if(!ok)throw Error(code)}
const dist=join(kit,'app/dist');
const load=f=>import(pathToFileURL(join(dist,f)));
const {acquireMatterLock,releaseMatterLock,MatterBusyError}=await load('ledger/matterlock.js');
const {sealLapx,unsealLapx}=await load('compat/lapx.js');
const {atomicWriteFileSync}=await load('storage.js');
const state=unsealLapx(json(fixture),'synthetic-pass-тExperiment-01').state;
const matter='snapshot-trial', pass=randomBytes(20).toString('hex');
mkdirSync(out,{mode:0o700});
const temp=mkdtempSync(join(out,'private-'));
const candidate=resolve(process.argv[5]);
const report={node:process.version,host:process.platform,
 baseline:json(join(kit,'PORTABLE.json')).sourceRevision,
 current:json(join(candidate,'PORTABLE.json')).sourceRevision,rows:[]};
async function trial(base,variant){
 const dir=join(temp,variant),vault=join(dir,'vault'),project=join(vault,'matters',matter);
 const ledgerFile=join(project,'code-table.json'),privateFile=join(project,'lapx-private.json');
 mkdirSync(dir);
 const input=join(dir,'in.lapx');
 writeFileSync(input,JSON.stringify(sealLapx({...structuredClone(state),matter_id:matter,generation:0,padding:'x'.repeat(500000)},matter,pass)));
 let generation=0;
 for(const [seq,delay] of [null,22,38,52,330,0].entries()){
   const sync=join(dir,String(seq));mkdirSync(sync);
   const resultFile=join(sync,'out.lapx');
   const args=seq===0?['import','--in',input]:['export','--matter',matter,'--out',resultFile];
   const proc=spawn(process.execPath,['--import',new URL('./barrier.mjs',import.meta.url).href,join(base,'app/dist/cli/lca.js'),'lapx',...args,'--password-stdin'],
    {env:{...process.env,LCA_VAULT_ROOT:vault,LCA_BARRIER:sync,LCA_RELEASE_CHANNEL:join(kit,'models')},stdio:['pipe','ignore','ignore']});
   proc.stdin.end(pass+'\n');
   const exited=once(proc,'exit');
   const flag=name=>writeFileSync(join(sync,name),'',{flag:'wx'});
   const read=async name=>{
     const start=clock();
     while(true){
       try{return json(join(sync,name))}catch(e){if(!(e instanceof SyntaxError || e.code==='ENOENT'))throw e;}
       check(clock()-start<15e6&&proc.exitCode===null,'barrier_'+name);
       await wait(1);
     }
   };
   let owner;
   const row={variant,phase:seq===0?'import':delay===0?'retry':delay>150?'extended':'brief',delayMs:delay};
   try{
     const {timeoutMs}=await read('ready');row.timeoutMs=timeoutMs;
     check(timeoutMs===(variant==='current'&&seq?150:0),'wrong_timeout');
     let pending;
     if(delay>0){
       owner=acquireMatterLock(vault,matter);
       const table=json(ledgerFile);
       pending=json(privateFile);
       generation++;
       table.entries[0].display='Generation'+generation;
       atomicWriteFileSync(ledgerFile,JSON.stringify(table));
       check(json(privateFile).generation===generation-1,'writer_not_split');
       pending.generation=generation;
     }
     const armed=clock();flag('armed');
     const attempt=await read('attempt');
     check(attempt>=armed,'before_armed');
     if(delay>0){
       await wait(delay);
       atomicWriteFileSync(privateFile,JSON.stringify(pending));
       row.contendedMs=(clock()-attempt)/1000;
       releaseMatterLock(owner);owner=undefined;
     }
     const {locked,waitMicros}=await read('result');
     row.waitMs=waitMicros/1000;
     if(locked){
       let other;
       try{other=acquireMatterLock(vault,matter)}catch(e){if(!(e instanceof MatterBusyError))throw e;row.writerRefused=true;}
       if(other)releaseMatterLock(other);
       flag('verified');
       check(row.writerRefused,'opposing_writer_entered');
     }
     if (delay > 0) check(locked === (variant==='current' && delay<150),'wrong_lock_result');
     else check(locked,'uncontended_busy');
     const [code,signal]=await exited;row.code=code;
     check(!signal && code===(locked?0:4),'unexpected_exit');
     if(seq){
       row.published=existsSync(resultFile);
       check(row.published===locked,'wrong_publication');
       if(row.published){
         const snapshot=unsealLapx(json(resultFile),pass).state;
         const table=snapshot.lca_portable.codeTable;
         row.tableMatches=isDeepStrictEqual(table,json(ledgerFile));
         row.sameGeneration=snapshot.generation===generation&&table.entries[0].display==='Generation'+snapshot.generation;
         row.privateMatches=snapshot.padding===json(privateFile).padding&&snapshot.matter_id===matter;
         check(row.sameGeneration&&row.privateMatches&&row.tableMatches,'mixed_snapshot');
       }
     }
     const probe=acquireMatterLock(vault,matter);releaseMatterLock(probe);row.lockReleased=true;
     report.rows.push(row);
     console.log(JSON.stringify(row));
   }finally{
     if(owner)releaseMatterLock(owner);
     if(proc.exitCode===null&&proc.signalCode===null){proc.kill('SIGKILL');await exited;}
   }
 }
}
try{
 await trial(kit,'baseline');
 await trial(candidate,'current');
 report.finished=true;
}finally{
 rmSync(temp,{recursive:true,force:true});
 writeFileSync(join(out,'result.json'),JSON.stringify(report,null,2)+'\n');
}
