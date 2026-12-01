import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {createEngine} from '../src/engine.ts';
import {scrubDocxBuffer} from '../src/writeback/docx.ts';

const evidence=resolve(import.meta.dirname,'../../../../施工门禁');
const prior=JSON.parse(readFileSync(join(evidence,'prod-docx-review-ui-session.json'),'utf8'));
const root=mkdtempSync(join(evidence,'docx-opc-rel-'));
const relNs='http://schemas.openxmlformats.org/package/2006/relationships';
const typesNs='http://schemas.openxmlformats.org/package/2006/content-types';
const officeRel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const marker='13412345678';
const engine=createEngine({ner:false,mode:'full'});
const results:unknown[]=[];
function office(path:string) {
 const q=path.replace(/'/g,"''");
 const script=`$ErrorActionPreference='Stop';$w=$null;$d=$null;$r=@{ok=$false};try{$w=New-Object -ComObject Word.Application;$w.Visible=$false;$w.DisplayAlerts=0;$w.AutomationSecurity=3;$r.application=@{path=$w.Path;version=$w.Version};$d=$w.Documents.Open('${q}',$false,$true);$r.ok=$true;$r.visibleText=$d.Content.Text.Contains('合成链接');$r.externalOriginal=$false;foreach($h in $d.Hyperlinks){if(([string]$h.Address).Contains('${marker}')){$r.externalOriginal=$true}}}catch{$r.error=$_.Exception.GetType().FullName;$r.hresult=$_.Exception.HResult}finally{if($null -ne $d){try{$d.Close($false)}catch{$r.closeFailed=$true}};if($null -ne $w){try{$w.Quit()}catch{$r.quitFailed=$true}}};$r|ConvertTo-Json -Compress`;
 const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',timeout:60000,windowsHide:true});assert.equal(result.status,0,JSON.stringify({officeExit:result.status,errorCategory:result.stderr.match(/\b(?:ParserError|COMException|UnauthorizedAccessException|RuntimeException|MethodInvocationException|InvalidOperationException)\b/)?.[0]??'unclassified'}));
 const line=result.stdout.split(/\r?\n/).findLast(line=>line.startsWith('{'));assert.ok(line);return JSON.parse(line);
}
try {
 for(const kind of ['canonical','namespace_and_quotes','paired_elements']) {
  const zip=await JSZip.loadAsync(readFileSync(prior.input));
  for(const name of Object.keys(zip.files).filter(name=>name.startsWith('docProps/'))) zip.remove(name);
  const packageRels=await zip.file('_rels/.rels')!.async('string');zip.file('_rels/.rels',packageRels.replace(/<Relationship\b[^>]*Type="[^"]*\/(?:metadata\/core-properties|extended-properties|custom-properties|thumbnail)"[^>]*\/>/g,''));
  let body=await zip.file('word/document.xml')!.async('string');
  body=body.replace('</w:body>',`<w:p><w:hyperlink xmlns:r="${officeRel}" r:id="rIdSyntheticTarget"><w:r><w:t>合成链接</w:t></w:r></w:hyperlink></w:p></w:body>`);zip.file('word/document.xml',body);
  let rels=await zip.file('word/_rels/document.xml.rels')!.async('string');
  rels=rels.replace('</Relationships>',`<Relationship Id="rIdSyntheticTarget" Type="${officeRel}/hyperlink" TargetMode="External" Target="https://example.invalid/${marker}"/></Relationships>`);
  if(kind==='namespace_and_quotes') rels=rels.replace(`xmlns="${relNs}"`,`xmlns:pkg="${relNs}"`).replace(/<(\/?)(Relationships|Relationship)\b/g,'<$1pkg:$2').replace(/="([^"<>]*)"/g,"='$1'");
  if(kind==='paired_elements') rels=rels.replace(/<Relationship\b([^>]*)\/>/g,'<Relationship$1></Relationship>');
  zip.file('word/_rels/document.xml.rels',rels);
  let types=await zip.file('[Content_Types].xml')!.async('string');
  types=types.replace(/<Override\b[^>]*PartName="\/docProps\/[^"]*"[^>]*\/>/g,'');
  if(kind==='namespace_and_quotes') types=types.replace(`xmlns="${typesNs}"`,`xmlns:ct="${typesNs}"`).replace(/<(\/?)(Types|Override|Default)\b/g,'<$1ct:$2').replace(/="([^"<>]*)"/g,"='$1'");
  zip.file('[Content_Types].xml',types);
  const bytes=await zip.generateAsync({type:'nodebuffer'}),input=join(root,`${kind}.docx`),output=join(root,`${kind}.sanitized.docx`);writeFileSync(input,bytes);
  const sourceOpen=office(input);assert.equal(sourceOpen.ok,true,'actual source opened');assert.equal(sourceOpen.externalOriginal,true,'actual source has the injected hyperlink');
  const result=await scrubDocxBuffer(bytes,engine,{removeHeaderFooter:true,removeComments:true});writeFileSync(output,result.docx);
  const out=await JSZip.loadAsync(result.docx);let originalAbsent=true;
  for(const name of Object.keys(out.files).filter(name=>!out.files[name]!.dir&&(name.endsWith('.xml')||name.endsWith('.rels')))) if((await out.file(name)!.async('string')).includes(marker)) originalAbsent=false;
  const opened=office(output);
  const row={kind,sourceOpened:sourceOpen.ok,sourceContainsExternal:sourceOpen.externalOriginal,outputOpened:opened.ok,displayTextKept:opened.visibleText,outputExternalOriginal:opened.externalOriginal,originalAbsent,sourceUnchanged:Buffer.from(bytes).equals(readFileSync(input)),packageSurfaces:result.writeback.packageSurfaces,application:opened.application};results.push(row);
 }
 console.log(JSON.stringify({mechanismAndNativeOfficeOnly:true,productionRelease:false,results},null,2));
 if(results.some((result:any)=>!result.outputOpened||!result.displayTextKept||result.outputExternalOriginal||!result.originalAbsent||!result.sourceUnchanged)) process.exitCode=1;
} finally {await engine.dispose();}
