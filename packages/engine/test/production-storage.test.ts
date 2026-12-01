import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { atomicWriteFileSync } from '../src/storage.ts';
import { acquireMatterLock, releaseMatterLock, matterLockPath, MatterBusyError } from '../src/ledger/matterlock.ts';
import { writeInstallRecord, commitStagedRelease, commitStagedReleases, latestInstalledTag, releaseDir, verifyInstalledRelease } from '../src/dist/vault.ts';
import { installOfflineBundle, packOfflineBundle } from '../src/dist/offline.ts';
import AdmZip from 'adm-zip';
const lockUrl=new URL('../src/ledger/matterlock.ts',import.meta.url).href;
const storageUrl=new URL('../src/storage.ts',import.meta.url).href;
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function ready(child:ReturnType<typeof spawn>):Promise<void>{await Promise.race([once(child.stdout!,'data'),once(child,'exit').then(()=>{throw new Error('child_exited_before_ready')}),pause(15000).then(()=>{throw new Error('child_ready_timeout')})]);}
async function stop(child:ReturnType<typeof spawn>){if(child.exitCode===null && child.signalCode===null && !child.killed){child.kill('SIGKILL');await once(child,'exit');}}

test('production lock: actual process exclusion survives empty diagnostic JSON and forced holder death',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-lock-'));let child:ReturnType<typeof spawn>|undefined;
 try{
  child=spawn(process.execPath,['--input-type=module','-e',`import {acquireMatterLock,matterLockPath} from ${JSON.stringify(lockUrl)};import {writeFileSync} from 'node:fs';acquireMatterLock(process.argv[1],'m');writeFileSync(matterLockPath(process.argv[1],'m'),'');console.log('held');setInterval(()=>{},1000);`,dir],{windowsHide:true,stdio:['ignore','pipe','pipe']});await ready(child);
  assert.throws(()=>acquireMatterLock(dir,'m'),MatterBusyError);
  await stop(child); const path=acquireMatterLock(dir,'m');releaseMatterLock(path);
  assert.equal(existsSync(path),false);
 }finally{if(child)await stop(child);rmSync(dir,{recursive:true,force:true});}
});

test('production lock: eight real processes serialize writes under shared contention',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-race-')),vault=join(dir,'vault'); const children:ReturnType<typeof spawn>[]=[];
 try{
  const script=`import{acquireMatterLock,releaseMatterLock,MatterBusyError}from ${JSON.stringify(lockUrl)};import{openSync,closeSync,unlinkSync,appendFileSync}from'node:fs';import{join}from'node:path';const dir=process.argv[1],vault=process.argv[2];for(let i=0;i<15;){let p;try{p=acquireMatterLock(vault,'m')}catch(e){if(!(e instanceof MatterBusyError))throw e;await new Promise(r=>setTimeout(r,2));continue}try{const f=openSync(join(dir,'active'),'wx');appendFileSync(join(dir,'entries'),'1\\n');await new Promise(r=>setTimeout(r,2));closeSync(f);unlinkSync(join(dir,'active'));i++}finally{releaseMatterLock(p)}}`;
  for(let i=0;i<8;i++)children.push(spawn(process.execPath,['--input-type=module','-e',script,dir,vault],{windowsHide:true,stdio:['ignore','pipe','pipe']}));
  const codes=await Promise.all(children.map(async c=>{let error='';c.stderr!.on('data',v=>error+=v);const [code]=await once(c,'exit');assert.equal(code,0,error);return code}));
  assert.equal(codes.length,8);assert.equal(readFileSync(join(dir,'entries'),'utf8').trim().split('\n').length,120); console.log(JSON.stringify({processes:children.length,serializedWrites:120}));
 }finally{for(const child of children)await stop(child);rmSync(dir,{recursive:true,force:true});}
});

