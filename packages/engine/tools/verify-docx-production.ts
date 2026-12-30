import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { createEngine } from '../src/engine.ts';
import { scrubDocxBuffer } from '../src/writeback/docx.ts';

const root=mkdtempSync(join(tmpdir(),'lca-modern-office-'));
const input=join(root,'input.docx'),output=join(root,'output.docx');
function office(body:string):any {
 const script=`$ErrorActionPreference='Stop';$w=$null;$r=@{ok=$false};try{$w=New-Object -ComObject Word.Application;$w.Visible=$false;$w.DisplayAlerts=0;$w.AutomationSecurity=3;$r.application=@{name=$w.Name;path=$w.Path;version=$w.Version};${body}}catch{$r.error=$_.Exception.GetType().FullName}finally{if($null -ne $w){try{$w.Quit()}catch{$r.quitFailed=$true}}};$r|ConvertTo-Json -Depth 5 -Compress`;
 const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',timeout:120000});
 assert.equal(result.status,0,'actual Office child completed');
 const line=result.stdout.trim().split(/\r?\n/).findLast(line=>line.startsWith('{'));assert.ok(line,'Office returned observations');return JSON.parse(line);
}
const quote=(s:string)=>s.replace(/'/g,"''");
const engine=createEngine({mode:'full',ner:false});
try {
 const created=office(`$d=$w.Documents.Add();$d.Content.Text='合成合同。金额100元。'+[char]13;$d.Range(0,4).Font.Bold=-1;$d.Footnotes.Add($d.Range(2,2),[Type]::Missing,'脚注电话13912345678')|Out-Null;$d.Endnotes.Add($d.Range(4,4),[Type]::Missing,'尾注电话13512345678')|Out-Null;$d.Sections.Item(1).Headers.Item(1).Range.Text='页眉电话13712345678';$d.Sections.Item(1).Footers.Item(1).Range.Text='页脚电话13312345678';$d.SaveAs2('${quote(input)}',12);$d.Close($false);$r.ok=$true`);
 assert.equal(created.ok,true,'actual Office generated document');
 const fixture=await JSZip.loadAsync(readFileSync(input));
 fixture.file("docProps/custom.xml",'<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="SyntheticPropertyIdentity"><vt:lpwstr>SyntheticCustomIdentity</vt:lpwstr></property></Properties>');
 const core=await fixture.file("docProps/core.xml")!.async("string");fixture.file("docProps/core.xml",core.replace(/<dc:creator>[^<]*<\/dc:creator>/,'<dc:creator>SyntheticAuthorIdentity</dc:creator>'));
 const contentTypes=await fixture.file('[Content_Types].xml')!.async('string');fixture.file('[Content_Types].xml',contentTypes.replace('</Types>','<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>'));
 const rootRels=await fixture.file('_rels/.rels')!.async('string');fixture.file('_rels/.rels',rootRels.replace('</Relationships>','<Relationship Id="syntheticCustomProperties" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>'));
 writeFileSync(input,await fixture.generateAsync({type:"uint8array"}));
 const original=readFileSync(input);
 const scrub=await scrubDocxBuffer(original,engine,{removeComments:true,removeWatermark:true});writeFileSync(output,scrub.docx);
 const zip=await JSZip.loadAsync(scrub.docx);
 const rels=await zip.file('word/_rels/document.xml.rels')!.async('string');
 const types=await zip.file('[Content_Types].xml')!.async('string');
 assert.ok(rels.includes('header'));assert.ok(rels.includes('footer'));assert.ok(types.includes('header'));assert.ok(types.includes('footer'));
 assert.equal(Object.keys(zip.files).filter(path=>!zip.files[path]!.dir&&path.startsWith('docProps/')).length,0);
 assert.equal(scrub.writeback.additionalStories?.parts,2);assert.equal(scrub.writeback.additionalStories.residualHits,0);
 for(const name of Object.keys(zip.files).filter(path=>path.endsWith('.xml')||path.endsWith('.rels'))) {
  const xml=await zip.file(name)!.async('string');
  for(const original of ['13912345678','13512345678','13712345678','13312345678','SyntheticAuthorIdentity','SyntheticCustomIdentity'])assert.ok(!xml.includes(original),'declared hidden surface absent from all XML parts');
 }
 const opened=office(`$d=$w.Documents.Open('${quote(output)}',$false,$true);$r.footnote=($d.Footnotes.Item(1).Range.Text.Contains('********'));$r.endnote=($d.Endnotes.Item(1).Range.Text.Contains('********'));$r.header=($d.Sections.Item(1).Headers.Item(1).Range.Text.Contains('********'));$r.footer=($d.Sections.Item(1).Footers.Item(1).Range.Text.Contains('********'));$r.amount=$d.Content.Text.Contains('100元');$r.bold=($d.Range(0,2).Font.Bold -eq -1);$r.ok=$true;$d.Close($false)`);
 assert.equal(opened.ok,true,'actual Office reopened output');for(const key of ['footnote','endnote','header','footer','amount','bold'])assert.equal(opened[key],true,`actual Office view: ${key}`);
 assert.deepEqual(readFileSync(input),original,'source not changed');
 console.log(JSON.stringify({actualOfficeGenerated:true,actualOfficeReopened:true,application:created.application,checks:opened,packageRelationshipsPreserved:true,allXmlOriginalsAbsent:true,sourceUnchanged:true,writeback:scrub.writeback,recognitionQuality:'NOT_ASSESSED',productionRelease:false},null,2));
} finally {await engine.dispose();rmSync(root,{recursive:true,force:true});}
