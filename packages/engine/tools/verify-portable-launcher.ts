import {spawnSync} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

const workspace=resolve(import.meta.dirname,'../../../..'),evidence=resolve(process.env.LCA_BUILD_ROOT??join(workspace,'施工门禁'));
const session=JSON.parse(readFileSync(join(evidence,'prod-windows-portable-session.json'),'utf8'));
const launcher=join(session.portable,'lca.cmd'),system32=join(process.env.SystemRoot!,'System32');
const missingModel=join(session.root,'launcher-missing-model');
if(process.platform!=='win32'||existsSync(missingModel)) throw new Error('launcher_probe_prerequisite_failed');
const wrapper=readFileSync(launcher,'utf8');
const packagedNodeSelected=wrapper.includes('"%~dp0node.exe" "%~dp0app\\dist\\cli\\lca.js" %*');
const env={SystemRoot:process.env.SystemRoot,SystemDrive:process.env.SystemDrive,TEMP:process.env.TEMP,TMP:process.env.TMP,
 PATH:system32,NODE_PATH:'',NODE_OPTIONS:'',LCA_VAULT_ROOT:join(session.root,'launcher-probe-vault'),LCA_RELEASE_CHANNEL:join(session.portable,'models')};
const cases=[
 {name:'help',args:'--help',input:'',expectedExit:0},
 {name:'doctor',args:'doctor',input:'',expectedExit:0},
 {name:'missing-model',args:`scrub --text unused --model-dir "${missingModel}"`,input:'合成测试材料电话13812345678',expectedExit:5},
];
const results=cases.map(test=>{
 const started=Date.now();
 const child=spawnSync(join(system32,'cmd.exe'),['/d','/s','/c',`""${launcher}" ${test.args}"`],{
  cwd:session.portable,env,input:test.input,encoding:'utf8',windowsHide:true,windowsVerbatimArguments:true,timeout:90000,maxBuffer:1024*1024,
 });
 return {name:test.name,expectedExit:test.expectedExit,exitCode:child.status,signal:child.signal,
  errorCode:child.error?(child.error as NodeJS.ErrnoException).code??child.error.name:null,
  elapsedMs:Date.now()-started,stdout:child.stdout??'',stderr:child.stderr??''};
});
let doctor:Record<string,any>|undefined,doctorParseError:string|null=null;
try {doctor=JSON.parse(results[1].stdout);} catch {doctorParseError='invalid_json';}
const checks={
 actualCmdWrapperInvoked:true,packagedNodeSelected,systemNodeOnPath:existsSync(join(system32,'node.exe')),
 allProcessesExitedAsExpected:results.every(result=>result.exitCode===result.expectedExit&&result.errorCode===null),
 helpAvailable:results[0].stdout.includes('--reviewed'),
 doctorNativeOrtPresent:doctor?.ep?.onnxruntimeNode==='present',
 doctorModelIntegrityOk:doctor?.nerModel?.integrity==='ok',
 missingModelStdoutEmpty:results[2].stdout==='',missingModelNamedRefusal:/model_unavailable/.test(results[2].stderr),
};
const passed=checks.packagedNodeSelected&&!checks.systemNodeOnPath&&checks.allProcessesExitedAsExpected&&checks.helpAvailable&&
 checks.doctorNativeOrtPresent&&checks.doctorModelIntegrityOk&&checks.missingModelStdoutEmpty&&checks.missingModelNamedRefusal;
const report={status:passed?'pass':'partial',productionRelease:false,sourceRevision:session.revision,portable:session.portable,
 launcher,runner:process.execPath,childCommand:join(system32,'cmd.exe'),childPath:env.PATH,windowsHide:true,timeoutMsPerCase:90000,
 checks,doctorParseError,cases:results.map(({stdout,stderr,...result})=>({...result,stdoutBytes:Buffer.byteLength(stdout),stderrBytes:Buffer.byteLength(stderr)})),
 cleanWindows:'NOT_RUN',recognitionQualification:false,normalNerInference:false};
const output=join(evidence,`prod-portable-launcher-${new Date().toISOString().replace(/[:.]/g,'-')}.json`);
writeFileSync(output,JSON.stringify(report,null,2));
console.log(JSON.stringify({output,...report}));
if(!passed) process.exitCode=1;
