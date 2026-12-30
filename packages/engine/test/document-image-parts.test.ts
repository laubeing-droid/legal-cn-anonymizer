import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { createEngine, type Engine } from '../src/engine.ts';
import { CodeLedger } from '../src/ledger/ledger.ts';
import { prepareDocumentReview } from '../src/review/document.ts';
import { imagePartFixture } from '../tools/probe-format-image-parts.ts';

for(const format of ['docx','xlsx'] as const) {
 for(const kind of ['standard','relocated','relationship-only','override-only','prefixed'] as const) {
  // 票32: a decodable word/media raster in a docx no longer rejects — it
  // enters the embedded-image review (covered by ticket32-docx-images.test).
  if(format==='docx'&&kind==='standard') continue;
  test(`${format}: ${kind} image part requires visual review before any engine call`,async()=>{
   const input=await imagePartFixture(format,kind),original=Buffer.from(input);
   const noEngine=new Proxy({} as Engine,{get(){throw new Error('engine_must_not_be_called');}});
   await assert.rejects(prepareDocumentReview(input,noEngine,new CodeLedger('synthetic-image'),format),new RegExp(`^Error: ${format}_payload_visual_review_required$`));
   assert.deepEqual(input,original);
  });
 }
 test(`${format}: prefixed, entity-encoded strict image relationship is recognized independently`,async()=>{
  const zip=await JSZip.loadAsync(await imagePartFixture(format,'prefixed'));
  const relPath=format==='docx'?'word/_rels/document.xml.rels':'xl/worksheets/_rels/sheet1.xml.rels';
  zip.file(relPath,(await zip.file(relPath)!.async('string')).replace('http://schemas.openxmlformats.org/officeDocument/2006/relationships/','http://purl.oclc.org/ooxml/officeDocument/relationships/'));
  zip.file('[Content_Types].xml',(await zip.file('[Content_Types].xml')!.async('string')).replace('im&#97;ge/png','application/octet-stream'));
  zip.file(format==='docx'?'word/photo.png':'xl/photo.png','synthetic declared image without a recognizable image header');
  await assert.rejects(prepareDocumentReview(await zip.generateAsync({type:'nodebuffer'}),{} as Engine,new CodeLedger('synthetic-strict'),format),new RegExp(`${format}_payload_visual_review_required`));
 });
 test(`${format}: prefixed image Default applies to a relocated part without an image relationship`,async()=>{
  const zip=await JSZip.loadAsync(await imagePartFixture(format,'prefixed'));
  zip.remove(format==='docx'?'word/_rels/document.xml.rels':'xl/worksheets/_rels/sheet1.xml.rels');
  zip.file(format==='docx'?'word/photo.png':'xl/photo.png','synthetic declared image without a recognizable image header');
  await assert.rejects(prepareDocumentReview(await zip.generateAsync({type:'nodebuffer'}),{} as Engine,new CodeLedger('synthetic-default'),format),new RegExp(`${format}_payload_visual_review_required`));
 });
 test(`${format}: image bytes with misleading declarations require visual review`,async()=>{
  const zip=await JSZip.loadAsync(await imagePartFixture(format,'relocated'));
  const relPath=format==='docx'?'word/_rels/document.xml.rels':'xl/worksheets/_rels/sheet1.xml.rels';
  zip.file(relPath,(await zip.file(relPath)!.async('string')).replace('/relationships/image','/relationships/syntheticUnclassified'));
  zip.file('[Content_Types].xml',(await zip.file('[Content_Types].xml')!.async('string')).replace('image/png','application/octet-stream'));
  const original=await zip.generateAsync({type:'nodebuffer'});
  await assert.rejects(prepareDocumentReview(original,{} as Engine,new CodeLedger('synthetic-unmarked'),format),new RegExp(`${format}_payload_visual_review_required`));
 });
 test(`${format}: ${format==='docx'?'synthetic font headers':'standard font styles'} remain available to text review`,async()=>{
  const engine=createEngine({mode:'full',ner:false});
  try {
   for(const header of format==='docx'?['00010000','4f54544f','774f4646','774f4632']:['styles']) {
    const zip=await JSZip.loadAsync(await imagePartFixture(format,'text'));
    if(format==='docx') zip.file('synthetic-font.bin',Buffer.from(header+'0000000000000000','hex'));
    else assert.ok((await zip.file('xl/styles.xml')!.async('string')).includes('<fonts'));
    const prepared=await prepareDocumentReview(await zip.generateAsync({type:'nodebuffer'}),engine,new CodeLedger('synthetic-font'),format);
    assert.ok(prepared.text.includes('合成格式回归正文'));
   }
  } finally {await engine.dispose();}
 });
 for(const kind of ['text','hyperlink'] as const) {
  test(`${format}: ordinary ${kind} remains available to text review`,async()=>{
   const engine=createEngine({mode:'full',ner:false});
   try {
    const zip=await JSZip.loadAsync(await imagePartFixture(format,kind));
    // An unused Default does not mean the package contains an image.
    zip.file('[Content_Types].xml',(await zip.file('[Content_Types].xml')!.async('string')).replace('</Types>','<Default Extension="png" ContentType="image/png"/></Types>'));
    const prepared=await prepareDocumentReview(await zip.generateAsync({type:'nodebuffer'}),engine,new CodeLedger('synthetic-normal'),format);
    assert.ok(prepared.text.includes('合成'));
   } finally {await engine.dispose();}
  });
 }
}

test('docx: 票32 — a decodable word/media raster enters the embedded-image review instead of rejecting',async()=>{
 const engine=createEngine({mode:'full',ner:false});
 try{
  const zip=await JSZip.loadAsync(await imagePartFixture('docx','standard'));
  // The old fixture PNG carries a valid header but corrupt data — it must
  // keep failing closed by name, so swap in a genuinely decodable raster.
  const valid=await (await import('sharp')).default({create:{width:2,height:2,channels:3,background:'#ffffff'}}).png().toBuffer();
  zip.file('word/media/image1.png',valid);
  const corrupt=await imagePartFixture('docx','standard');
  await assert.rejects(prepareDocumentReview(corrupt,engine,new CodeLedger('synthetic-corrupt'),'docx'),/^Error: docx_payload_visual_review_required$/);
  const input=await zip.generateAsync({type:'nodebuffer'}),original=Buffer.from(input);
  const prepared=await prepareDocumentReview(input,engine,new CodeLedger('synthetic-media'),'docx');
  assert.equal(prepared.images?.count,1);
  assert.deepEqual(prepared.images!.snapshot().images.map(image=>image.part),['word/media/image1.png']);
  assert.ok(prepared.text.includes('合成格式回归正文'));
  assert.deepEqual(input,original);
 }finally{await engine.dispose();}
});
