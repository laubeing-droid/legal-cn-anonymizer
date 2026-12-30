import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { sheetImageLayout,verifyPackageTerms } from '../src/review/recipient.ts';
import { prepareDocumentReview } from '../src/review/document.ts';
import { CodeLedger } from '../src/ledger/ledger.ts';
import { createEngine } from '../src/engine.ts';

test('recipient checks hidden text, fields, relationships, archive comments and names independently',async()=>{
  const terms=['春江商贸'];
  for(const [name,value] of [
    ['word/charts/chart1.xml','<chart><v>春江</v><v>&#x5546; 贸</v></chart>'],
    ['word/styles.xml','<style name="春江\n商贸"/>'],
    ['word/settings.xml','<settings><![CDATA[春江商贸]]></settings>'],
    ['word/_rels/document.xml.rels','<Relationship Target="'+encodeURIComponent(terms[0]!)+'"/>'],
    ['word/media/春江商贸.jpeg',''],
  ] as const){
    const zip=new JSZip();
    zip.file(name,value);
    await assert.rejects(verifyPackageTerms(zip,terms),/required_term_remaining/);
  }
  const zip=new JSZip();
  zip.file('word/document.xml','<body/>',{comment:terms[0]});
  await assert.rejects(verifyPackageTerms(zip,terms),/required_term_remaining/);
});

test('worksheet pictures require review and preserve anchor coordinates, unsupported shapes remain blocked',async()=>{
  const book=new ExcelJS.Workbook(),s=book.addWorksheet('价款');
  s.getCell('A1').value='合成材料';
  const buffer=await sharp({create:{width:200,height:88,channels:3,background:'#f5f5f5'}}).png().toBuffer();
  s.addImage(book.addImage({buffer:buffer as unknown as ExcelJS.Buffer,extension:'png'}),'B2:D5');
  const bytes=Buffer.from(await book.xlsx.writeBuffer());
  const engine=createEngine({mode:'full',ner:false});
  try {
    const prepared=await prepareDocumentReview(bytes,engine,new CodeLedger('synthetic-image'),'xlsx');
    assert.equal(prepared.images?.count,1);
    assert.throws(()=>prepared.images?.assertAllConfirmed(),/must_be_confirmed/);
    await prepared.images?.dispose();
    const zip=await JSZip.loadAsync(bytes),path='xl/drawings/drawing1.xml';
    const layout=await sheetImageLayout(zip);
    const xml=await zip.file(path)!.async('string');
    zip.file(path,xml.replace('<xdr:row>1','<xdr:row>3'));
    assert.notEqual(await sheetImageLayout(zip),layout);
    zip.file(path,xml.replace('<xdr:pic>','<xdr:sp/><xdr:pic>'));
    await assert.rejects(prepareDocumentReview(await zip.generateAsync({type:'nodebuffer'}),engine,new CodeLedger('synthetic-image'),'xlsx'),/xlsx_payload_visual_review_required/);
  } finally {await engine.dispose();}
});

test('BIFF adjacent LABEL and LABELSST fragments both take the same user-required term',async()=>{
  const {buildXls97Sample}=await import('../tools/legacy-samples.ts');
  const {compileCustomRules,emptyRulesStore}=await import('../src/rules/custom.ts');
  const {extractCellText}=await import('../src/writeback/xls97.ts');
  const {parseCfb,rootStream}=await import('../src/writeback/cfb.ts');
  const input=buildXls97Sample([{name:'价款',cells:[
    {row:0,col:0,kind:'labelsst',value:'春江商'},
    {row:0,col:1,kind:'label',value:'贸有限公司'},
    {row:0,col:2,kind:'label',value:'2025年9月8日'},
  ]}]);
  const ledger=new CodeLedger('synthetic-biff'),engine=createEngine({mode:'full',ner:false,
    customRules:compileCustomRules({...emptyRulesStore(),blacklist:['春江商贸有限公司']})});
  try{
    const prepared=await prepareDocumentReview(input,engine,ledger,'xls');
    const detection=await prepared.detect!((t,o)=>engine.detectText(t,o));
    const {ReviewSession}=await import('../src/review/session.ts');
    const {ReviewArchive}=await import('../src/review/archive.ts');
    const session=new ReviewSession({text:prepared.text,detection,mode:'full',ledger,archive:ReviewArchive.loadOrCreate(null,'synthetic-biff')});
    for(const v of session.spansView().filter(v=>v.status==='active'))session.confirm(v.index);
    const {spans}=session.buildPlan();
    assert.ok(spans.length>=2);
    await assert.rejects(prepared.render({spans:spans.slice(1)}),/xls97_required_term_remaining/);
    const rendered=await prepared.render({spans});
    const values=extractCellText(rootStream(parseCfb(rendered.bytes).root,'Workbook')!).split('\t');
    assert.ok(values[0]&&!values[0].includes('春江商'));
    assert.ok(values[1]&&!values[1].includes('贸有限公司'));
    assert.equal(values[2],'2025年9月8日');
  }finally{await engine.dispose();}
});
