import { tmpdir } from "node:os";
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import sharp from 'sharp';
import {PDFDocument,PDFName,PDFString,degrees,rgb} from '@cantoo/pdf-lib';
import {createEngine} from '../src/engine.ts';
import {prepareVisualReview,renderVisualPage,rebuildVisualPdf,startVisualReviewServer} from '../src/review/visual.ts';
import {openPdf} from '../src/writeback/pdf-read.ts';
import {inspectPdfHidden} from '../src/writeback/pdf.ts';

const root=mkdtempSync(join(tmpdir(),'visual-mechanism-'));
const fixture=()=>sharp({create:{width:40,height:30,channels:3,background:'#a43010'}}).png().toBuffer();

test('visual: actual PNG mask burns pixels, preserves every outside byte, strips metadata and leaves input unchanged',async()=>{
 const input=await sharp(await fixture()).withMetadata({exif:{IFD0:{Artist:'Synthetic Artist'}}}).png().toBuffer(),original=Buffer.from(input),box={x:2,y:4,width:6,height:8,shape:'rect' as const},out=await renderVisualPage(input,[box]);
 assert.equal(input.equals(original),true);assert.equal(out.report.maskedPixels,48);assert.equal(out.report.outsideChanged,0);const {data,info}=await sharp(out.image).raw().toBuffer({resolveWithObject:true});assert.deepEqual([...data.subarray((5*info.width+3)*3,(5*info.width+3)*3+3)],[0,0,0]);assert.deepEqual([...data.subarray(0,3)],[164,48,16]);assert.equal((await sharp(out.image).metadata()).exif,undefined);
 await assert.rejects(renderVisualPage(input,[{...box,x:-1}]),/visual_box_invalid/);
});

test('visual: EXIF orientation is applied once before defining the shared pixel coordinates',async()=>{
 const pixels=Buffer.from([255,0,0,0,255,0,0,0,255,255,255,0,0,255,255,255,0,255]),input=await sharp(pixels,{raw:{width:2,height:3,channels:3}}).jpeg({quality:100}).withMetadata({orientation:6}).toBuffer(),session=await prepareVisualReview(input,{format:'image'});
 try{const page=session.snapshot().pages[0]!;assert.equal(page.width,3);assert.equal(page.height,2);const actual=await session.original(0),expected=await sharp(input).rotate().flatten({background:'#ffffff'}).removeAlpha().toColourspace('srgb').raw().toBuffer(),decoded=await sharp(actual).raw().toBuffer();assert.equal(decoded.equals(expected),true);const preview=await session.preview(0,0);assert.equal(preview.report.outsideChanged,0);assert.equal((await sharp(preview.image).metadata()).orientation,undefined);}finally{await session.dispose();}
});

test('visual: fractional API rectangles match the native outward-rounded solid pixel coverage',async()=>{
 const result=await renderVisualPage(await fixture(),[{x:1.25,y:2.75,width:3.1,height:4.2,shape:'rect'}]);assert.equal(result.report.maskedPixels,20);const {data,info}=await sharp(result.image).raw().toBuffer({resolveWithObject:true});for(const [x,y,black] of [[1,2,true],[4,6,true],[0,2,false],[5,6,false],[4,7,false]] as const){const pixel=data.subarray((y*info.width+x)*3,(y*info.width+x)*3+3);assert.equal(pixel.equals(Buffer.from([0,0,0])),black);}
});

test('visual: only actual current candidate previews can confirm, and adding/removing/restoring boxes invalidates the page',async()=>{
 const session=await prepareVisualReview(await fixture(),{format:'image'});
 try{assert.throws(()=>session.decision({op:'confirm',page:0,revision:0}),/actual_preview_required/);await session.original(0);await session.preview(0,0);session.decision({op:'confirm',page:0,revision:0});assert.equal(session.snapshot().pages[0]!.confirmed,true);session.decision({op:'add',page:0,revision:0,box:{x:1,y:2,width:5,height:6,shape:'rect'}});assert.equal(session.snapshot().pages[0]!.confirmed,false);await assert.rejects(session.preview(0,0),/preview_stale/);assert.throws(()=>session.decision({op:'confirm',page:0,revision:1}),/actual_preview_required/);await session.preview(0,1);session.decision({op:'confirm',page:0,revision:1});session.decision({op:'remove',page:0,revision:1,id:1});assert.equal(session.snapshot().pages[0]!.confirmed,false);assert.equal(session.snapshot().pages[0]!.boxes[0]!.decision,'keep');session.decision({op:'restore',page:0,revision:2,id:1});assert.equal(session.snapshot().pages[0]!.boxes[0]!.decision,'mask');await assert.rejects(session.renderApproved(),/perception_models_required/);}finally{await session.dispose();}
});

