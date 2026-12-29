// Synthetic document review followed by a recipient opening the delivered files.
// Do not print input strings, file paths, extracted content or reviewer secrets.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

async function sheet() {
  const book = new ExcelJS.Workbook();
  book.creator = book.lastModifiedBy = marker;
  const s = book.addWorksheet('价款');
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

async function exercise(format:'docx'|'xlsx', input:Buffer) {
  const root = mkdtempSync(join(tmpdir(),'lca-recipient-'));
  const engine = createEngine({mode:'alias',ner:true,customRules:compileCustomRules({...emptyRulesStore(),blacklist:[marker]})});
  const before = hash(input), ledger = new CodeLedger(format);
  try {
    const doc = await prepareDocumentReview(input,engine,ledger,format);
    try {
      if(doc.images) {
        await doc.images.detect(engine,{vaultRoot:root});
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
        const validation=s.getCell('B4').dataValidation;
        result.validation = validation?.type==='list'&&JSON.stringify(validation).includes('其他')&&!JSON.stringify(validation).includes(marker);
      }
      console.log(JSON.stringify({format,...result}));
      if(!Object.values(result).every(Boolean)) process.exitCode=1;
    } finally { await doc.images?.dispose(); }
  } finally { await engine.dispose(); rmSync(root,{recursive:true,force:true}); }
}

await exercise('xlsx',await sheet());
await exercise('docx',await word());
