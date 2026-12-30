import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { PDFDocument } from '@cantoo/pdf-lib';
import { openPdf } from '../src/writeback/pdf-read.ts';
import { positionedText } from '../src/review/positioned-text.ts';
import { pageTerms } from '../src/review/page-terms.ts';
import { prepareVisualReview } from '../src/review/visual.ts';
import { lineSource } from '../src/ocr/crop.ts';

test('plain vector lines have positions, mixed graphics and split runs still require OCR', async () => {
  const doc=await PDFDocument.create();
  doc.addPage([320,480]).drawText('Case 123',{x:24,y:300,size:16});
  const mixed=doc.addPage([320,480]);
  mixed.drawRectangle({x:80,y:140,width:50,height:80});
  mixed.drawText('Case 123',{x:24,y:300,size:16});
  const source=await openPdf(await doc.save());
  try {
    const plain=source.items.filter(item=>item.pageIndex===0);
    const native=await positionedText(source,0,plain,2);
    assert.equal(native?.text,'Case 123');
    assert.equal(native?.lines[0]!.box.x0,48);
    assert.equal(await positionedText(source,1,source.items.filter(item=>item.pageIndex===1),2),undefined);
    assert.equal(await positionedText(source,0,[...plain,...plain],2),undefined);
  } finally { await source.destroy(); }
});

test('both detection and recipient readback cover a folded term across pages without hiding the date', () => {
  const page=(text:string)=>({text,lineStarts:[0],lines:[{
    text,score:1,box:{x0:0,y0:0,x1:240,y1:30},angleFlipped:false,alternatives:[],
  }]});
  const pages=[page('收款方春'),page('江\u200b 商贸'),page('有限公司 2025年'),page('条款')];
  for (const readback of [false,true]) {
    const hits=pageTerms(pages,['春江商贸有限公司'],readback);
    assert.deepEqual([...hits.keys()],[0,1,2]);
    assert.equal(hits.get(0)![0]!.x0,180);
    assert.equal(hits.get(1)![0]!.x1,240);
    assert.ok(hits.get(2)![0]!.x1<150);
    assert.equal(pageTerms([page('收款方'),page('2025年')],['春江商贸有限公司'],readback).size,0);
  }
});

test('line reuse is keyed by exact shape and pixels and independent of crop position',async()=>{
  const pixels=Buffer.alloc(4*2*3,220);
  pixels[0]=0;
  const src=await lineSource(await sharp(pixels,{raw:{width:4,height:2,channels:3}}).png().toBuffer());
  const key=(x0:number,y0:number,width=2,height=1)=>src({x0,y0,x1:x0+width,y1:y0+height},true).fingerprint;
  assert.notEqual(key(0,0),key(1,0));
  assert.equal(key(1,0),key(2,1));
  assert.notEqual(key(1,0),key(1,0,1,2));
  assert.throws(()=>key(3,1),/crop_invalid/);
});

test('a cached preview cannot be mutated externally and redo never restores a signature',async()=>{
  const bytes=await sharp({create:{width:60,height:40,channels:3,background:'#ffffff'}}).png().toBuffer();
  const review=await prepareVisualReview(bytes,{format:'image'});
  try {
    const box={x:3,y:2,width:8,height:6,shape:'rect'} as const;
    const read=()=>review.snapshot().pages[0]!;
    const edit=(op:string)=>review.decision({op,page:0,revision:read().revision,...(op==='add'?{box}:{})});
    edit('add');
    await review.original(0);
    const first=await review.preview(0,read().revision);
    const expected=Buffer.from(first.image);
    first.image.fill(0);
    assert.ok(expected.equals((await review.preview(0,read().revision)).image));
    edit('confirm');
    edit('undo');
    assert.equal(read().canRedo,true);
    assert.equal(read().boxes.length,0);
    edit('redo');
    assert.equal(read().confirmed,false);
    assert.equal(read().previewed,false);
    assert.equal(read().boxes.length,1);
    assert.throws(()=>edit('confirm'),/preview_required/);
    edit('undo');
    edit('add');
    assert.throws(()=>edit('redo'),/redo_empty/);
  }finally{await review.dispose();}
});
