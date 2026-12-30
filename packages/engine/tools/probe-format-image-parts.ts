import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEngine } from '../src/engine.ts';
import { CodeLedger } from '../src/ledger/ledger.ts';
import { prepareDocumentReview } from '../src/review/document.ts';
import { ReviewSession } from '../src/review/session.ts';
import { ReviewArchive } from '../src/review/archive.ts';

const relNs='http://schemas.openxmlformats.org/package/2006/relationships';
const typeNs='http://schemas.openxmlformats.org/package/2006/content-types';
const imageType='http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
export type FixtureKind='text'|'hyperlink'|'standard'|'relocated'|'relationship-only'|'override-only'|'prefixed';

/** Synthetic text and one identical PNG; never opens an Office application. */
export async function imagePartFixture(format:'docx'|'xlsx',kind:FixtureKind) {
 let zip:JSZip;
 const folder=format==='docx'?'word':'xl';
 if(format==='docx') {
  zip=new JSZip();
  zip.file('[Content_Types].xml',`<Types xmlns="${typeNs}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file('_rels/.rels',`<Relationships xmlns="${relNs}"><Relationship Id="office" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>合成格式回归正文。</w:t></w:r></w:p></w:body></w:document>');
 } else {
  const workbook=new ExcelJS.Workbook();
  workbook.addWorksheet('合成表').getCell('A1').value=kind==='hyperlink'?{text:'合成普通链接',hyperlink:'https://example.invalid/reference'}:'合成格式回归正文。';
  zip=await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
 }
 const relPath=format==='docx'?'word/_rels/document.xml.rels':'xl/worksheets/_rels/sheet1.xml.rels';
 if(kind==='hyperlink'&&format==='docx') {
  const raw=await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml',raw.replace('</w:body>','<w:p><w:hyperlink r:id="link"><w:r><w:t>合成普通链接</w:t></w:r></w:hyperlink></w:p></w:body>'));
  zip.file(relPath,`<Relationships xmlns="${relNs}"><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.invalid/reference" TargetMode="External"/></Relationships>`);
 }
 if(kind!=='text'&&kind!=='hyperlink') {
  const part=kind==='standard'?`${folder}/media/image1.png`:kind==='relationship-only'||kind==='override-only'?`${folder}/photo.bin`:`${folder}/photo.png`;
  zip.file(part,png);
  let types=await zip.file('[Content_Types].xml')!.async('string');
  types=types.replace('</Types>',kind==='relationship-only'?'<Default Extension="bin" ContentType="application/octet-stream"/></Types>':kind==='override-only'?`<Override PartName="/${part}" ContentType="image/png"/></Types>`:'<Default Extension="png" ContentType="image/png"/></Types>');
  zip.file('[Content_Types].xml',types);
  if(kind!=='override-only') {
   const target=format==='docx'?part.slice(5):'../'+part.slice(3);
   const rel=`<Relationship Id="picture" Type="${imageType}" Target="${target}"/>`;
   zip.file(relPath,`<Relationships xmlns="${relNs}">${rel}</Relationships>`);
   if(format==='xlsx') {
    const raw=await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    zip.file('xl/worksheets/sheet1.xml',raw.replace('</worksheet>','<picture r:id="picture"/></worksheet>'));
   }
  }
  if(kind==='prefixed') {
   const raw=await zip.file(relPath)!.async('string');
   zip.file(relPath,raw.replace(/<(\/?)(Relationships|Relationship)\b/g,'<$1p:$2').replace(`xmlns="${relNs}"`,`xmlns:p="${relNs}"`).replace('/image"','/im&#97;ge"').replace(/"/g,"'"));
   zip.file('[Content_Types].xml',types.replace(/<(\/?)(Types|Default|Override)\b/g,'<$1c:$2').replace(`xmlns="${typeNs}"`,`xmlns:c="${typeNs}"`).replace('image/png','im&#97;ge/png'));
  }
 }
 return zip.generateAsync({type:'nodebuffer'});
}

async function main() {
 const root=resolve(process.argv[2]??'施工门禁/prod-format-before');mkdirSync(root,{recursive:true});
 const engine=createEngine({mode:'full',ner:false});const rows=[];
 try {
  for(const format of ['docx','xlsx'] as const) for(const kind of ['text','hyperlink','standard','relocated','relationship-only','override-only','prefixed'] as const) {
   const bytes=await imagePartFixture(format,kind),original=Buffer.from(bytes);writeFileSync(resolve(root,`${format}-${kind}.${format}`),bytes);
   const ledger=new CodeLedger(`synthetic-${format}-${kind}`);
   try {
    const prepared=await prepareDocumentReview(bytes,engine,ledger,format);
    const detection=await engine.detectText(prepared.text);
    const session=new ReviewSession({text:prepared.text,detection,mode:'full',ledger,archive:ReviewArchive.loadOrCreate(null,ledger.matterId)});
    const rendered=await prepared.render(session.buildPlan());
    const output=await JSZip.loadAsync(rendered.bytes);
    rows.push({format,kind,result:'accepted',imagePreserved:Object.keys(output.files).some(name=>name.endsWith('/photo.png')||name.endsWith('/photo.bin')),inputUnchanged:bytes.equals(original)});
   } catch(error) { rows.push({format,kind,result:error instanceof Error?error.message:'unknown'}); }
  }
 } finally {await engine.dispose();}
 writeFileSync(resolve(root,'results.json'),JSON.stringify(rows,null,2)+'\n');console.log(JSON.stringify(rows,null,2));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await main();
