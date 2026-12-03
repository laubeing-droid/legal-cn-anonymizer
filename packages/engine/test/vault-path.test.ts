import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,symlinkSync,renameSync} from 'node:fs';
import {resolve,join,relative,sep,isAbsolute,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {assertVaultPath,ensurePrivateVault} from '../src/ledger/security.ts';
import {acquireMatterLock,releaseMatterLock} from '../src/ledger/matterlock.ts';
import {findJobRecord,scanWorkspace,scanWorkspaceImages} from '../src/mcp/jobs.ts';
import {createMcpCore} from '../src/mcp/tools.ts';
import {installOfflineBundle,packOfflineBundle} from '../src/dist/offline.ts';
import {pullRelease} from '../src/dist/pull.ts';
import {latestInstalledTag,releaseDir,verifyInstalledRelease} from '../src/dist/vault.ts';

// 宿主 cwd 漂移后相对的施工门禁/夹具目录可能不存在（票29 门禁隔离复跑 test:iso
// 在 cwd=packages/engine 实测 ENOENT）：顶层 mkdtemp 直接整文件 not ok，test-iso
// 按 badFiles 判 REAL FAILURE，把并发偶发的隔离复跑误拦。先确保夹具目录存在。
mkdirSync(resolve('施工门禁'),{recursive:true});
const base=mkdtempSync(resolve('施工门禁/vault-path-tests-'));
const sandbox=(name:string)=>{const root=mkdtempSync(join(base,name+'-'));return{root,vault:join(root,'vault')};};
const moveOwned=(root:string,from:string,to:string)=>{for(const path of[from,to]){const part=relative(root,path);assert.ok(part!==''&&part!=='..'&&!part.startsWith('..'+sep)&&!isAbsolute(part));}renameSync(from,to);};
const rejects=(fn:()=>unknown)=>assert.throws(fn,/vault_reparsepoint_not_supported/);
const sourceUrl=(path:string)=>pathToFileURL(resolve(import.meta.dirname,'../src',path)).href;
function fresh(vault:string,jobId='job_foreign'){
 const code=`import{findJobRecord}from${JSON.stringify(sourceUrl('mcp/jobs.ts'))};import{acquireMatterLock,releaseMatterLock}from${JSON.stringify(sourceUrl('ledger/matterlock.ts'))};const result={freshProcess:true};for(const [name,fn]of[['read',()=>findJobRecord(${JSON.stringify(vault)},${JSON.stringify(jobId)})],['lock',()=>{const lock=acquireMatterLock(${JSON.stringify(vault)},'linked');releaseMatterLock(lock);}]])try{fn();result[name]='accepted';}catch(error){result[name]=error.message;}console.log(JSON.stringify(result));`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',windowsHide:true,timeout:15000});assert.equal(child.status,0);assert.equal(child.signal,null);return{...JSON.parse(child.stdout),actualExitCode:child.status};
}
test('vault accessed paths: initialized and actual new process both reject external matter junction before read or lock',async()=>{
 const {root,vault}=sandbox('matter');ensurePrivateVault(vault);const outside=join(root,'outside-matter');mkdirSync(join(outside,'jobs'),{recursive:true});writeFileSync(join(outside,'jobs/job_foreign.json'),JSON.stringify({schemaVersion:'mcp-job-v1',jobId:'job_foreign',matterId:'linked',events:[]}));mkdirSync(join(vault,'matters'),{recursive:true});symlinkSync(outside,join(vault,'matters/linked'),'junction');
 rejects(()=>findJobRecord(vault,'job_foreign'));rejects(()=>acquireMatterLock(vault,'linked'));const result=fresh(vault);assert.equal(result.read,'vault_reparsepoint_not_supported');assert.equal(result.lock,'vault_reparsepoint_not_supported');writeFileSync(join(root,'fresh-process.json'),JSON.stringify(result));
 const core=createMcpCore({vaultRoot:vault,ner:false});try{const reply=await core.callTool('pii_check_delivery',{jobId:'job_foreign'});assert.equal(reply.isError,true);assert.equal(JSON.parse(reply.content[0]!.text).error.code,'vault_reparsepoint_not_supported');assert.equal(reply.content[0]!.text.includes(outside),false);}finally{await core.close();}
 assert.equal(JSON.parse(readFileSync(join(outside,'jobs/job_foreign.json'),'utf8')).jobId,'job_foreign');
});
test('vault accessed paths: cached root replacement, sibling prefix and Windows case are handled physically',()=>{
 const {root,vault}=sandbox('root');ensurePrivateVault(vault);assertVaultPath(vault,join(vault,'new/file'));assert.throws(()=>assertVaultPath(vault,vault+'-sibling/file'),/vault_path_outside_root/);if(process.platform==='win32')assertVaultPath(vault.toUpperCase(),join(vault,'new/file'));
 const preserved=join(root,'original-vault'),outside=join(root,'outside');mkdirSync(outside);assert.equal(dirname(vault),root);moveOwned(root,vault,preserved);symlinkSync(outside,vault,'junction');rejects(()=>ensurePrivateVault(vault));const result=fresh(vault);assert.equal(result.read,'vault_reparsepoint_not_supported');assert.equal(result.lock,'vault_reparsepoint_not_supported');
});
test('vault accessed paths: workspace directory and actual file symlinks cannot import outside text or image',()=>{
 const {root,vault}=sandbox('workspace');ensurePrivateVault(vault);const outside=join(root,'outside');mkdirSync(outside);writeFileSync(join(outside,'synthetic.txt'),'Synthetic text');writeFileSync(join(outside,'synthetic.png'),Buffer.from([1,2,3]));mkdirSync(join(vault,'mcp'));symlinkSync(outside,join(vault,'mcp/workspace'),'junction');rejects(()=>scanWorkspace(vault));rejects(()=>scanWorkspaceImages(vault));
 const second=sandbox('workspace-file');ensurePrivateVault(second.vault);mkdirSync(join(second.vault,'mcp/workspace'),{recursive:true});symlinkSync(join(outside,'synthetic.txt'),join(second.vault,'mcp/workspace/synthetic.txt'),'file');rejects(()=>scanWorkspace(second.vault));symlinkSync(join(outside,'synthetic.png'),join(second.vault,'mcp/workspace/synthetic.png'),'file');rejects(()=>scanWorkspaceImages(second.vault));
});
test('vault accessed paths: job JSON leaf symlink and lock-directory junction reject',()=>{
 const {root,vault}=sandbox('leaf');ensurePrivateVault(vault);const outside=join(root,'outside.json');writeFileSync(outside,JSON.stringify({schemaVersion:'mcp-job-v1',jobId:'job_foreign',events:[]}));mkdirSync(join(vault,'matters/linked/jobs'),{recursive:true});symlinkSync(outside,join(vault,'matters/linked/jobs/job_foreign.json'),'file');rejects(()=>findJobRecord(vault,'job_foreign'));
 const locks=join(root,'outside-locks');mkdirSync(locks);symlinkSync(locks,join(vault,'.locks'),'junction');rejects(()=>acquireMatterLock(vault,'other'));assert.deepEqual(readdirSync(locks),[]);
});

// This generic installer asset is synthetic data, not a substitute model and
// never enters an inference API. Production weights are tested separately.
const assetId='synthetic-path-asset',tag='26.12.02';
function channel(root:string){const dir=join(root,'channel'),data=Buffer.from('SYNTHETIC-INSTALL-PATH-ASSET');mkdirSync(join(dir,assetId),{recursive:true});writeFileSync(join(dir,assetId,'asset.txt'),data);writeFileSync(join(dir,'release-manifest.json'),JSON.stringify({manifest_version:'1.0',modelReleaseTag:tag,assets:{[assetId]:{files:{'asset.txt':{bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')}}}}}));const bundle=join(root,'bundle.zip');packOfflineBundle(dir,bundle);return{dir,bundle,data};}
test('vault installed paths: genuine offline installer and directory pull refuse external asset junction without external writes',async()=>{
 const {root,vault}=sandbox('asset'),input=channel(root),outside=join(root,'outside-models');mkdirSync(outside);mkdirSync(join(vault,'models'),{recursive:true});symlinkSync(outside,join(vault,'models',assetId),'junction');await assert.rejects(installOfflineBundle(input.bundle,vault),/vault_reparsepoint_not_supported/);await assert.rejects(pullRelease(input.dir,vault,assetId),/vault_reparsepoint_not_supported/);assert.deepEqual(readdirSync(outside),[]);
});
test('vault installed paths: installed tag, weight leaf and activation junctions are refused, normal installation stays usable',async()=>{
 const {root,vault}=sandbox('installed'),input=channel(root);await installOfflineBundle(input.bundle,vault);assert.equal(latestInstalledTag(vault,assetId),tag);await verifyInstalledRelease(vault,assetId,tag);const installed=releaseDir(vault,assetId,tag),outside=join(root,'outside-tag');moveOwned(root,installed,outside);symlinkSync(outside,installed,'junction');rejects(()=>latestInstalledTag(vault,assetId));await assert.rejects(verifyInstalledRelease(vault,assetId,tag),/vault_reparsepoint_not_supported/);assert.equal(readFileSync(join(outside,'asset.txt')).equals(input.data),true);
 const second=sandbox('installed-file');await installOfflineBundle(input.bundle,second.vault);const dir=releaseDir(second.vault,assetId,tag),external=join(second.root,'outside-asset.txt');moveOwned(second.root,join(dir,'asset.txt'),external);symlinkSync(external,join(dir,'asset.txt'),'file');await assert.rejects(verifyInstalledRelease(second.vault,assetId,tag),/vault_reparsepoint_not_supported/);
 const third=sandbox('activation');await installOfflineBundle(input.bundle,third.vault);const transaction=join(third.vault,'models/.transactions'),externalTransactions=join(third.root,'outside-transactions');moveOwned(third.root,transaction,externalTransactions);symlinkSync(externalTransactions,transaction,'junction');rejects(()=>latestInstalledTag(third.vault,assetId));
});
test('vault normal paths: legal lock, private job read and unrelated non-vault dependency junction remain usable',()=>{
 const {root,vault}=sandbox('normal');ensurePrivateVault(vault);const dependency=join(root,'dependency-target');mkdirSync(dependency);mkdirSync(join(root,'runtime'));symlinkSync(dependency,join(root,'runtime/node_modules'),'junction');const lock=acquireMatterLock(vault,'linked');releaseMatterLock(lock);mkdirSync(join(vault,'matters/linked/jobs'),{recursive:true});writeFileSync(join(vault,'matters/linked/jobs/job_foreign.json'),JSON.stringify({schemaVersion:'mcp-job-v1',jobId:'job_foreign',matterId:'linked',events:[]}));assert.equal(findJobRecord(vault,'job_foreign').record.jobId,'job_foreign');const result=fresh(vault);assert.equal(result.read,'accepted');assert.equal(result.lock,'accepted');
});
