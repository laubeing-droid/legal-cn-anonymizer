import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import {PDFDocument,PDFName,PDFDict,PDFRawStream,decodePDFRawStream} from '@cantoo/pdf-lib';
import {openPdf} from '../src/writeback/pdf-read.ts';
import {verifyReviewApproval} from '../src/review/approval.ts';
const root=resolve(process.argv[2]),input=readFileSync(process.argv[3]),output=readFileSync(join(root,'synthetic.reviewed.pdf'));
const approval=verifyReviewApproval(join(root,'vault'),input,output,undefined,'visual-cli'),plan=JSON.parse(approval.body.plan!);
const source=await openPdf(input),document=await PDFDocument.load(output,{updateMetadata:false});
let masked=0,outside=0;
try{for(let i=0;i<source.pageCount;i++){
 const raster=await source.rasterizePage(i,[],{scale:2,jpegQuality:100}),before=await sharp(raster).rotate().flatten({background:'#fff'}).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
 const images=document.getPage(i).node.Resources()!.lookup(PDFName.of('XObject'),PDFDict).entries();assert.equal(images.length,1);const stream=document.context.lookup(images[0][1]);assert.ok(stream instanceof PDFRawStream);const actual=Buffer.from(decodePDFRawStream(stream).decode());assert.equal(actual.length,before.data.length);assert.equal(before.info.width,plan.pages[i].width);assert.equal(before.info.height,plan.pages[i].height);
 const covered=new Uint8Array(before.info.width*before.info.height);for(const box of plan.pages[i].boxes.filter((box:any)=>box.decision==='mask'))for(let y=Math.floor(box.y);y<Math.ceil(box.y+box.height);y++)covered.fill(1,y*before.info.width+Math.floor(box.x),y*before.info.width+Math.ceil(box.x+box.width));
 for(let p=0;p<covered.length;p++){const at=p*3;if(covered[p]){masked++;assert.equal(actual[at]|actual[at+1]|actual[at+2],0);}else{outside++;assert.equal(actual.subarray(at,at+3).equals(before.data.subarray(at,at+3)),true);}}
}const evidence={actualFinalPdfDecodedImageStreams:true,sourceRasterReadIndependently:true,sourceRasterBaseline:'pdfjs scale 2 JPEG quality 100 normalized RGB',pages:source.pageCount,maskedBlackPixels:masked,outsideUnchangedPixels:outside,outsideChanged:0,uncoveredMaskPixels:0,wholeBinaryAndPlanSigned:true,productionQualification:false};writeFileSync(join(root,'independent-pdf-pixel-audit.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));}finally{await source.destroy();}
