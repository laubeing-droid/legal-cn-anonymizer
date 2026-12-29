// Synthetic document review followed by a recipient opening the delivered files.
// Do not print input strings, file paths, extracted content or reviewer secrets.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import sharp from 'sharp';
import { createEngine } from '../src/engine.ts';
import { CodeLedger } from '../src/ledger/ledger.ts';
import { compileCustomRules, emptyRulesStore } from '../src/rules/custom.ts';
import { ReviewArchive } from '../src/review/archive.ts';
import { ReviewSession } from '../src/review/session.ts';
import { prepareDocumentReview } from '../src/review/document.ts';
import { saveReviewApproval, verifyReviewApproval } from '../src/review/approval.ts';

import { buildDoc97Sample, buildXls97Sample } from './legacy-samples.ts';
import { parseCfb, rootStream } from '../src/writeback/cfb.ts';
import { extractCellText } from '../src/writeback/xls97.ts';
import { extractDocText, parseClx, parseFib } from '../src/writeback/word97.ts';

const marker = 'CaseField_0479', amount = 17540.34, day = '2025年9月8日';
const hash = (x:Uint8Array) => createHash('sha256').update(x).digest('hex');
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';

async function word() {
  const zip = new JSZip();
  const image = await sharp({create:{width:480,height:160,channels:3,background:'#f6f6f6'}})
    .withMetadata({exif:{IFD0:{ImageDescription:marker}}}).png().toBuffer();
  zip.file('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Default Extension="png" ContentType="image/png"/>
    <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
    </Types>`);
  zip.file('_rels/.rels',`<Relationships xmlns="${rel}"><Relationship Id="office" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels',`<Relationships xmlns="${rel}"><Relationship Id="rId1" Type="${r}/image" Target="media/image1.png"/><Relationship Id="rId2" Type="${r}/settings" Target="settings.xml"/></Relationships>`);
  zip.file('word/document.xml',`<w:document xmlns:w="${w}" xmlns:r="${r}"
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
    xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
    <w:p><w:r><w:t>${marker}，应付款人民币${amount}元，${day}。</w:t></w:r>
    <!--${marker}--><w:del w:id="1" w:author="${marker}"><w:r><w:delInstrText>${marker}</w:delInstrText></w:r></w:del>
    <w:fldSimple w:instr=" HYPERLINK &quot;https://synthetic.invalid/${marker}&quot; "><w:r><w:t>附件</w:t></w:r></w:fldSimple>
    <w:r><w:drawing><wp:inline><wp:extent cx="4572000" cy="1524000"/><wp:docPr id="1" name="${marker}.png" descr="${marker}" title="${marker}"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>
    <pic:nvPicPr><pic:cNvPr id="1" name="图1"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
    <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4572000" cy="1524000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
    </pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>
    </w:p></w:body></w:document>`);
  zip.file('word/settings.xml',`<w:settings xmlns:w="${w}"><w:docVars><w:docVar w:name="${marker}" w:val="${marker}"/></w:docVars></w:settings>`,{comment:marker});
  zip.file('word/media/image1.png', Buffer.concat([image,Buffer.from(marker)]));
  return zip.generateAsync({type:'nodebuffer',comment:marker});
}

async function sheet(withImage:boolean) {
  const book = new ExcelJS.Workbook();
  book.creator = book.lastModifiedBy = marker;
  const s = book.addWorksheet('价款');
  if(withImage){
    const buffer=await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160"><rect width="480" height="160" fill="white"/><text x="60" y="86" font-family="sans-serif" font-size="38">${marker}</text></svg>`))
      .withMetadata({exif:{IFD0:{ImageDescription:marker}}}).png().toBuffer();
    s.addImage(book.addImage({buffer:buffer as unknown as ExcelJS.Buffer,extension:'png'}),'D3:J10');
  }
  s.getCell('A1').value = marker;
  s.getCell('A2').value = amount;
  s.getCell('A3').value = {formula:'SUM(A2)',result:amount};
  s.getCell('A4').value = {formula:'"'+marker+'"',result:marker};
  s.getCell('B2').value = day;
  s.getCell('B3').note = marker;
  s.headerFooter.oddHeader = '&L'+marker;
  s.getCell('B4').dataValidation = {type:'list',allowBlank:true,formulae:['"'+marker+',其他"'],
    showErrorMessage:true,error:marker,errorTitle:marker,showInputMessage:true,prompt:marker,promptTitle:marker};
  book.addWorksheet('归档',{state:'veryHidden'}).getCell('D1').value = marker;
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function exercise(format:'docx'|'xlsx'|'doc'|'xls', input:Buffer) {
  const root = mkdtempSync(join(tmpdir(),'lca-recipient-'));
  const engine = createEngine({mode:'alias',ner:true,customRules:compileCustomRules({...emptyRulesStore(),blacklist:[marker]})});
  const before = hash(input), ledger = new CodeLedger(format);
  try {
    const doc = await prepareDocumentReview(input,engine,ledger,format);
    try {
      if(doc.images) {
        await doc.images.detect(engine,{vaultRoot:root});
        const first=doc.images.snapshot().images[0]!;
        if(format==='xlsx'){
          doc.images.decision({op:'add',image:0,revision:first.revision,box:{x:42,y:32,width:374,height:80,shape:'rect'}});
          doc.images.decision({op:'undo',image:0,revision:first.revision+1});
          doc.images.decision({op:'redo',image:0,revision:first.revision+2});
        }
        const v=doc.images.snapshot().images[0]!;
        await doc.images.original(0);
        await doc.images.preview(0,v.revision);
        doc.images.decision({op:'confirm',image:0,revision:v.revision});
      }
      const detection = doc.detect ? await doc.detect((t,o)=>engine.detectText(t,o)) : await engine.detectText(doc.text);
      assert.ok(detection.ner.available);
      const session = new ReviewSession({text:doc.text,detection,mode:'alias',ledger,archive:ReviewArchive.loadOrCreate(null,format)});
      for(const view of session.spansView().filter(v=>v.status==='active')) session.confirm(view.index);
      const plan = session.buildPlan(), rendered = await doc.render(plan);
      const decision = {plan,images:rendered.imagePlan};
      saveReviewApproval(root,input,rendered.bytes,decision,format);
      const path = join(root,'candidate.'+format);
      writeFileSync(path,rendered.bytes,{flag:'wx'});
      const out = readFileSync(path);
      verifyReviewApproval(root,input,out,decision,format);
      const deliver=(result:Record<string,boolean>)=>{
        console.log(JSON.stringify({format,...result}));
        if(!Object.values(result).every(Boolean)){process.exitCode=1;return;}
        const dir=process.argv.find(a=>a.startsWith('--copies='))?.slice(9);
        if(dir){
          mkdirSync(dir,{recursive:true});
          writeFileSync(join(dir,'synthetic.'+format),out,{flag:'wx'});
        }
      };
      if(format==='doc'||format==='xls'){
        const {root:cfb}=parseCfb(out);
        let text:string,amountPreserved=false;
        if(format==='doc'){
          const doc=rootStream(cfb,'WordDocument')!,table=rootStream(cfb,'0Table','1Table')!;
          const fib=parseFib(doc,table.length);
          text=extractDocText(doc,parseClx(table,fib.fcClx,fib.lcbClx),fib.lw[3]!).text;
          amountPreserved=text.includes(String(amount));
        }else{
          const stream=Buffer.from(rootStream(cfb,'Workbook')!);
          text=extractCellText(stream);
          // NUMBER is binary, never part of extractCellText. Walk the
          // delivered BIFF stream independently to find B2 and read IEEE64.
          for(let p=0;p+4<=stream.length;){
            const id=stream.readUInt16LE(p),len=stream.readUInt16LE(p+2);
            if(id===0x0203&&len===14&&stream.readUInt16LE(p+4)===1&&stream.readUInt16LE(p+6)===1)
              amountPreserved=stream.readDoubleLE(p+10)===amount;
            p+=4+len;
          }
        }
        deliver({
          sourceUnchanged:hash(input)===before,
          cleanText:!text.includes(marker),cleanBinary:!out.includes(marker)&&!out.includes(Buffer.from(marker,'utf16le')),
          facts:amountPreserved&&text.includes(day),
        });
        return;
      }
      const zip = await JSZip.loadAsync(out,{checkCRC32:true});
      const parts = Object.values(zip.files).filter(f=>!f.dir);
      const result: Record<string,boolean> = {
        sourceUnchanged:hash(input)===before,
        cleanZipComments:!(zip as JSZip & {comment?:string}).comment?.includes(marker)&&parts.every(f=>!f.comment?.includes(marker)),
        cleanPartNames:parts.every(f=>!f.name.includes(marker)),
        cleanAllPayloads:(await Promise.all(parts.map(f=>f.async('nodebuffer')))).every(b=>!b.includes(marker)),
      };
      if(format==='docx'){
        const xml = await zip.file('word/document.xml')!.async('string');
        const image = await zip.file('word/media/image1.png')!.async('nodebuffer');
        const meta=await sharp(image).metadata();
        result.cleanImage = !image.includes(marker)&&!meta.exif;
        result.imagePreserved = meta.width===480&&meta.height===160;
        result.cleanRevisions = !xml.includes('<w:delInstrText>'+marker);
        result.cleanField = !xml.includes('synthetic.invalid/'+marker);
        result.cleanDrawing = !xml.includes('name="'+marker)&&!xml.includes('descr="'+marker)&&!xml.includes('title="'+marker);
        result.cleanXmlNotes = !xml.includes('<!--'+marker);
        result.cleanDocVars = !(await zip.file('word/settings.xml')!.async('string')).includes(marker);
        result.facts = xml.includes(String(amount))&&xml.includes(day)&&xml.includes('附件');
      } else {
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(out as unknown as Parameters<typeof book.xlsx.load>[0]);
        const s=book.getWorksheet('价款')!;
        result.facts = s.getCell('A2').value===amount&&s.getCell('B2').value===day;
        result.formula = s.getCell('A3').formula==='SUM(A2)'&&s.getCell('A3').result===amount;
        result.hidden = book.getWorksheet('归档')?.state==='veryHidden'&&!book.getWorksheet('归档')?.getCell('D1').text.includes(marker);
        if(doc.images){
          const photo=await zip.file('xl/media/image1.png')!.async('nodebuffer');
          const {data,info}=await sharp(photo).raw().toBuffer({resolveWithObject:true});
          result.cleanPhoto=!(await sharp(photo).metadata()).exif&&!photo.includes(marker);
          result.anchor=s.getImages()[0]?.range.tl.nativeCol===3&&s.getImages()[0]?.range.tl.nativeRow===2;
          result.boxBlack=data[(80*info.width+125)*info.channels]===0&&data[0]===255;
        }
        const validation=s.getCell('B4').dataValidation;
        result.validation = validation?.type==='list'&&JSON.stringify(validation).includes('其他')&&!JSON.stringify(validation).includes(marker);
      }
      deliver(result);
    } finally { await doc.images?.dispose(); }
  } finally { await engine.dispose(); rmSync(root,{recursive:true,force:true}); }
}

if(!process.argv.includes('--legacy-only')){
  await exercise('xlsx',await sheet(process.argv.includes('--images')));
  await exercise('docx',await word());
}
if(process.argv.includes('--legacy-only')||process.argv.includes('--legacy')){
  await exercise('doc',Buffer.from(buildDoc97Sample({
    paragraphs:[`原告${marker}，应付款人民币${amount}元。`,`裁判日${day}。`],
    splitPiece:true,
  })));
  await exercise('xls',Buffer.from(buildXls97Sample([{name:'价款',cells:[
    {row:0,col:0,kind:'labelsst',value:marker},
    {row:1,col:0,kind:'label',value:marker},
    {row:1,col:1,kind:'number',value:amount},
    {row:1,col:2,kind:'labelsst',value:day},
  ]}])));
}
