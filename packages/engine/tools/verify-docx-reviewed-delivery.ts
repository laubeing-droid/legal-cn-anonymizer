import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {verifyReviewApproval} from '../src/review/approval.ts';
const format=process.argv.includes('--doc')?'doc':'docx';
const evidence=resolve(import.meta.dirname,'../../../../施工门禁'),root=mkdtempSync(join(evidence,`${format}-review-ui-`)),vault=join(root,'vault'),input=join(root,`synthetic.${format}`),output=join(root,`synthetic.sanitized.${format}`);mkdirSync(vault);
function office(body:string):any {
 const script=`$ErrorActionPreference='Stop';$r=@{ok=$false};$w=$null;try{$w=New-Object -ComObject Word.Application;$w.Visible=$false;$w.DisplayAlerts=0;$w.AutomationSecurity=3;$r.application=@{name=$w.Name;path=$w.Path;version=$w.Version};${body}}catch{$r.error=$_.Exception.GetType().FullName}finally{if($null -ne $w){try{$w.Quit()}catch{$r.quitFailed=$true}}};$r|ConvertTo-Json -Compress`;
 const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',timeout:120000});assert.equal(result.status,0,'Office child completed');const line=result.stdout.trim().split(/\r?\n/).findLast(s=>s.startsWith('{'));assert.ok(line);return JSON.parse(line);
}
const created=office(`$d=$w.Documents.Add();$d.Content.Text='合成材料联系电话13812345678。金额100元。'+[char]13;$d.Range(0,4).Font.Bold=-1;$d.Sections.Item(1).Headers.Item(1).Range.Text='页眉电话13712345678';$d.Footnotes.Add($d.Range(2,2),[Type]::Missing,'脚注电话13912345678')|Out-Null;$d.SaveAs2('${input.replace(/'/g,"''")}',${format==='doc'?0:12});$d.Close($false);$r.ok=$true`);assert.equal(created.ok,true);
const original=readFileSync(input);let stderr='';const child=spawn(process.execPath,[resolve(import.meta.dirname,'../dist/cli/lca.js'),'review','--matter','docx-review','--in',input,'--out',output,'--mode','full'],{env:{...process.env,LCA_VAULT_ROOT:vault},stdio:['ignore','pipe','pipe']});child.stderr!.on('data',chunk=>stderr+=String(chunk));
try{
 const url=await new Promise<string>((resolve,reject)=>{let stdout='';const timer=setTimeout(()=>reject(Error('review_start_timeout')),60000);child.stdout!.on('data',chunk=>{stdout+=String(chunk);const match=/review panel: (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);if(match){clearTimeout(timer);resolve(match[1]);}});child.once('exit',code=>{clearTimeout(timer);reject(Error(`review_early_exit_${code}`));});});
 assert.equal(existsSync(output),false);writeFileSync(join(evidence,`prod-${format}-review-ui-session.json`),JSON.stringify({root,vault,input,output,url}));console.log(JSON.stringify({phase:`awaiting-actual-browser-${format}-review`,url}));
 const deadline=Date.now()+300000;while(!existsSync(join(root,'ui-observed.flag'))){if(Date.now()>deadline)throw Error('browser_review_timeout');await new Promise(resolve=>setTimeout(resolve,500));}
 assert.ok(existsSync(output));const bytes=readFileSync(output);verifyReviewApproval(vault,original,bytes,undefined,'docx-review');assert.deepEqual(readFileSync(input),original);
 if(format==='docx'){const zip=await JSZip.loadAsync(bytes);for(const name of Object.keys(zip.files).filter(s=>s.endsWith('.xml'))){const xml=await zip.file(name)!.async('string');for(const phone of ['13812345678','13712345678','13912345678'])assert.ok(!xml.includes(phone));}}
 else for(const phone of ['13812345678','13712345678','13912345678']){assert.ok(!bytes.includes(Buffer.from(phone,'utf16le')));assert.ok(!bytes.includes(Buffer.from(phone,'ascii')));}
 const opened=office(`$d=$w.Documents.Open('${output.replace(/'/g,"''")}',$false,$true);$r.body=$d.Content.Text.Contains('********');$r.header=$d.Sections.Item(1).Headers.Item(1).Range.Text.Contains('********');$r.footnote=$d.Footnotes.Item(1).Range.Text.Contains('********');$r.amount=$d.Content.Text.Contains('100元');$r.bold=($d.Range(0,4).Font.Bold -eq -1);$d.Close($false);$r.ok=$true`);for(const key of ['ok','body','header','footnote','amount','bold'])assert.equal(opened[key],true,key);
 assert.equal((await fetch(url+'/api/shutdown',{method:'POST',headers:{'x-lca-review':'1'},body:'{}'})).status,200);
 const code=await new Promise<number|null>(resolve=>child.once('exit',resolve));assert.equal(code,0,'actual CLI exits normally');console.log(JSON.stringify({actualCompiledCli:true,actualBrowserReview:true,binaryApprovalVerified:true,actualOfficeReopened:true,application:created.application,checks:opened,sourceUnchanged:true,productionRelease:false}));
}finally{if(child.exitCode===null)child.kill();}
