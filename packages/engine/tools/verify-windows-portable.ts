import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const workspace=resolve(import.meta.dirname,'../../../..'),evidence=join(workspace,'施工门禁');
const session=JSON.parse(readFileSync(join(evidence,'prod-windows-portable-session.json'),'utf8'));
const portable=session.portable,app=join(portable,'app'),vault=join(session.root,'runtime-probe-vault');
if(!process.argv.includes('--worker')) {
 const runtimeEnv={...process.env,PATH:join(process.env.SystemRoot!,'System32'),NODE_PATH:'',NODE_OPTIONS:'',LCA_VAULT_ROOT:vault,LCA_RELEASE_CHANNEL:join(portable,'models')};
 assert.equal(existsSync(join(runtimeEnv.PATH,'node.exe')),false,'no system Node on the probe PATH');
 const result=spawnSync(join(portable,'node.exe'),[import.meta.filename,'--worker'],{cwd:workspace,env:runtimeEnv,encoding:'utf8',windowsHide:true,timeout:300000,maxBuffer:1024*1024});
 writeFileSync(join(evidence,'prod-windows-portable-runtime-stderr.log'),result.stderr??'');
 process.stdout.write(result.stdout??'');
 assert.equal(result.status,0,`portable_runtime_probe_exit_${result.status??'timeout'}`);
} else {
 const require=createRequire(join(app,'package.json'));
 const api=await import(pathToFileURL(join(app,'dist/index.js')).href);
 const checks:Record<string,unknown>={packagedNode:resolve(process.execPath)===resolve(join(portable,'node.exe')),nodeVersion:process.version,systemNodeOnPath:false,repositoryRuntimeDependenciesUsed:false};
 const model=await api.resolveNerModelSource({vaultRoot:vault});
 assert.equal(resolve(model.dir),resolve(join(portable,'models/ner-cn-v3')));checks.modelBytesVerifiedFromPackage=true;
 for(const [kind,method] of [['ocr','resolveOcrModels'],['face','resolveFaceModels'],['signature','resolveSignatureModel'],['seal','resolveSealModel']]) {
  const module=await import(pathToFileURL(join(app,`dist/${kind}/models.js`)).href);
  const assets=await module[method]();assert.equal(resolve(assets.dir),resolve(join(portable,'models')));
  for(const file of Object.values(assets.files)) assert.ok(resolve(file as string).startsWith(resolve(join(portable,'models'))+'\\'));
 }
 checks.ocrFaceSignatureSealPinsVerifiedFromPackage=true;
 const child=(args:string[],input='')=>spawnSync(process.execPath,[join(app,'dist/cli/lca.js'),...args],{cwd:workspace,env:process.env,input,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:1024*1024});
 const help=child(['--help']);assert.equal(help.status,0);assert.ok(help.stdout.includes('--reviewed'));checks.compiledCliHelp=true;
 const doctor=child(['doctor']);assert.equal(doctor.status,0);const report=JSON.parse(doctor.stdout);assert.equal(report.nerModel.integrity,'ok');assert.equal(report.ep.onnxruntimeNode,'present');checks.actualNativeOrtLoaded=true;
 const missing=child(['scrub','--text','unused','--model-dir',join(session.root,'missing-model')],'合成材料电话13812345678');
 assert.equal(missing.status,5);assert.equal(missing.stdout,'');assert.match(missing.stderr,/model_unavailable/);checks.missingModelActuallyBlocks=true;
 console.log(JSON.stringify({phase:'packaged-cli-and-native-runtime',checks}));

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
 const transport=new StdioClientTransport({command:process.execPath,args:[join(app,'dist/mcp/stdio.js'),'--no-ner'],cwd:workspace,env:process.env,stderr:'pipe'});
 const client=new Client({name:'portable-synthetic-probe',version:'1.0.0'});
 try {
  await client.connect(transport);const listed=await client.listTools();
  assert.equal(listed.tools.length,13);assert.ok(listed.tools.some((tool:{name:string})=>tool.name==='pii_start_redaction_for_review'));
  const capabilities=await client.callTool({name:'pii_get_capabilities',arguments:{}});assert.notEqual(capabilities.isError,true);checks.actualSdkStdioFromPackage=true;
 } finally {await client.close();}
 const result={status:'partial',productionRelease:false,sourceRevision:session.revision,checks,cleanWindows:'NOT_RUN',recognitionQualification:false,clipboardDataOperations:false};
 writeFileSync(join(evidence,'prod-windows-portable-runtime-evidence.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
}
