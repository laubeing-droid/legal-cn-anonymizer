import type { PdfTextItem, PdfSource } from '../writeback/pdf-read.ts';
import type { OcrImageResult } from '../ocr/pipeline.ts';

/** Retain the common line/offset interface without routing trustworthy
 * horizontal vector glyphs through an image recognition model. Keep the
 * raster and final image OCR independent of this text layer. */
export async function positionedText(
 source: PdfSource, index: number, items: readonly PdfTextItem[], scale: number, supplemental = false,
): Promise<OcrImageResult | undefined> {
 const {view, width, height} = source.pages[index]!;
 if(!items.length || !items.some(item=>item.str.trim()))return;
 const result:OcrImageResult = {
  width:Math.ceil(width*scale),height:Math.ceil(height*scale),lines:[],lineStarts:[],
  text:'',detectorTiles:0,timings:{detMs:0,clsMs:0,recMs:0},
 };
 let offset=0;
 for (const item of items) {
  if (!item.str.trim())continue;
  // No synthetic line breaks through a segmented name. If the PDF splits
  // one line into adjacent runs, prefer OCR to inventing whitespace.
  if (item.angle!==0 || !Number.isFinite(item.height) || item.height*scale<10 ||
   !Number.isFinite(item.width) || item.width<=0 || /[\u0000-\u001f\ufffd\ue000-\uf8ff]/u.test(item.str)) {
     if (supplemental) continue;
     return;
   }
  const box={
   x0:Math.floor((item.x-view[0])*scale),
   x1:Math.ceil((item.x+item.width-view[0])*scale),
   y0:Math.floor((view[3]-item.y-item.height)*scale),
   y1:Math.ceil((view[3]-item.y+item.height*.25)*scale),
  };
  if (box.x0<0 || box.y0<0 || box.x1>result.width || box.y1>result.height ||
    (!supplemental && (result.lines.at(-1)?.box.y1??0)>box.y0)){
     if (supplemental) continue;
     return;
   }
  result.lineStarts.push(offset);
  const uniformAdvance=Math.abs(item.width-item.height*item.str.length)<0.01;
  result.lines.push({text:item.str,box,score:1,angleFlipped:false,alternatives:[],...(uniformAdvance?{uniformAdvance}: {})});
  offset+=item.str.length+1;
 }
 if (!result.lines.length || (!supplemental && !await source.isPlainTextPage?.(index))) return;
 result.text=result.lines.map(line=>line.text).join('\n');
 return result;
}
