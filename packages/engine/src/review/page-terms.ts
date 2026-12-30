import { findProtectedLiterals } from '../rules/literals.ts';
import { remainingLiterals, residualPositions, verificationKey } from '../verify/literals.ts';
import { ocrSpanBoxes } from '../ocr/boxes.ts';
import type { OcrImageResult, PixelBox } from '../ocr/pipeline.ts';

type Page = Pick<OcrImageResult,'text'|'lines'|'lineStarts'>;

/** Preserve page ownership. A term spanning two or more pages contributes
 * only its own glyph range to each page, not the intervening whitespace.
 * The export path independently reconstructs matches from delivered OCR. */
export function pageTerms(pages:readonly Page[],terms:readonly string[],delivery=false):Map<number,PixelBox[]>{
 const hits=new Map<number,PixelBox[]>();
 if(!terms.length)return hits;
 const text=pages.map(page=>page.text).join('\n');
 if(delivery&&!remainingLiterals(text,terms))return hits;
 const positions=delivery
  ? residualPositions(text,()=>terms.map(verificationKey),()=>false)
  : findProtectedLiterals(text,terms);
 if(!positions.length)return hits;
 positions.sort((a,b)=>a.start-b.start);
 let offset=0,next=0;
 for(const [index,page] of pages.entries()){
  const end=offset+page.text.length;
  while(next<positions.length&&positions[next]!.end<=offset)next++;
  for(let i=next;i<positions.length&&positions[i]!.start<end;i++){
   const hit=positions[i]!;
   const start=Math.max(0,hit.start-offset),stop=Math.min(end,hit.end)-offset;
   if(stop<=start || !verificationKey(page.text.slice(start,stop)))continue;
   const boxes=ocrSpanBoxes(page,start,stop);
   if(!boxes.length)throw Error('visual_ocr_span_geometry_missing');
   const list=hits.get(index)??[];
   list.push(...boxes);
   hits.set(index,list);
  }
  offset=end+1;
 }
 return hits;
}
