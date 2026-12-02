import {spawnSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {dirname,join,relative,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {buildReleaseManifest,RELEASE_MANIFEST_NAME} from '../src/dist/release.ts';

const repo=resolve(import.meta.dirname,'../../..'),workspace=dirname(repo),engine=join(repo,'packages/engine');
const evidence=join(workspace,'施工门禁'),parent=join(evidence,'windows-portable');mkdirSync(parent,{recursive:true});
const root=mkdtempSync(join(parent,'candidate-')),source=join(root,'frozen-source'),portable=join(root,'portable'),app=join(portable,'app');
const node=process.execPath,license=join(evidence,'vendor-runtime/node-v26.13.1-LICENSE.txt');
if(process.platform!=='win32'||process.version!=='v26.13.1'||!existsSync(license)) throw new Error('portable_runtime_prerequisite_missing');
function command(exe:string,args:string[]):string {
 const result=spawnSync(exe,args,{cwd:workspace,encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:4*1024*1024});
 if(result.status!==0||result.error) throw new Error(`portable_build_command_failed:${exe===node?'node':'tool'}:${result.status??'timeout'}`);
 return result.stdout.trim();
}
const revision=command('git',['-C',repo,'rev-parse','HEAD']);
command('git',['-C',repo,'archive','--format=tar','--output',join(root,'source.tar'),revision]);
mkdirSync(source);command('tar.exe',['-xf',join(root,'source.tar'),'-C',source]);
const frozen=join(source,'packages/engine');
symlinkSync(join(engine,'node_modules'),join(frozen,'node_modules'),'junction');
command(node,[join(engine,'node_modules/typescript/bin/tsc'),'-p',join(frozen,'tsconfig.json')]);
mkdirSync(app,{recursive:true});
for(const name of ['dist','dsh','rules','licenses','package.json','package-lock.json']) cpSync(join(frozen,name),join(app,name),{recursive:true});
for(const name of ['LICENSE','THIRD_PARTY_NOTICES.md']) {
 const from=existsSync(join(frozen,name))?join(frozen,name):join(source,name);
 if(existsSync(from)) cpSync(from,join(app,name));
}
cpSync(join(source,'THIRD_PARTY_NOTICES.md'),join(app,'PROJECT-THIRD-PARTY-NOTICES.md'));
cpSync(node,join(portable,'node.exe'));cpSync(license,join(portable,'NODE-LICENSE.txt'));

const lock=JSON.parse(readFileSync(join(frozen,'package-lock.json'),'utf8'));
const dependencies:{path:string;name:string;version:string;license:unknown}[]=[];
for(const [path,spec] of Object.entries(lock.packages) as [string,any][]) {
 if(!path||spec.dev) continue;
 const installed=join(engine,path),target=join(app,path);
 if(!existsSync(join(installed,'package.json'))){if(spec.optional)continue;throw new Error('portable_required_package_missing');}
 const manifest=JSON.parse(readFileSync(join(installed,'package.json'),'utf8'));
 if(manifest.version!==spec.version) throw new Error('portable_installed_version_mismatch');
 if(manifest.name==='buffers'&&manifest.version==='0.1.1'&&!manifest.license) {
  const sha=createHash('sha256').update(readFileSync(join(installed,'index.js'))).digest('hex');
  if(sha!=='97801e296ba5f3c32242f647e1daac5917e300367fed7935ab1e62f40adb1b8a'||!existsSync(join(frozen,'THIRD_PARTY_NOTICES.md'))) throw new Error('portable_buffers_license_evidence_missing');
  manifest.license='MIT/X11';
 }
 if(/AGPL/i.test(JSON.stringify(manifest.license??''))) throw new Error('portable_agpl_dependency_refused');
 mkdirSync(dirname(target),{recursive:true});
 cpSync(installed,target,{recursive:true,dereference:true,filter:path=>!relative(installed,path).split(sep).includes('node_modules')});
 dependencies.push({path,name:manifest.name,version:manifest.version,license:manifest.license??'UNKNOWN'});
}
const models=join(portable,'models');mkdirSync(models);
const masters=['ner-cn-v3','pdf-font-noto-sans-sc'].map(asset=>join(repo,'models',asset));
const release=await buildReleaseManifest(masters);
for(const [assetId,asset] of Object.entries(release.assets)) {
 const target=join(models,assetId);mkdirSync(target);
 for(const name of Object.keys(asset.files)) cpSync(join(repo,'models',assetId,name),join(target,name));
}
writeFileSync(join(models,RELEASE_MANIFEST_NAME),JSON.stringify(release,null,2));
const modelManifest=JSON.parse(readFileSync(join(repo,'models/manifest.json'),'utf8'));
const perception:Record<string,unknown>={manifest_version:modelManifest.manifest_version};
let perceptionFiles=0,perceptionBytes=0;
for(const kind of ['ocr','face','signature','seal']) {
 const pins=modelManifest[kind]?.files;if(!Array.isArray(pins)||!pins.length) throw new Error('portable_perception_asset_manifest_missing');
 for(const pin of pins) {
  if(!pin.path.startsWith('models/')||pin.path.split('/').includes('..')) throw new Error('portable_asset_path_invalid');
  const data=readFileSync(join(repo,pin.path));
  if(createHash('sha256').update(data).digest('hex')!==pin.sha256) throw new Error('portable_perception_asset_integrity_failed');
  mkdirSync(dirname(join(portable,pin.path)),{recursive:true});writeFileSync(join(portable,pin.path),data);
  perceptionFiles++;perceptionBytes+=data.length;
 }
 perception[kind]={files:pins};
}
writeFileSync(join(models,'manifest.json'),JSON.stringify(perception,null,2));
writeFileSync(join(portable,'lca.cmd'),`@echo off\r\nsetlocal\r\nif not defined LCA_VAULT_ROOT set "LCA_VAULT_ROOT=%~dp0data\\vault"\r\nif not defined LCA_RELEASE_CHANNEL set "LCA_RELEASE_CHANNEL=%~dp0models"\r\n"%~dp0node.exe" "%~dp0app\\dist\\cli\\lca.js" %*\r\nexit /b %errorlevel%\r\n`);
writeFileSync(join(portable,'使用说明.txt'),[
 'Windows x64 本地法律文书脱敏工具（人工复核流程）',
 '本目录已包含 Node、模型和字体，无需安装系统 Node/npm，无需联网。',
 '在本目录打开 PowerShell，运行：',
 '.\\lca.cmd review --matter local-review --mode full --in "D:\\材料\\文件.docx"',
 '把引号内路径换成待处理文件；原文件不会被覆盖。',
 '打开命令输出的本机网址，逐项检查识别结果、补遮漏检、保留应保留内容，确认后签署导出。',
 '输出保存在原文件旁，文件名增加 .sanitized；同名输出已存在时拒绝覆盖。',
 '支持 TXT/MD/DOC/DOCX/XLS/XLSX/PDF/PNG/JPG；图片输出 PNG。',
 '自动识别可能漏检。姓名、身份信息及其他敏感内容需要人工核对；金额、日期也须核对，不能把机器建议直接当作最终稿。',
 '未完成复核、缺模型或处理失败时不交付；不支持的内容会明确拒绝。',
 'data 目录包含私有码表、复核记录和签名密钥。使用后的整个目录不可作为空白安装包分享。',
 '查看命令：.\\lca.cmd --help；检查环境：.\\lca.cmd doctor。','',
].join('\r\n'));
writeFileSync(join(portable,'DEPENDENCIES.json'),JSON.stringify(dependencies,null,2));

let files=0,bytes=0;
const walk=(path:string)=>{
 for(const item of readdirSync(path,{withFileTypes:true})) {
  const next=join(path,item.name);
  if(item.isSymbolicLink()) throw new Error('portable_unresolved_link');
  if(item.isDirectory()) walk(next);
  else {if(/receipt-signing-private|code-table\.json|\.lapx$/i.test(item.name)) throw new Error('portable_private_artifact_refused');files++;bytes+=statSync(next).size;}
 }
};walk(portable);
const result={status:'partial',productionRelease:false,sourceRevision:revision,nodeVersion:process.version,nodeSha256:createHash('sha256').update(readFileSync(node)).digest('hex'),nodeLicenseUrl:'https://raw.githubusercontent.com/nodejs/node/v26.13.1/LICENSE',nodeLicenseSha256:createHash('sha256').update(readFileSync(license)).digest('hex'),dependencies:dependencies.length,unknownLicenses:dependencies.filter(item=>item.license==='UNKNOWN').map(item=>item.name),perceptionFiles,perceptionBytes,files,bytes,portable,cleanWindows:'NOT_RUN',sameHostExecution:'NOT_RUN'};
writeFileSync(join(root,'build-evidence.json'),JSON.stringify(result,null,2));
writeFileSync(join(evidence,'prod-windows-portable-session.json'),JSON.stringify({root,portable,revision}));
console.log(JSON.stringify(result));
