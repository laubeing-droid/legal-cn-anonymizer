import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {verifyReviewApproval} from '../src/review/approval.ts';

const evidence=resolve(import.meta.dirname,'../../../../施工门禁');
const viaHttp=process.argv.includes('--http');
const root=mkdtempSync(join(evidence,'xlsx-review-ui-')),vault=join(root,'vault');mkdirSync(vault);
const input=join(root,'synthetic.xlsx'),output=join(root,'synthetic.sanitized.xlsx');
function office(body:string):any {
 const script=`$ErrorActionPreference='Stop';$r=@{ok=$false};$e=$null;try{$e=New-Object -ComObject Excel.Application;$e.Visible=$false;$e.DisplayAlerts=$false;$e.AutomationSecurity=3;$r.application=@{name=$e.Name;path=$e.Path;version=$e.Version};${body}}catch{$r.error=$_.Exception.GetType().FullName}finally{if($null -ne $e){try{$e.Quit()}catch{$r.quitFailed=$true}}};$r|ConvertTo-Json -Compress`;
 const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',timeout:60000,windowsHide:true});
 assert.equal(result.status,0,'Office child completed');const line=result.stdout.trim().split(/\r?\n/).findLast(s=>s.startsWith('{'));assert.ok(line);return JSON.parse(line);
}
const q=(s:string)=>s.replace(/'/g,"''");
const created=office(`$b=$e.Workbooks.Add();$s=$b.Worksheets.Item(1);$s.Name='Synthetic';$s.Range('A1').Value2='合成复核';$s.Range('A2').Value2='联系13812345678';$s.Range('A3').Value2='联系13812345678';$s.Range('A2').Characters(1,2).Font.Bold=$true;$s.Range('B4').Value2=100;$s.Range('B4').NumberFormat='0.00';$s.Range('B5').Value2=46000;$s.Range('B5').NumberFormat='yyyy-mm-dd';$s.Range('B6').Formula='=SUM(B4,2)';$s.Range('B7').Formula='="联系13912345678"';$s.Range('A8').AddComment('批注13512345678')|Out-Null;$s.PageSetup.LeftHeader='页眉13712345678';$s.PageSetup.CenterFooter='页脚13612345678 第&P页';$s.Hyperlinks.Add($s.Range('A9'),'https://example.invalid/13412345678',$null,'提示13312345678','合成链接')|Out-Null;$s.Columns.Item(1).ColumnWidth=33;$b.SaveAs('${q(input)}',51);$b.Close($false);$r.ok=$true`);
assert.equal(created.ok,true,'actual office generated the source');
// Office fills author fields from local settings. Replace these automatic
// defaults with synthetic authors before any detector/review consumes the file.
const fixture=await JSZip.loadAsync(readFileSync(input));
const core=fixture.file('docProps/core.xml');if(core) fixture.file('docProps/core.xml',(await core.async('string')).replace(/(<dc:creator\b[^>]*>)[\s\S]*?(<\/dc:creator>)/g,'$1合成作者13212345678$2').replace(/(<cp:lastModifiedBy\b[^>]*>)[\s\S]*?(<\/cp:lastModifiedBy>)/g,'$1合成编辑13112345678$2'));
const app=fixture.file('docProps/app.xml');if(app) fixture.file('docProps/app.xml',(await app.async('string')).replace(/(<(?:Company|Manager)\b[^>]*>)[\s\S]*?(<\/(?:Company|Manager)>)/g,'$1合成单位$2'));
fixture.remove('docProps/custom.xml');
const types=fixture.file('[Content_Types].xml');if(types) fixture.file('[Content_Types].xml',(await types.async('string')).replace(/<Override\b[^>]*PartName="\/docProps\/custom.xml"[^>]*\/>/g,''));
const rels=fixture.file('_rels/.rels');if(rels) fixture.file('_rels/.rels',(await rels.async('string')).replace(/<Relationship\b[^>]*Type="[^"]*\/custom-properties"[^>]*\/>/g,''));
writeFileSync(input,await fixture.generateAsync({type:'nodebuffer'}));
console.log(JSON.stringify({phase:'synthetic-office-source-created',actualOfficeGenerated:true}));
const original=readFileSync(input);let stderr='';
const child=spawn(process.execPath,[resolve(import.meta.dirname,'../dist/cli/lca.js'),'review','--matter','xlsx-review','--in',input,'--out',output,'--mode','full'],{env:{...process.env,LCA_VAULT_ROOT:vault},stdio:['ignore','pipe','pipe'],windowsHide:true});child.stderr!.on('data',chunk=>stderr+=String(chunk));
try {
 const url=await new Promise<string>((resolve,reject)=>{let stdout='';const timer=setTimeout(()=>reject(Error('review_start_timeout')),60000);child.stdout!.on('data',chunk=>{stdout+=String(chunk);const match=/review panel: (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);if(match){clearTimeout(timer);resolve(match[1]);}});child.once('exit',code=>{clearTimeout(timer);reject(Error(`review_early_exit_${code}: ${stderr}`));});});
 console.log(JSON.stringify({phase:'compiled-cli-review-listening',pid:child.pid}));
 assert.equal(existsSync(output),false);writeFileSync(join(evidence,viaHttp?'prod-xlsx-review-http-session.json':'prod-xlsx-review-ui-session.json'),JSON.stringify({root,vault,input,output,url}));
 if(viaHttp) {
  const post=(route:string,body:unknown)=>fetch(url+route,{method:'POST',headers:{'content-type':'application/json','x-lca-review':'1'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
  const pending=await post('/api/apply',{});assert.equal(pending.status,422);assert.equal(existsSync(output),false);
  const state=await(await fetch(url+'/api/state')).json();
  const cellStart=state.text.indexOf('【工作表 1!A3】');assert.ok(cellStart>=0);
  const keep=state.spans.find((span:{start:number;end:number})=>span.start>cellStart&&span.end<=state.text.indexOf('【',cellStart+1));assert.ok(keep);
  assert.equal((await post('/api/decision',{op:'annotate',index:keep.index,action:'keep'})).status,200);
  for(const span of state.spans) assert.equal((await post('/api/decision',{op:'confirm',index:span.index})).status,200);
  const applied=await post('/api/apply',{});const result=await applied.json();assert.equal(applied.status,200,JSON.stringify({error:result.error}));
 } else {
  console.log(JSON.stringify({phase:'awaiting-actual-browser-xlsx-review',url,keepOccurrence:'工作表 1!A3'}));
  const deadline=Date.now()+300000;while(!existsSync(join(root,'ui-observed.flag'))){if(Date.now()>deadline)throw Error('browser_review_timeout');await new Promise(resolve=>setTimeout(resolve,500));}
 }
 console.log(JSON.stringify({phase:'review-applied',actualBrowserReview:!viaHttp}));
 const bytes=readFileSync(output);verifyReviewApproval(vault,original,bytes,undefined,'xlsx-review');assert.deepEqual(readFileSync(input),original);
 const opened=office(`
 $b=$e.Workbooks.Open('${q(output)}',0,$true);$s=$b.Worksheets.Item(1);$e.CalculateFull();
 $r.masked=([string]$s.Range('A2').Value2).Contains('********');
 $r.kept=([string]$s.Range('A3').Value2).Contains('13812345678');
 $r.bold=($s.Range('A2').Characters(1,2).Font.Bold -eq $true);
 $r.money=($s.Range('B4').Value2 -eq 100 -and $s.Range('B4').NumberFormat -eq '0.00');
 $r.date=($s.Range('B5').Value2 -eq 46000 -and $s.Range('B5').NumberFormat -eq 'yyyy-mm-dd');
 $r.formula=($s.Range('B6').Formula -eq '=SUM(B4,2)' -and $s.Range('B6').Value2 -eq 102);
 $r.literal=([string]$s.Range('B7').Value2).Contains('********');
 $r.comment=$s.Range('A8').Comment.Text().Contains('********');
 $r.header=$s.PageSetup.LeftHeader.Contains('********');
 $r.footer=($s.PageSetup.CenterFooter.Contains('********') -and $s.PageSetup.CenterFooter.Contains('&P'));
 $r.linkRemoved=($s.Range('A9').Hyperlinks.Count -eq 0 -and $s.Range('A9').Value2 -eq '合成链接');
 $r.width=($s.Columns.Item(1).ColumnWidth -eq 33);$b.Close($false);$r.ok=$true`);
 for(const key of ['ok','masked','kept','bold','money','date','formula','literal','comment','header','footer','linkRemoved','width']) assert.equal(opened[key],true,key);
 const written=await JSZip.loadAsync(bytes);
 for(const name of Object.keys(written.files).filter(name=>name.endsWith('.xml')||name.endsWith('.rels'))) {
  const xml=await written.file(name)!.async('string');
  for(const phone of ['13912345678','13712345678','13612345678','13512345678','13412345678','13312345678','13212345678','13112345678']) assert.equal(xml.includes(phone),false,'no protected original in output XML');
 }
 const exited=new Promise<number|null>(resolve=>child.once('exit',resolve));assert.equal((await fetch(url+'/api/shutdown',{method:'POST',headers:{'x-lca-review':'1'},body:'{}'})).status,200);assert.equal(await exited,0);
 console.log(JSON.stringify({actualCompiledCli:true,actualBrowserReview:!viaHttp,actualHttpDecisionAPI:viaHttp,binaryApprovalVerified:true,actualOfficeReopened:true,application:created.application,checks:opened,sourceUnchanged:true,productionRelease:false}));
} finally {if(child.exitCode===null)child.kill();child.stdout?.destroy();child.stderr?.destroy();child.unref();}