test('visual: actual PDF raster reconstruction preserves rotated fractional page sizes/order and removes hidden source objects',async()=>{
 const secret='SYNTHETIC-HIDDEN-13512345678',source=await PDFDocument.create(),first=source.addPage([100.25,200.5]),second=source.addPage([140.75,90.25]);first.setRotation(degrees(90));first.drawText(secret,{x:1,y:1,size:5});first.drawRectangle({x:0,y:0,width:100.25,height:200.5,color:rgb(1,0,0)});second.drawRectangle({x:0,y:0,width:140.75,height:90.25,color:rgb(0,0,1)});source.setAuthor('Synthetic Author');source.setTitle(secret);await source.attach(Buffer.from(secret),'synthetic.txt');source.addJavaScript('synthetic',`app.alert('${secret}')`);const metadata=source.context.register(source.context.stream(Buffer.from(`<xml>${secret}</xml>`),{Type:'Metadata',Subtype:'XML'}));source.catalog.set(PDFName.of('Metadata'),metadata);const annotation=source.context.register(source.context.obj({Type:'Annot',Subtype:'Text',Rect:[0,0,1,1],Contents:PDFString.of(secret)}));first.node.set(PDFName.of('Annots'),source.context.obj([annotation]));const input=await source.save(),snapshot=Buffer.from(input),session=await prepareVisualReview(input,{format:'pdf'});
 try{const pages=session.snapshot().pages;assert.equal(pages.length,2);assert.equal(pages[0]!.pdfWidth,200.5);assert.equal(pages[0]!.pdfHeight,100.25);const originalPages=[];for(let i=0;i<pages.length;i++){const image=(await session.preview(i,0)).image;originalPages.push({image,pdfWidth:pages[i]!.pdfWidth,pdfHeight:pages[i]!.pdfHeight});}
  const output=await rebuildVisualPdf(originalPages),doc=await PDFDocument.load(output,{updateMetadata:false}),opened=await openPdf(output);try{assert.equal(opened.pageCount,2);assert.equal(opened.joinedText.trim().length,0);const red=await sharp(await opened.rasterizePage(0,[],{scale:1,jpegQuality:100})).raw().toBuffer(),blue=await sharp(await opened.rasterizePage(1,[],{scale:1,jpegQuality:100})).raw().toBuffer();assert.ok(red[0]!>240&&red[2]!<10);assert.ok(blue[2]!>240&&blue[0]!<10);}finally{await opened.destroy();}assert.equal(doc.getPage(0).node.has(PDFName.of('Annots')),false);assert.equal(Buffer.from(output).includes(Buffer.from(secret)),false);assert.deepEqual(await inspectPdfHidden(output),{metadataFields:0,xmp:false,attachments:0,javascript:0});assert.equal(Buffer.from(input).equals(snapshot),true);
 }finally{await session.dispose();}
});

test('visual: missing real model assets reject detection and cannot be turned into a signed output by confirming every page',async()=>{
 const session=await prepareVisualReview(await fixture(),{format:'image'}),engine=createEngine({ner:false}),modelsDir=mkdtempSync(join(root,'missing-models-'));
 try{await assert.rejects(session.detect(engine,{modelsDir}),{name:'OcrModelUnavailableError'});assert.equal(session.snapshot().perceptionReady,false);await session.original(0);await session.preview(0,0);session.decision({op:'confirm',page:0,revision:0});await assert.rejects(session.renderApproved(),/perception_models_required/);}finally{await session.dispose();await engine.dispose();}
});

test('visual HTTP: loopback/same-origin guards, actual preview/edit/confirm, and no premature output or approval',async()=>{
 const sandbox=mkdtempSync(join(root,'http-')),session=await prepareVisualReview(await fixture(),{format:'image'}),output=join(sandbox,'output.png'),vault=join(sandbox,'vault'),server=await startVisualReviewServer({session,vaultRoot:vault,matterId:'synthetic-visual',outPath:output}),origin=new URL(server.url).origin,base=server.url.replace(/\/$/,'');
 const post=(path:string,body:unknown,headers:Record<string,string>={origin,'x-lca-review':'1','content-type':'application/json'})=>fetch(`${base}/api/${path}`,{method:'POST',headers,body:JSON.stringify(body)});
 try{assert.equal((await fetch(base+'/api/state',{headers:{origin:'https://example.invalid'}})).status,403);assert.equal((await post('decision',{op:'confirm',page:0,revision:0},{origin})).status,403);assert.equal((await fetch(origin+'/wrong/api/state')).status,404);assert.equal((await post('decision',{op:'confirm',page:0,revision:0})).status,409);await fetch(base+'/api/page?page=0&view=original');await fetch(base+'/api/page?page=0&view=candidate&revision=0');assert.equal((await post('decision',{op:'confirm',page:0,revision:0})).status,200);assert.equal((await post('decision',{op:'add',page:0,revision:0,box:{x:1,y:1,width:5,height:5,shape:'rect'}})).status,200);const state=await(await fetch(base+'/api/state')).json();assert.equal(state.pages[0].confirmed,false);assert.equal((await post('apply',{})).status,409);assert.equal(existsSync(output),false);assert.equal(existsSync(join(vault,'review','approvals')),false);const cancelled=await post('cancel',{});assert.equal(cancelled.status,200);await server.closed;assert.equal(existsSync(output),false);}finally{server.close();await server.closed;}
});

test('visual: undo restores only this page’s decisions, never stale confirmations',async()=>{
 const session=await prepareVisualReview(await fixture(),{format:'image'});
 const box={x:1,y:2,width:8,height:6,shape:'rect'} as const;
 const read=()=>session.snapshot().pages[0]!;
 const edit=(op:string)=>session.decision({op,page:0,revision:read().revision});
 try {
  session.decision({op:'add',page:0,revision:0,box});
  session.decision({op:'add',page:0,revision:1,box:{...box,x:11}});
  session.decision({op:'keep_category',page:0,revision:2,category:'manual'});
  assert.deepEqual(read().boxes.map(b=>b.decision),['keep','keep']);
  await session.original(0);
  await session.preview(0,3);
  edit('confirm');
  assert.equal(read().confirmed,true);
  edit('undo');
  assert.deepEqual(read().boxes.map(b=>b.decision),['mask','mask']);
  assert.equal(read().confirmed,false);
  assert.throws(()=>edit('confirm'),/actual_preview_required/);
  assert.throws(()=>session.decision({page:0,revision:3,op:'undo'}),/revision_stale/);
  edit('undo');
  assert.equal(read().boxes[0]!.x,1);
  edit('undo');
  assert.equal(read().boxes.length,0);
  assert.throws(()=>edit('undo'),/visual_undo_empty/);
 } finally { await session.dispose(); }
});