test('production atomic persistence: readers never see partial state and actual Windows sharing denial preserves old file',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-write-')),path=join(dir,'state.json');let writer:ReturnType<typeof spawn>|undefined,locker:ReturnType<typeof spawn>|undefined;
 try{
  atomicWriteFileSync(path,JSON.stringify({revision:-1,data:'a'.repeat(250000)}));
  writer=spawn(process.execPath,['--input-type=module','-e',`import{atomicWriteFileSync}from ${JSON.stringify(storageUrl)};console.log('ready');for(let i=0;;i++)atomicWriteFileSync(process.argv[1],JSON.stringify({revision:i,data:'b'.repeat(250000)}));`,path],{windowsHide:true,stdio:['ignore','pipe','pipe']});await ready(writer);
  for(let i=0;i<60;i++){const value=JSON.parse(readFileSync(path,'utf8'));assert.equal(value.data.length,250000);await pause(2)}
  await stop(writer);const intact=readFileSync(path,'utf8');assert.equal(JSON.parse(intact).data.length,250000);
  if(process.platform==='win32'){
   const ps=`$s=[System.IO.File]::Open('${path.replace(/'/g,"''")}','Open','ReadWrite','None');[Console]::WriteLine('held');Start-Sleep -Seconds 30;$s.Dispose()`;
   locker=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{windowsHide:true,stdio:['ignore','pipe','pipe']});await ready(locker);
   assert.throws(()=>atomicWriteFileSync(path,'{"replacement":true}'));
   await stop(locker);assert.equal(readFileSync(path,'utf8'),intact);assert.equal(readdirSync(dir).some(n=>n.endsWith('.tmp')),false);
  }
 }finally{if(writer)await stop(writer);if(locker)await stop(locker);rmSync(dir,{recursive:true,force:true});}
});

function stage(root:string,assetId:string,tag:string,data:string){const path=mkdtempSync(join(root,'stage-'));writeFileSync(join(path,'asset.bin'),data);writeInstallRecord(path,{assetId,modelReleaseTag:tag,files:{'asset.bin':{bytes:Buffer.byteLength(data),sha256:createHash('sha256').update(data).digest('hex')}},installedAt:'synthetic'});return {stagingDir:path,assetId,tag}}
test('production model install: conflicting tags and corrupt later assets leave old complete versions usable; unpublished crash residue stays invisible',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-model-')),vault=join(dir,'vault');
 try{
  const a=stage(dir,'ner','1','old-a'),b=stage(dir,'font','1','old-b');await commitStagedReleases([a,b],vault);
  const conflict=stage(dir,'ner','1','different');await assert.rejects(commitStagedRelease(conflict.stagingDir,vault,'ner','1'),/install_tag_conflict/);await verifyInstalledRelease(vault,'ner','1');
  const nextA=stage(dir,'ner','2','new-a'),nextB=stage(dir,'font','2','new-b');writeFileSync(join(nextB.stagingDir,'asset.bin'),'bad');await assert.rejects(commitStagedReleases([nextA,nextB],vault),/integrity/);assert.equal(latestInstalledTag(vault,'ner'),'1');assert.equal(latestInstalledTag(vault,'font'),'1');
  const residue=releaseDir(vault,'ner','2');mkdirSync(residue,{recursive:true});writeFileSync(join(residue,'asset.bin'),'new-a');const record=JSON.parse(readFileSync(join(nextA.stagingDir,'install.json'),'utf8'));writeInstallRecord(residue,{...record,transactionId:'00000000-0000-0000-0000-000000000001'});assert.equal(latestInstalledTag(vault,'ner'),'1');await assert.rejects(verifyInstalledRelease(vault,'ner','2'),/transaction_incomplete/);
  const channel=join(dir,'channel');mkdirSync(channel);const assets:any={};for(const item of [stage(dir,'ner','3','next-a'),stage(dir,'font','3','next-b')]){mkdirSync(join(channel,item.assetId));const record=JSON.parse(readFileSync(join(item.stagingDir,'install.json'),'utf8'));assets[item.assetId]={files:record.files};writeFileSync(join(channel,item.assetId,'asset.bin'),readFileSync(join(item.stagingDir,'asset.bin')))}writeFileSync(join(channel,'release-manifest.json'),JSON.stringify({manifest_version:'1.0',modelReleaseTag:'3',assets}));const bundle=join(dir,'offline.zip');packOfflineBundle(channel,bundle);const zip=new AdmZip(bundle);zip.updateFile('font/asset.bin',Buffer.from('bad'));zip.writeZip(bundle);await assert.rejects(installOfflineBundle(bundle,vault),/integrity/);assert.equal(latestInstalledTag(vault,'ner'),'1');assert.equal(latestInstalledTag(vault,'font'),'1');
 }finally{rmSync(dir,{recursive:true,force:true});}
});


