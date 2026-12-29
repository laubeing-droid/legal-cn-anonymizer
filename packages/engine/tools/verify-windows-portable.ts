import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {spawn,spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const windows=process.platform==='win32', label=windows?'windows-portable':'linux-portable';
const evidence=resolve(process.env.LCA_BUILD_ROOT??join(import.meta.dirname,'../../../../施工门禁'));
const session=JSON.parse(readFileSync(join(evidence,'prod-'+label+'-session.json'),'utf8'));
const worker=process.argv.includes('--worker');
const workspace=worker?process.cwd():mkdtempSync(join(session.root,'clean install-'));
const portable=join(workspace,'portable'),app=join(portable,'app'),vault=join(workspace,'runtime-probe-vault');
const exe=windows?'node.exe':'node';
if(!worker) {
 if(windows){
  const AdmZip=createRequire(import.meta.url)('adm-zip');
  new AdmZip(session.output).extractAllTo(workspace,false);
 }else{
  const unpack=spawnSync('tar',['-xf',session.output,'-C',workspace],{windowsHide:true,timeout:120000});
  assert.equal(unpack.status,0,'archive must extract');
 }
 const runtimeEnv={...process.env,PATH:windows?join(process.env.SystemRoot!,'System32'):workspace,
  NODE_PATH:'',NODE_OPTIONS:'',HOME:workspace,USERPROFILE:workspace,LCA_VAULT_ROOT:vault,
  LCA_RELEASE_CHANNEL:join(portable,'models'), LCA_BUILD_ROOT:evidence};
 assert.equal(existsSync(join(runtimeEnv.PATH,exe)),false,'no system Node on the probe PATH');
 if(!windows){
  const launcher=spawnSync(join(portable,'lca'),['doctor'],{cwd:workspace,env:runtimeEnv,encoding:'utf8',timeout:60000});
  assert.equal(launcher.status,0,'launcher must invoke the bundled CLI');
  assert.equal(JSON.parse(launcher.stdout).nerModel.integrity,'ok');
 }
 const result=spawnSync(join(portable,exe),[import.meta.filename,'--worker'],{cwd:workspace,env:runtimeEnv,encoding:'utf8',windowsHide:true,timeout:300000,maxBuffer:1024*1024});
 writeFileSync(join(evidence,'prod-'+label+'-runtime-stderr.log'),result.stderr??'');
 process.stdout.write(result.stdout??'');
 assert.equal(result.status,0,`portable_runtime_probe_exit_${result.status??'timeout'}`);
} else {
 const require=createRequire(join(app,'package.json'));
 const api=await import(pathToFileURL(join(app,'dist/index.js')).href);
 const checks:Record<string,unknown>={packagedNode:resolve(process.execPath)===resolve(join(portable,exe)),nodeVersion:process.version,systemNodeOnPath:false,repositoryRuntimeDependenciesUsed:false};
 const model=await api.resolveNerModelSource({vaultRoot:vault});
 assert.equal(resolve(model.dir),resolve(join(portable,'models/ner-cn-v3')));checks.modelBytesVerifiedFromPackage=true;
 for(const [kind,method] of [['ocr','resolveOcrModels'],['face','resolveFaceModels'],['signature','resolveSignatureModel'],['seal','resolveSealModel']]) {
  const module=await import(pathToFileURL(join(app,`dist/${kind}/models.js`)).href);
  const assets=await module[method]();assert.equal(resolve(assets.dir),resolve(join(portable,'models')));
  for(const file of Object.values(assets.files)) assert.ok(resolve(file as string).startsWith(resolve(join(portable,'models'))+sep));
 }
 checks.ocrFaceSignatureSealPinsVerifiedFromPackage=true;
 const child=(args:string[],input='')=>spawnSync(process.execPath,[join(app,'dist/cli/lca.js'),...args],{cwd:workspace,env:process.env,input,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:1024*1024});
 const help=child(['--help']);assert.equal(help.status,0);assert.ok(help.stdout.includes('--reviewed'));checks.compiledCliHelp=true;
 const doctor=child(['doctor']);assert.equal(doctor.status,0);const report=JSON.parse(doctor.stdout);assert.equal(report.nerModel.integrity,'ok');assert.equal(report.ep.onnxruntimeNode,'present');checks.actualNativeOrtLoaded=true;
 const missing=child(['scrub','--text','unused','--model-dir',join(session.root,'missing-model')],'合成材料电话13812345678');
 assert.equal(missing.status,5);assert.equal(missing.stdout,'');assert.match(missing.stderr,/model_unavailable/);checks.missingModelActuallyBlocks=true;
 console.log(JSON.stringify({phase:'packaged-cli-and-native-runtime',checks}));

 const classifier=api.createEngine({mode:'alias'});
 try {
  const result=await classifier.scrubText('原告张三与被告李四签订合同，联系电话13812345678。');
  assert.equal(result.receipt.ner.available,true);
  assert.equal(result.receipt.ner.modelSource,'master');
  assert.ok(!result.text.includes('张三')&&!result.text.includes('李四')&&!result.text.includes('13812345678'));
  checks.packagedNeuralInference=true;
 } finally {await classifier.dispose();}

 const {PDFDocument}=require('@cantoo/pdf-lib'),fontkit=require('@cantoo/fontkit');
 const pdf=await PDFDocument.create();pdf.registerFontkit(fontkit);
 const font=await pdf.embedFont(readFileSync(join(portable,'models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf')),{subset:true});
 const lines=['合成合同电话13812345678。合同金额100元。','合成附件电话13912345678。签订日期2025年8月19日。'];
 for(const text of lines) pdf.addPage([595,842]).drawText(text,{x:60,y:760,size:14,font});
 const bytes=await pdf.save();const engine=api.createEngine({ner:false,mode:'full'});
 try {
  const result=await api.scrubPdfBuffer(bytes,engine,{output:'dual'});
  const source=await api.openPdf(result.pdf);
  try {
   assert.equal(source.pageCount,2);assert.equal(source.joinedText.includes('13812345678'),false);assert.equal(source.joinedText.includes('13912345678'),false);
   assert.ok(source.joinedText.includes('100元'));assert.ok(source.joinedText.includes('2025年8月19日'));
  } finally {await source.destroy();}
  assert.equal(result.writeback.textLayerPreserved,true);
  const installed=await api.resolvePdfFontBytes({vaultRoot:vault});assert.equal(installed.origin,'vault');
  checks.actualCjkFontOfflineInstallAndPdfRender=true;
 } finally {await engine.dispose();}
 console.log(JSON.stringify({phase:'packaged-font-and-pdf-mechanism',passed:true,recognitionQualification:false}));

 const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
 const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
 const transport=new StdioClientTransport({command:process.execPath,args:[join(app,'dist/mcp/stdio.js')],cwd:workspace,env:process.env,stderr:'pipe'});
 const client=new Client({name:'portable-synthetic-probe',version:'1.0.0'});
 try {
  await client.connect(transport);const listed=await client.listTools();
  assert.equal(listed.tools.length,13);assert.ok(listed.tools.some((tool:{name:string})=>tool.name==='pii_start_redaction_for_review'));
  const capabilities=await client.callTool({name:'pii_get_capabilities',arguments:{}});assert.notEqual(capabilities.isError,true);checks.actualSdkStdioFromPackage=true;
 } finally {await client.close();}
 // Exercise the no-arguments entry actually used on a fresh machine.
 // The second start must rediscover a paused document, never serve it.
 let paused:string|undefined;
 for (let attempt=0;attempt<2;attempt++){
  const cli=spawn(windows?join(process.env.SystemRoot!,'System32','cmd.exe'):join(portable,'lca'),
   windows?['/d','/s','/c','lca.cmd']:[],{cwd:portable,windowsHide:true,env:{...process.env,LCA_NO_BROWSER:'1'}});
  const exited=once(cli,'exit');
  const deadline=setTimeout(()=>cli.kill(),90000);
  try{
   const lines=createInterface({input:cli.stdout,crlfDelay:Infinity});
   const line=(await lines[Symbol.asyncIterator]().next()).value??'';
   const local=line.match(/http:\/\/127\.0\.0\.1:\d+\/#([a-f\d]+)/);
   assert.ok(local,'studio should print a loopback address with private fragment');
   const origin=new URL(local[0]).origin;
   const request=(path:string,body?:string)=>fetch(origin+path,{method:'POST',body,
    headers:{'x-lca-token':local[1],origin,'x-name':encodeURIComponent('合成文书.txt')},
    signal:AbortSignal.timeout(30000)});
   assert.equal((await fetch(origin+'/list',{method:'POST'})).status,403);
   const history=await (await request('/list')).json();
   if(attempt===0){
    assert.equal(history.length,0);
    const imported=await request('/import','合成合同，合同金额100元。');
    assert.equal(imported.status,201);
    paused=(await imported.json()).id;
    assert.equal((await request('/pause/'+paused)).status,200);
   }else{
    assert.ok(history.length===1&&history[0].id===paused&&history[0].state==='paused');
    assert.equal((await request('/download/'+paused)).status,409);
    assert.equal((await request('/forget/'+paused)).status,200);
    // Removal is reversible. Only the explicit, confirmed purge clears the private snapshot.
    const hidden=await (await request('/list')).json();
    assert.equal(hidden.filter((row:{hidden:boolean})=>!row.hidden).length,0);
    assert.ok(hidden.length===1&&hidden[0].id===paused&&hidden[0].hidden);
    assert.equal((await request('/retry/'+paused)).status,409);
    assert.equal((await request('/download/'+paused)).status,409);
    assert.equal((await request('/unhide/'+paused)).status,200);
    assert.ok(!(await (await request('/list')).json())[0].hidden);
    assert.equal((await request('/forget/'+paused)).status,200);
    assert.equal((await request('/purge/'+paused)).status,409);
    const purge=await fetch(origin+'/purge/'+paused,{method:'POST',
      headers:{'x-lca-token':local[1],origin,'x-confirm-removal':paused}});
    assert.equal(purge.status,200);
    assert.equal((await (await request('/list')).json()).length,0);
   }
   assert.equal((await request('/exit')).status,200);
   assert.equal((await exited)[0],0);
  }finally{
   clearTimeout(deadline);
   if(cli.exitCode===null)cli.kill();
  }
 }
 checks.studioLauncherAndPauseRecovery=true;
 const result={status:'pass',platform:process.platform,productionRelease:false,sourceRevision:session.revision,checks,cleanWindows:'NOT_RUN',recognitionQualification:false,clipboardDataOperations:false};
 writeFileSync(join(evidence,'prod-'+label+'-runtime-evidence.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
}
