import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import sharp from 'sharp';
import {PDFDocument,PDFName,PDFNumber,PDFDict,PDFRawStream,decodePDFRawStream} from '@cantoo/pdf-lib';
import {openPdf} from '../src/writeback/pdf-read.ts';
import {publishNewFileSync} from '../src/storage.ts';
const input=readFileSync(resolve(process.argv[2]!)),out=resolve(process.argv[3]!),document=await PDFDocument.load(input,{updateMetadata:false}),source=await openPdf(input),reports=[];
try{
 for(let page=0;page<source.pageCount;page++){
  const objects=document.getPage(page).node.Resources()!.lookup(PDFName.of('XObject'),PDFDict).entries();assert.equal(objects.length,1);const stream=document.context.lookup(objects[0]![1]);assert.ok(stream instanceof PDFRawStream);const embedded=decodePDFRawStream(stream).decode(),png=await source.rasterizePage(page,[],{scale:2,jpegQuality:100,format:'png'}),actual=await sharp(png).removeAlpha().raw().toBuffer({resolveWithObject:true});assert.equal(actual.info.width,stream.dict.lookup(PDFName.of('Width'),PDFNumber).asNumber());assert.equal(actual.info.height,stream.dict.lookup(PDFName.of('Height'),PDFNumber).asNumber());assert.equal(actual.info.channels,3);assert.equal(actual.data.length,embedded.length);
  let changedPixels=0;for(let pixel=0;pixel<embedded.length/3;pixel++){const at=pixel*3;if(actual.data[at]!==embedded[at]||actual.data[at+1]!==embedded[at+1]||actual.data[at+2]!==embedded[at+2])changedPixels++;}assert.equal(changedPixels,0);reports.push({page,pixels:embedded.length/3,changedPixels,actualEmbeddedStreamDecoded:true,actualFinalPdfPngRaster:true});
 }
 const evidence={reports,totalPixels:reports.reduce((sum,page)=>sum+page.pixels,0),changedPixels:0,signingNotAssessedByThisPixelAudit:true};publishNewFileSync(out,JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
}finally{await source.destroy();}