test('production model transaction: actual installer killed on first asset publication never selects a mixed release',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-install-crash-')); const {watch}=await import('node:fs');
 const vaultUrl=new URL('../src/dist/vault.ts',import.meta.url).href;
 let killed=0;
 try{
  for(let round=0;round<6;round++){
   const vault=join(dir,`vault-${round}`);await commitStagedReleases([stage(dir,'ner','1','old-a'),stage(dir,'font','1','old-b')],vault);
   const stages=[stage(dir,'ner','2','new-a'),stage(dir,'font','2','new-b')];let child:ReturnType<typeof spawn>|undefined;
   const watcher=watch(join(vault,'models','ner'),()=>{if(child && existsSync(releaseDir(vault,'ner','2')) && !child.killed){child.kill('SIGKILL');killed++}});
   try{
    child=spawn(process.execPath,['--input-type=module','-e',`import{commitStagedReleases}from ${JSON.stringify(vaultUrl)};await new Promise(r=>setTimeout(r,80));await commitStagedReleases(JSON.parse(process.argv[1]),process.argv[2]);`,JSON.stringify(stages),vault],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    const [code,signal]=await once(child,'exit');assert.ok(code===0 || signal==='SIGKILL');
    const selected=[latestInstalledTag(vault,'ner'),latestInstalledTag(vault,'font')];assert.equal(selected[0],selected[1]);await verifyInstalledRelease(vault,'ner',selected[0]!);await verifyInstalledRelease(vault,'font',selected[1]!);
   }finally{watcher.close();if(child)await stop(child)}
  }
  assert.ok(killed>0,'must actually kill an installer during publication');console.log(JSON.stringify({installerRounds:6,actualInstallerKills:killed,mixedSelections:0}));
 }finally{rmSync(dir,{recursive:true,force:true});}
});


test('production model installer: another real process holds install transaction, contender refuses without changing active assets',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'lca-prod-install-busy-')),vault=join(dir,'vault');let holder:ReturnType<typeof spawn>|undefined;
 try{
  await commitStagedRelease(stage(dir,'ner','1','old').stagingDir,vault,'ner','1');
  holder=spawn(process.execPath,['--input-type=module','-e',`import{DatabaseSync}from'node:sqlite';const d=new DatabaseSync(process.argv[1]);d.exec('BEGIN IMMEDIATE');console.log('held');setInterval(()=>{},1000);`,join(vault,'models','.install-lock.sqlite')],{windowsHide:true,stdio:['ignore','pipe','pipe']});await ready(holder);
  const next=stage(dir,'ner','2','new');await assert.rejects(commitStagedRelease(next.stagingDir,vault,'ner','2'),/model_install_busy/);assert.equal(latestInstalledTag(vault,'ner'),'1');await verifyInstalledRelease(vault,'ner','1');
  await stop(holder);await commitStagedRelease(next.stagingDir,vault,'ner','2');assert.equal(latestInstalledTag(vault,'ner'),'2');
 }finally{if(holder)await stop(holder);rmSync(dir,{recursive:true,force:true})}
});
