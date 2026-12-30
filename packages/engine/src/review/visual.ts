import {createHash,randomBytes} from 'node:crypto';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {extname} from 'node:path';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {defaultVaultRoot,latestInstalledTag,releaseDir,verifyInstalledRelease} from '../dist/vault.ts';
import {PDFDocument,PDFName,PDFNumber,PDFDict,PDFRawStream,decodePDFRawStream} from '@cantoo/pdf-lib';
import sharp from 'sharp';
import {actionForDetection,type Engine} from '../engine.ts';
import {OcrSession,ocrSpanBoxes,type OcrImageResult,type PixelBox} from '../ocr/pipeline.ts';
import {FaceSession} from '../face/yunet.ts';
import {SealSession} from '../seal/detect.ts';
import {availableParallelism} from 'node:os';
import {openSignatureWorker,type SignatureReader} from './signature-client.ts';
import {SignatureSession} from '../signature/detect.ts';
import {detectBarcodes} from '../barcode/detect.ts';
import {scrubImageBuffer,type ImageMaskBox} from '../writeback/image.ts';
import {pageContinuations} from './continuation.ts';
import {inkBounds} from './ink.ts';
import {literalKey} from '../rules/literals.ts';
import {pageTerms} from './page-terms.ts';
import {positionedText} from './positioned-text.ts';
import {openPdf} from '../writeback/pdf-read.ts';
import {inspectPdfHidden} from '../writeback/pdf.ts';
import {acquireMatterLock,releaseMatterLock} from '../ledger/matterlock.ts';
import {publishNewFileSync} from '../storage.ts';
import {CodeLedger} from '../ledger/ledger.ts';
import {verifyDelivery} from '../verify/verify.ts';
import {saveReviewApproval,verifyReviewApproval} from './approval.ts';
import {VisualHistory} from './visual-history.ts';
import {openStudioDraft} from './draft.ts';
import {VisualDraft,validManualBox} from './visual-draft.ts';
import {VISUAL_PANEL_HTML} from './visual-panel.ts';

const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
type VisualDecision={op:string;page:number;revision:number;id?:number;box?:ImageMaskBox;ids?:number[];category?:string};
type Kind='ocr'|'face'|'seal'|'signature'|'barcode'|'manual';
export interface VisualBox extends ImageMaskBox {id:number;kind:Kind;category?:string;decision:'mask'|'keep';}
export interface VisualReviewDraft {schemaVersion:'visual-review-draft-v1';inputSha256:string;format:'image'|'pdf';pages:{page:number;sourcePageSha256:string;width:number;height:number;revision:number;boxes:VisualBox[]}[];}
interface Page {textLayer?:OcrImageResult;supplement?:OcrImageResult;image:Uint8Array;digest:string;width:number;height:number;pdfWidth:number;pdfHeight:number;revision:number;confirmed:number|null;previewed:number|null;originalViewed:boolean;boxes:VisualBox[];inkRatio:number;assessment:VisualPageAssessment|null;dispositions:VisualPageDisposition[];/** 票41: settled once the page image is rasterized; rejects when it never will be. */ready:Promise<void>;}
export interface Observation {kind:Exclude<Kind,'manual'>;box:ImageMaskBox;category?:string;surface?:string;}
export interface Analysis {ocr:OcrImageResult;observations:Observation[];modelEvidence:Record<string,unknown>;}
export interface Perception {engine:Engine;ocr:OcrSession;face:FaceSession;seal:SealSession;signature:SignatureReader;assetOrigin?:'vault';}
export interface VisualPixelReport {status:'pass';width:number;height:number;maskedPixels:number;outsidePixels:number;outsideChanged:0;uncoveredMaskPixels:0;metadataStripped:true;}
export type VisualPageState='blank'|'clean'|'unsolved'|'abnormal'|'overmask';
export interface VisualPageDisposition {kind:'blacken'|'boxes';revision:number;}
export interface VisualPageAssessment {state:VisualPageState;inkRatio:number;ocrLineCount:number;autoBoxCount:number;maxBoxAreaRatio:number;maxLineHeightRatio:number;autoBoxUnionRatio:number;}
export interface VisualPageThresholds {blankInkRatioMax:number;unsolvedInkRatioMin:number;boxAreaRatioMax:number;lineHeightRatioMax:number;maskedUnionRatioMax:number;}
/** Ticket-34 calibrated values; mirrored in models/manifest.json (synthetic fixtures only). */
export const DEFAULT_VISUAL_PAGE_THRESHOLDS:VisualPageThresholds={blankInkRatioMax:0.001,unsolvedInkRatioMin:0.01,boxAreaRatioMax:0.25,lineHeightRatioMax:0.15,maskedUnionRatioMax:0.5};
const INK_SAMPLE_MAX_SIDE=256,INK_GRAY_LEVEL_MAX=200,UNION_GRID_SIDE=256;
const BLOCKING_PAGE_STATES:readonly VisualPageState[]=['unsolved','abnormal','overmask'];
const blockingPageState=(state:VisualPageState)=>BLOCKING_PAGE_STATES.includes(state);

/** The first decode applies EXIF orientation and removes transparent hidden RGB.
 * All boxes and outside-pixel comparisons use these normalized opaque RGB pixels. */
export async function normalized(input:Uint8Array):Promise<Buffer>{return sharp(input).rotate().flatten({background:'#ffffff'}).removeAlpha().toColourspace('srgb').png().toBuffer();}

/** Actual native masking followed by an independent fresh raw-pixel comparison. */
export async function renderVisualPage(image:Uint8Array,boxes:readonly ImageMaskBox[]):Promise<{image:Uint8Array;report:VisualPixelReport}>{
 return renderNormalizedPage(await normalized(image),boxes);
}

async function renderNormalizedPage(original:Uint8Array,boxes:readonly ImageMaskBox[]):Promise<{image:Uint8Array;report:VisualPixelReport}>{
 const source=await sharp(original).raw().toBuffer({resolveWithObject:true});
 for(const box of boxes)if(box.shape!=='rect'||![box.x,box.y,box.width,box.height].every(Number.isFinite)||box.width<=0||box.height<=0||box.x<0||box.y<0||box.x+box.width>source.info.width||box.y+box.height>source.info.height)throw new Error('visual_box_invalid');
 const result=await scrubImageBuffer(original,boxes),out=await sharp(result.image).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
 if(out.info.width!==source.info.width||out.info.height!==source.info.height||out.info.channels!==3||source.info.channels!==3)throw new Error('visual_pixel_dimensions_changed');
 const covered=new Uint8Array(source.info.width*source.info.height);
 for(const box of boxes)for(let y=Math.floor(box.y);y<Math.ceil(box.y+box.height);y++)covered.fill(1,y*source.info.width+Math.floor(box.x),y*source.info.width+Math.ceil(box.x+box.width));
 let maskedPixels=0;for(let pixel=0;pixel<covered.length;pixel++){const at=pixel*3;if(covered[pixel]){maskedPixels++;if(out.data[at]!==0||out.data[at+1]!==0||out.data[at+2]!==0)throw new Error('visual_mask_pixel_verification_failed');}else if(source.data[at]!==out.data[at]||source.data[at+1]!==out.data[at+1]||source.data[at+2]!==out.data[at+2])throw new Error('visual_outside_pixel_changed');}
 const meta=await sharp(result.image).metadata();if(meta.exif||meta.xmp||meta.iptc||meta.icc)throw new Error('visual_image_metadata_remaining');
 return{image:result.image,report:{status:'pass',width:source.info.width,height:source.info.height,maskedPixels,outsidePixels:covered.length-maskedPixels,outsideChanged:0,uncoveredMaskPixels:0,metadataStripped:true}};
}

/** New document and new page objects only; no source PDF object is copied. */
export async function rebuildVisualPdf(pages:readonly{image:Uint8Array;pdfWidth:number;pdfHeight:number}[]):Promise<Uint8Array>{
 if(!pages.length)throw new Error('visual_pdf_no_pages');const output=await PDFDocument.create({updateMetadata:false});
 for(const page of pages){const image=await output.embedPng(page.image),target=output.addPage([page.pdfWidth,page.pdfHeight]);target.drawImage(image,{x:0,y:0,width:page.pdfWidth,height:page.pdfHeight});target.node.delete(PDFName.of('Annots'));}
 const bytes=await output.save({useObjectStreams:false}),delivered=await PDFDocument.load(bytes,{updateMetadata:false});
 for(let i=0;i<pages.length;i++){const page=delivered.getPage(i),objects=page.node.Resources()?.lookup(PDFName.of('XObject'),PDFDict),images=objects?.entries()??[];if(images.length!==1||page.node.has(PDFName.of('Annots')))throw new Error('visual_pdf_image_structure_drift');const image=delivered.context.lookup(images[0]![1]);if(!(image instanceof PDFRawStream))throw new Error('visual_pdf_image_stream_invalid');const raw=await sharp(pages[i]!.image).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});if(image.dict.lookup(PDFName.of('Width'),PDFNumber).asNumber()!==raw.info.width||image.dict.lookup(PDFName.of('Height'),PDFNumber).asNumber()!==raw.info.height||image.dict.lookup(PDFName.of('BitsPerComponent'),PDFNumber).asNumber()!==8||image.dict.has(PDFName.of('SMask'))||!Buffer.from(decodePDFRawStream(image).decode()).equals(raw.data))throw new Error('visual_pdf_embedded_pixels_changed');}
 const source=await openPdf(bytes);
 try{if(source.pageCount!==pages.length||source.joinedText.trim())throw new Error('visual_pdf_text_or_page_drift');for(let i=0;i<pages.length;i++)if(Math.abs(source.pages[i]!.width-pages[i]!.pdfWidth)>.01||Math.abs(source.pages[i]!.height-pages[i]!.pdfHeight)>.01)throw new Error('visual_pdf_page_size_drift');}finally{await source.destroy();}
 const hidden=await inspectPdfHidden(bytes);if(Object.values(hidden).some(value=>Array.isArray(value)?value.length>0:typeof value==='number'?value>0:value===true))throw new Error('visual_pdf_hidden_payload_remaining');return bytes;
}

const contains=(outer:ImageMaskBox,inner:ImageMaskBox,margin=2)=>inner.x>=outer.x-margin&&inner.y>=outer.y-margin&&inner.x+inner.width<=outer.x+outer.width+margin&&inner.y+inner.height<=outer.y+outer.height+margin;
// The reviewer may cover a required word with several adjacent rectangles.
export function fullyCovered(hit:ImageMaskBox,masks:readonly ImageMaskBox[]):boolean{
 if(masks.some(mask=>contains(mask,hit,0)))return true;
 const parts=masks.filter(m=>m.x<hit.x+hit.width&&m.x+m.width>hit.x&&m.y<hit.y+hit.height&&m.y+m.height>hit.y)
   .sort((a,b)=>a.x-b.x);
 for(let y=hit.y;y<hit.y+hit.height;y++){
  let right=hit.x;
  for(const part of parts){
   if(Math.floor(part.x)>right)break;
   if(Math.floor(part.y)<=y&&y<Math.ceil(part.y+part.height))right=Math.max(right,Math.ceil(part.x+part.width));
  }
  if(right<hit.x+hit.width)return false;
 }
 return true;
}
function rectangle(box:{x0:number;y0:number;x1:number;y1:number},width:number,height:number,margin=2):ImageMaskBox{const x=Math.max(0,Math.floor(box.x0-margin)),y=Math.max(0,Math.floor(box.y0-margin));return{x,y,width:Math.min(width,Math.ceil(box.x1+margin))-x,height:Math.min(height,Math.ceil(box.y1+margin))-y,shape:'rect'};}

/** A black redaction or adjacent blank white area can be OCR hallucinated.
 * Require pixel proof: no original stroke, varying background or fringe.
 * 票47: with a tolerance the outside-mask pixels may vary from their median
 * colour by at most that much (page rasterization leaves 254/255 noise next
 * to a mask); a stroke — a seal's ring left outside its first box — does not.
 * The tolerant form needs a mask inside the region: it explains a detection,
 * it never declares blank paper one. */
export function isVisualMaskOrBlankRegion(raw:{data:Uint8Array;width:number;height:number},region:{x0:number;y0:number;x1:number;y1:number},masks:readonly ImageMaskBox[],tolerance=0):boolean{
 let covered=0,background:Uint8Array|undefined,unmasked=0;
 // Exact per-channel medians, bounded memory even on a full-page detection.
 const histogram=tolerance>0?new Uint32Array(3*256):null;
 if(!masks.length||![region.x0,region.y0,region.x1,region.y1].every(Number.isFinite)||region.x0<0||region.y0<0||region.x1>raw.width||region.y1>raw.height||region.x1<=region.x0||region.y1<=region.y0)return false;
 for(let y=Math.max(0,Math.floor(region.y0));y<Math.min(raw.height,Math.ceil(region.y1));y++)for(let x=Math.max(0,Math.floor(region.x0));x<Math.min(raw.width,Math.ceil(region.x1));x++){
  const masked=masks.some(box=>x>=Math.floor(box.x)&&y>=Math.floor(box.y)&&x<Math.ceil(box.x+box.width)&&y<Math.ceil(box.y+box.height)),at=(y*raw.width+x)*3;
  if(masked){if(raw.data[at]||raw.data[at+1]||raw.data[at+2])return false;covered++;}
  else if(histogram){
   unmasked++;
   for(let channel=0;channel<3;channel++){const bin=channel*256+raw.data[at+channel]!;histogram[bin]++;}
  }
  else if(background===undefined)background=raw.data.slice(at,at+3);
  else if(raw.data[at]!==background[0]||raw.data[at+1]!==background[1]||raw.data[at+2]!==background[2])return false;
 }
 if(tolerance===0)return covered>0||background?.every(channel=>channel===255)===true;
 if(covered===0||!histogram)return false;
 if(!unmasked)return true;
 for(let channel=0;channel<3;channel++){
  let sum=0,lo=255,hi=0,median=-1;
  for(let value=0;value<=255;value++){
   const n=histogram![channel*256+value];
   if(n){sum+=n;lo=Math.min(lo,value);hi=value;if(median<0&&sum>unmasked/2)median=value;}
  }
  if(hi-median>tolerance||median-lo>tolerance)return false;
 }
 return true;
}

/** Downsampled grayscale ink share of a rasterized page (ticket 34 step 1). */
export async function measureInkRatio(image:Uint8Array,options:{sampleMaxSide?:number;grayLevelMax?:number}={}):Promise<number>{
 const sampleMaxSide=options.sampleMaxSide??INK_SAMPLE_MAX_SIDE,grayLevelMax=options.grayLevelMax??INK_GRAY_LEVEL_MAX;
 if(!Number.isFinite(sampleMaxSide)||sampleMaxSide<1||!Number.isFinite(grayLevelMax)||grayLevelMax<1||grayLevelMax>255)throw new Error('visual_ink_measure_invalid');
 const stats=await sharp(image).resize({width:sampleMaxSide,height:sampleMaxSide,fit:'inside',withoutEnlargement:true}).grayscale().raw().toBuffer({resolveWithObject:true});
 if(!stats.info.width||!stats.info.height)return 0;
 let ink=0;for(let pixel=0;pixel<stats.data.length;pixel++)if(stats.data[pixel]!<grayLevelMax)ink++;
 return ink/(stats.info.width*stats.info.height);
}

/** Rescan acceptance of one delivered page (票32: shared verbatim with the
 * docx embedded-image export). Every fresh observation must be covered by an
 * explicitly kept region of the reviewed page — approved against the initial
 * scan's geometry and surface, with an exact-pixel proof as fallback — and the
 * utility gates (money/legal dates) must hold between the two OCR passes. */
export interface VisualRescanApprovalInput {initial:readonly Observation[];initialOcrText:string;rescan:Analysis;page:{width:number;height:number;image:Uint8Array};rescanImage:Uint8Array;boxes:readonly VisualBox[];}
/** 票30视觉半: interception detail rides with the block error — page numbers,
 * observation kinds and counts ONLY. Never a surface (repo rule 2). Page is
 * 1-based: this is the number the panel displays and jumps to. Residual boxes
 * carry geometry (integers, page pixel space) so the reviewer can dispose each
 * one; a box is not a surface. */
export interface VisualBlockResidualBox {kind:string;x:number;y:number;width:number;height:number;}
export interface VisualBlockPage {page:number;kind:string;residuals:number;money:number;dates:number;boxes?:VisualBlockResidualBox[];}
export interface VisualBlockDetail {pages:VisualBlockPage[];}
/** Page-level detail produced by VisualReviewSession; the single-page callee
 * reports its per-kind residuals, the residual boxes and the utility counts
 * without a page number. */
export interface VisualRescanBlockDetail {kinds:{kind:string;residuals:number}[];boxes:VisualBlockResidualBox[];money:number;dates:number;}
export class VisualBlockError extends Error {
 readonly detail:VisualRescanBlockDetail|VisualBlockDetail;
 constructor(code:string,detail:VisualRescanBlockDetail|VisualBlockDetail){super(code);this.detail=detail;}
}
export async function visualRescanApproval(input:VisualRescanApprovalInput):Promise<{modelEvidence:Record<string,unknown>;residuals:number;utility:{status:string;moneyInvariantFailures:number;legalDateInvariantFailures:number};explicitlyKept:number;unchangedPixelKeeps:number}>{
 const kept=input.boxes.filter(box=>box.decision==='keep');let residuals=0,unchangedPixelKeeps=0;const residualKinds=new Map<string,number>(),residualBoxes:VisualBlockResidualBox[]=[];
 const dimensions=await sharp(input.rescanImage).metadata();if(dimensions.width!==input.page.width||dimensions.height!==input.page.height)throw new Error('visual_pixel_dimensions_changed');
 for(const item of input.rescan.observations){
  let approved=kept.some(box=>box.kind===item.kind&&contains(box,item.box)&&input.initial.some(before=>before.kind===item.kind&&contains(box,before.box)&&before.surface===item.surface));
  if(!approved&&item.kind==='ocr'&&[item.box.x,item.box.y,item.box.width,item.box.height].every(Number.isFinite)&&item.box.width>0&&item.box.height>0)for(const before of input.initial){
   const box=before.box;
   if(before.kind!=='ocr'||before.category!==item.category||!contains(box,item.box,0)||!kept.some(keep=>keep.kind==='ocr'&&contains(keep,box,0))||![box.x,box.y,box.width,box.height].every(Number.isFinite)||box.x<0||box.y<0||box.width<=0||box.height<=0||box.x+box.width>input.page.width||box.y+box.height>input.page.height)continue;
   // OCR strings may vary over identical content. The whole explicitly kept
   // original observation must match the actual rescan image, without fringe tolerance.
   const crop={left:Math.floor(box.x),top:Math.floor(box.y),width:Math.ceil(box.x+box.width)-Math.floor(box.x),height:Math.ceil(box.y+box.height)-Math.floor(box.y)},pixels=await Promise.all([input.page.image,input.rescanImage].map(bytes=>sharp(bytes).extract(crop).removeAlpha().toColourspace('srgb').raw().toBuffer()));
   if(pixels[0]!.equals(pixels[1]!)){approved=true;unchangedPixelKeeps++;break;}
  }
  if(!approved){residuals++;residualKinds.set(item.kind,(residualKinds.get(item.kind)??0)+1);if([item.box.x,item.box.y,item.box.width,item.box.height].every(Number.isFinite))residualBoxes.push({kind:item.kind,x:Math.round(item.box.x),y:Math.round(item.box.y),width:Math.round(item.box.width),height:Math.round(item.box.height)});}
 }
 // Only reuse the existing utility result. Pixel/OCR text are not a text
 // re-render receipt, so its other gates must not be represented as passing.
 // 票30视觉半: computed on every failing page so the block detail always
 // carries the money/date counts (a residual page may hide a fact drift too).
 const utility=verifyDelivery({inputText:input.initialOcrText,outputText:input.rescan.ocr.text,spans:[],ledger:new CodeLedger()});
 if(residuals||utility.gates.utility!=='pass')throw new VisualBlockError(residuals?'visual_perception_residual_requires_review':'visual_ocr_legal_facts_changed',{kinds:[...residualKinds].map(([kind,count])=>({kind,residuals:count})),boxes:residualBoxes,money:utility.residuals.moneyInvariantFailures,dates:utility.residuals.legalDateInvariantFailures});
 return{modelEvidence:input.rescan.modelEvidence,residuals,utility:{status:utility.gates.utility,moneyInvariantFailures:utility.residuals.moneyInvariantFailures,legalDateInvariantFailures:utility.residuals.legalDateInvariantFailures},explicitlyKept:kept.length,unchangedPixelKeeps};
}

export interface AssessPageInput {width:number;height:number;inkRatio:number;ocrLineCount:number;lineBoxes:readonly{x:number;y:number;width:number;height:number}[];autoBoxes:readonly{x:number;y:number;width:number;height:number}[];}
/** Pure page verdict (ticket 34 step 2). First match in the ruling order
 * blank → unsolved → abnormal → overmask, else clean. Overmask uses the
 * union grid so overlapping seal/signature/OCR boxes are not double counted. */
export function assessPage(input:AssessPageInput,thresholds:VisualPageThresholds=DEFAULT_VISUAL_PAGE_THRESHOLDS):VisualPageAssessment{
 const numbers=[input.width,input.height,input.inkRatio,input.ocrLineCount,...thresholds?Object.values(thresholds):[]];
 if(!numbers.every(value=>Number.isFinite(value))||input.width<=0||input.height<=0||input.inkRatio<0||input.inkRatio>1||!Number.isInteger(input.ocrLineCount)||input.ocrLineCount<0)throw new Error('visual_page_assessment_input_invalid');
 const finiteBoxes=(boxes:AssessPageInput['autoBoxes'])=>boxes.every(box=>[box.x,box.y,box.width,box.height].every(Number.isFinite)&&box.x>=0&&box.y>=0&&box.width>=0&&box.height>=0);
 if(!finiteBoxes(input.autoBoxes)||!finiteBoxes(input.lineBoxes)||thresholds.blankInkRatioMax<0||thresholds.unsolvedInkRatioMin<thresholds.blankInkRatioMax||thresholds.boxAreaRatioMax<=0||thresholds.boxAreaRatioMax>1||thresholds.lineHeightRatioMax<=0||thresholds.lineHeightRatioMax>1||thresholds.maskedUnionRatioMax<=0||thresholds.maskedUnionRatioMax>1)throw new Error('visual_page_assessment_input_invalid');
 const pageArea=input.width*input.height;
 let maxBoxAreaRatio=0;for(const box of input.autoBoxes)maxBoxAreaRatio=Math.max(maxBoxAreaRatio,box.width*box.height/pageArea);
 let maxLineHeightRatio=0;for(const box of input.lineBoxes)maxLineHeightRatio=Math.max(maxLineHeightRatio,box.height/input.height);
 const unionGrid=new Uint8Array(UNION_GRID_SIDE*UNION_GRID_SIDE);let unionCells=0;
 for(const box of input.autoBoxes){const x0=Math.max(0,Math.floor(box.x/input.width*UNION_GRID_SIDE)),y0=Math.max(0,Math.floor(box.y/input.height*UNION_GRID_SIDE)),x1=Math.min(UNION_GRID_SIDE,Math.ceil((box.x+box.width)/input.width*UNION_GRID_SIDE)),y1=Math.min(UNION_GRID_SIDE,Math.ceil((box.y+box.height)/input.height*UNION_GRID_SIDE));
  for(let gy=y0;gy<y1;gy++)for(let gx=x0;gx<x1;gx++){const at=gy*UNION_GRID_SIDE+gx;if(!unionGrid[at]){unionGrid[at]=1;unionCells++;}}}
 const autoBoxUnionRatio=unionCells/(UNION_GRID_SIDE*UNION_GRID_SIDE);
 const state:VisualPageState=input.inkRatio<thresholds.blankInkRatioMax?'blank':input.inkRatio>=thresholds.unsolvedInkRatioMin&&input.ocrLineCount===0?'unsolved':maxBoxAreaRatio>thresholds.boxAreaRatioMax||maxLineHeightRatio>thresholds.lineHeightRatioMax?'abnormal':autoBoxUnionRatio>=thresholds.maskedUnionRatioMax?'overmask':'clean';
 return{state,inkRatio:input.inkRatio,ocrLineCount:input.ocrLineCount,autoBoxCount:input.autoBoxes.length,maxBoxAreaRatio,maxLineHeightRatio,autoBoxUnionRatio};
}

/** 票35b: run `work` over indexes 0..count-1 with at most `limit` in flight;
 * workers pull the next index, so per-page results stay independent. The
 * caller owns ordering, error and stop semantics. */
async function runBounded(count:number,limit:number,work:(index:number)=>Promise<void>):Promise<void>{
 if(!Number.isInteger(limit)||limit<1)throw new Error('visual_detect_concurrency_invalid');
 const running=Math.min(limit,count);let next=0;
 // On error, stop scheduling and join every in-flight operation before the
 // caller disposes shared sessions or opens this document to edits again.
 const results=await Promise.allSettled(Array.from({length:running},async()=>{
  try{while(next<count)await work(next++);}
  catch(error){next=count;throw error;}
 }));
 for(const result of results)if(result.status==='rejected')throw result.reason;
}

/** The shared perception stack of the visual track (票32: also run verbatim
 * against each embedded docx media image). */
export async function createVisualPerception(engine:Engine,options:{modelsDir?:string;vaultRoot?:string}={},parallel=false):Promise<Perception>{
 let ocr:OcrSession|undefined,face:FaceSession|undefined,seal:SealSession|undefined,signature:SignatureReader|undefined;
 try{let assetOrigin:'vault'|undefined;let modelsDir=options.modelsDir;
  if(modelsDir===undefined){const vault=options.vaultRoot??defaultVaultRoot();try{const tag=latestInstalledTag(vault,'visual-perception');if(tag!==null){await verifyInstalledRelease(vault,'visual-perception',tag);modelsDir=releaseDir(vault,'visual-perception',tag);assetOrigin='vault';}else if(existsSync(join(vault,'models','visual-perception')))throw new Error('incomplete');}catch(error){throw new Error('visual_perception_install_invalid',{cause:error});}}
  const modelOptions=modelsDir===undefined?{}:{modelsDir};
  ocr=await OcrSession.create(modelOptions);
  face=await FaceSession.create(modelOptions);
  seal=await SealSession.create(modelOptions);
  signature=await (parallel?openSignatureWorker(modelOptions):SignatureSession.create(modelOptions));
  return{engine,ocr,face,seal,signature,...(assetOrigin?{assetOrigin}:{})};}
 catch(error){const cleanup=await Promise.allSettled([ocr?.dispose(),face?.dispose(),seal?.dispose(),signature?.dispose()]);if(cleanup.some(result=>result.status==='rejected'))throw new Error('visual_perception_initialization_cleanup_failed',{cause:error});throw error;}
}

export async function observe(image:Uint8Array,perception:Perception,verifiedMasks:readonly ImageMaskBox[]=[],initial?:{first:boolean;textLayer?:OcrImageResult}):Promise<Analysis>{
 const {ocr,face,seal,signature,engine}=perception;
 // Queue the signature scan once per observation, including fresh final
 // scans. The direct path keeps its original order on a single core.
 const background=signature instanceof SignatureSession?undefined:signature.detect(image);
 background?.catch(()=>{}); // join on success and drain on any earlier failure
 const nonText=async()=>({
  faces:await face.detect(image),seals:await seal.detect(image),
  signatures:await (background??signature.detect(image)),barcodes:await detectBarcodes(image),
 });
 // Overlap two independent single-threaded pipelines on the first page
 // only. Later pages already overlap, so don't double their peak load.
 const other=initial?.first?nonText():undefined;
 other?.catch(()=>{}); // joined below even if recognition fails
 try{
 let result=initial?.textLayer??await ocr.ocrImage(image,{reuseLines:initial!==undefined}),suppressedNoInkOcrLines=0,suppressedMaskDetections=0;
 // 票47: a seal, face or signature region that is black inside a verified mask
 // and blank around it is the mask itself, never page content. These regions
 // take the pixel proof with a tolerance (page rasterization noise); OCR lines
 // keep the strict proof they had, blank-paper rule included.
 const raw=verifiedMasks.length?(await sharp(image).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true})):undefined;
 const pixels=raw===undefined?null:{data:raw.data,width:raw.info.width,height:raw.info.height};
 const maskArtifact=(region:{x0:number;y0:number;x1:number;y1:number})=>pixels!==null&&isVisualMaskOrBlankRegion(pixels,region,verifiedMasks,16);
 if(raw!==undefined){const lines=result.lines.filter(line=>{const artifact=isVisualMaskOrBlankRegion(pixels!,line.box,verifiedMasks);if(artifact)suppressedNoInkOcrLines++;return!artifact;}),lineStarts:number[]=[];let cursor=0;for(const line of lines){lineStarts.push(cursor);cursor+=line.text.length+1;}result={...result,lines,lineStarts,text:lines.map(line=>line.text).join('\n')};}
 const detection=await engine.detectText(result.text,{shareCpu:true});
 if(!detection.ner.available)throw new Error('visual_primary_ner_unavailable');
 const observations:Observation[]=[];
 const lowConfidenceLines=result.lines.filter(line=>line.score<.8);
 for(const line of lowConfidenceLines)observations.push({kind:'ocr',category:'ocr_low_confidence',box:rectangle(line.box,result.width,result.height),surface:line.text});
 // 票47: the box is the span's own share of each line it meets, never the
 // whole line — amounts and dates sharing the line stay on the page.
 for(const span of detection.spans){if(actionForDetection(engine.mode,span)==='keep')continue;const covered=ocrSpanBoxes(result,span.start,span.end);if(!covered.length)throw new Error('visual_ocr_span_geometry_missing');for(const box of covered)observations.push({kind:'ocr',category:span.type,box:rectangle(box,result.width,result.height),surface:result.text.slice(span.start,span.end)});}
 const {faces,seals,signatures,barcodes}=await (other??nonText());
 for(const item of faces.faces){if(maskArtifact(item)){suppressedMaskDetections++;continue;}observations.push({kind:'face',box:rectangle(item,result.width,result.height)});}
 const paper = (seals.regions.length || signatures.signatures.length) && !pixels
   ? await sharp(image).removeAlpha().toColourspace('srgb').raw().toBuffer()
   : pixels?.data;
 for(const item of seals.regions){
  if(maskArtifact(item.bbox)){suppressedMaskDetections++;continue;}
  const bounds=paper?inkBounds(paper,result.width,item.bbox):item.bbox;
  observations.push({kind:'seal',box:rectangle(bounds,result.width,result.height)});
 }
 for(const item of signatures.signatures){
  if(maskArtifact(item)){suppressedMaskDetections++;continue;}
  const bounds=paper?inkBounds(paper,result.width,item):item;
  observations.push({kind:'signature',box:rectangle(bounds,result.width,result.height)});
 }
 for(const item of barcodes.symbols)observations.push({kind:'barcode',box:rectangle(item.bbox,result.width,result.height),surface:item.text});
 const boxesByCategory:Record<string,number>={};for(const item of observations)if(item.kind==='ocr')boxesByCategory[item.category!]=(boxesByCategory[item.category!]??0)+1;
 return{ocr:result,observations,modelEvidence:{ocr:{origin:initial?.textLayer?'pdf-text-layer':perception.assetOrigin??ocr.modelOrigin,lines:result.lines.length,detectorTiles:result.detectorTiles??1,meanScore:result.lines.length?result.lines.reduce((sum,line)=>sum+line.score,0)/result.lines.length:0,minimumLineScoreGate:.8,lowConfidenceLines:lowConfidenceLines.length,lowConfidenceHandling:'Mandatory local region review; defaults to mask; only the same unchanged observed region can be explicitly kept.',boxesByCategory,suppressedNoInkOcrLines,suppressedMaskDetections,maskArtifactProof:'Every uncovered pixel in the OCR region has one identical RGB background color; covered pixels are exactly black. If no pixel is covered, the entire region must be pure white. Initial recognition never uses this exclusion.'},primaryNer:detection.ner,primaryNerInference:detection.nerMeta??null,face:{origin:perception.assetOrigin??face.modelOrigin,variant:face.modelVariant,count:faces.faces.length},seal:{origin:perception.assetOrigin??seal.modelOrigin,count:seals.regions.length},signature:{origin:perception.assetOrigin??signature.modelOrigin,count:signatures.signatures.length},barcode:{reader:'zxing-wasm',count:barcodes.symbols.length},recognitionQualityQualified:false}};
 }finally{
  if(other)await other.catch(()=>{});
  if(background)await background.catch(()=>{});
 }
}

type Preview={page:Page;revision:number;result:ReturnType<typeof renderVisualPage>};

export class VisualReviewSession {
 readonly format:'image'|'pdf';readonly inputSha256:string;
 #input:Uint8Array;#pages:Page[];#perception:Perception|null=null;#analyses:Analysis[]=[];#phase:'reviewing'|'detecting'|'applying'|'applied'|'closed'='reviewing';#nextId=1;
 // Only the last 30 manual changes per page are undoable. Do not include
 // previous decisions in an exported plan or restore a stale confirmation.
 #history=new Map<Page,VisualHistory>();
 #preview?:Preview;
 #verifiedPages=0;
 // One fresh rescan of a confirmed preview can overlap reading the next
 // page. Never retain its image here, nor use initial recognition as proof.
 #rescans=new Map<Page,{revision:number;digest:string;analysis:Analysis}>();
 #background?:Promise<void>;
 #startRescan(preview:Preview){
  const {page,revision}=preview,perception=this.#perception;
  if(this.#phase!=='reviewing'||this.#pages.length<2||this.#background||!perception||
     page.confirmed!==revision||page.revision!==revision||this.#rescans.has(page))return;
  const originalBoxes=page.boxes;
  const masks=originalBoxes.filter(box=>box.decision==='mask').map(box=>({...box}));
  this.#background=(async()=>{
   // Yield the click to the UI. If export is already starting, let its
   // bounded workers perform the scan instead.
   await new Promise<void>(resolve=>setImmediate(resolve));
   if(this.#phase!=='reviewing'||page.confirmed!==revision)return;
   const result=await preview.result;
   const analysis=await observe(result.image,perception,masks);
   if(this.#isClosed()||page.confirmed!==revision||page.revision!==revision||page.boxes!==originalBoxes)return;
   this.#rescans.set(page,{revision,digest:hash(result.image),analysis});
  })().catch(()=>{
   // Never credit a failed speculative scan. A fresh scan during export
   // remains mandatory and propagates its error to the reviewer.
  }).finally(()=>{this.#background=undefined;});
 }
 // Retain mandatory geometry separately from editable proposals. Removing
 // one piece can defeat a text-only search over the reassembled document.
 #required=new Map<number,{id:number;box:ImageMaskBox}[]>();
 #uncovered(index:number){
  const required=this.#required.get(index);
  if(!required?.length)return [];
  const masks=this.#pages[index]!.boxes.filter(box=>box.decision==='mask');
  const active=new Map(masks.map(b=>[b.id,b]));
  return required.filter(hit=>{
   const proposal=active.get(hit.id);
   return !(proposal&&contains(proposal,hit.box,0))&&!fullyCovered(hit.box,masks);
  });
 }
 #protection(index:number){
  const required=this.#required.get(index);
  if(!required)return {};
  return {requiredIds:[...new Set(required.map(hit=>hit.id))],
   uncoveredIds:[...new Set(this.#uncovered(index).map(hit=>hit.id))]};
 }
 #pageConcurrency=1;#panelGate:Promise<void>|null=null;#detectWork:Promise<void>|null=null;#raster:Promise<void>=Promise.resolve();
 private constructor(input:Uint8Array,format:'image'|'pdf',pages:Page[]){this.#input=Uint8Array.from(input);this.inputSha256=hash(input);this.format=format;this.#pages=pages;}
 static async open(input:Uint8Array,format:'image'|'pdf',extraOcr=false):Promise<VisualReviewSession>{
  input=Uint8Array.from(input); // immutable input snapshot before the first decode await
  const pages:Page[]=[];const fill=async(page:Page,image:Uint8Array)=>{const clean=await normalized(image),meta=await sharp(clean).metadata();page.image=clean;page.digest=hash(clean);page.width=meta.width!;page.height=meta.height!;page.inkRatio=await measureInkRatio(clean);};
  const blank=(pdfWidth:number,pdfHeight:number,ready:Promise<void>=Promise.resolve()):Page=>({image:new Uint8Array(),digest:'',width:0,height:0,pdfWidth,pdfHeight,revision:0,confirmed:null,previewed:null,originalViewed:false,boxes:[],inkRatio:0,assessment:null,dispositions:[],ready});
  if(format==='image'){const meta=await sharp(input).metadata();if(meta.format!=='jpeg'&&meta.format!=='png')throw new Error('visual_image_format_unsupported');if((meta.pages??1)!==1)throw new Error('visual_animated_image_unsupported');const page=blank(meta.width!,meta.height!);pages.push(page);await fill(page,input);return new VisualReviewSession(input,format,pages);}
  const source=await openPdf(input),sizes:[number,number][]=[];
  try{const geometry=await PDFDocument.load(input,{updateMetadata:false});for(let i=0;i<source.pageCount;i++){const page=geometry.getPage(i),crop=page.getCropBox(),rotation=((page.getRotation().angle%360)+360)%360,unit=geometry.context.lookupMaybe(page.node.get(PDFName.of('UserUnit')),PDFNumber)?.asNumber()??1;if(rotation%90||!Number.isFinite(unit)||unit<=0)throw new Error('visual_pdf_page_geometry_unsupported');const rotated=rotation===90||rotation===270;sizes.push([(rotated?crop.height:crop.width)*unit,(rotated?crop.width:crop.height)*unit]);}}
  catch(error){await source.destroy();throw error;}
  // 票41: page 0 is rasterized before the session opens; the remaining pages
  // are rasterized serially in the background and interleaved with detection,
  // so the first actionable page no longer waits for every page to decode.
  // Rasterization stays one page at a time on the pdfjs document (the previous
  // serial order). A failed rasterization rejects that page and every later
  // one, so detection fails closed; a closed session stops the chain.
  const settle:{resolve:()=>void;reject:(error:unknown)=>void}[]=[];
  for(const [pdfWidth,pdfHeight] of sizes){let resolve!:()=>void,reject!:(error:unknown)=>void;const ready=new Promise<void>((res,rej)=>{resolve=res;reject=rej;});ready.catch(()=>{});settle.push({resolve,reject});pages.push(blank(pdfWidth,pdfHeight,ready));}
  const textItems=pages.map(()=>[] as typeof source.items);
  for(const item of source.items)textItems[item.pageIndex]!.push(item);
  const raster=async(i:number)=>{
   if(!extraOcr)pages[i]!.textLayer=await positionedText(source,i,textItems[i]!,2);
   if(!pages[i]!.textLayer&&source.pages[i]!.width===pages[i]!.pdfWidth&&source.pages[i]!.height===pages[i]!.pdfHeight){
    pages[i]!.supplement=await positionedText(source,i,textItems[i]!,2,true);
   }
   await fill(pages[i]!,await source.rasterizePage(i,[],{scale:2,jpegQuality:100}));settle[i]!.resolve();};
  try{await raster(0);}catch(error){await source.destroy();throw error;}
  const session=new VisualReviewSession(input,format,pages);
  session.#raster=(async()=>{let next=1;try{for(;next<pages.length;next+=1){if(session.#phase==='closed')break;await raster(next);}}catch(error){for(const pending of settle)pending.reject(error);}finally{for(const pending of settle.slice(next))pending.reject(new Error('visual_session_closed'));await source.destroy();}})();
  return session;
 }
 #manualDraft?:VisualDraft;
 attachManualDraft(store:NonNullable<ReturnType<typeof openStudioDraft>>){
  this.#manualDraft=new VisualDraft(store,this.inputSha256,this.#pages.length);
  this.#pages.forEach((page,index)=>{if(page.assessment)this.#resumePage(index,page);});
 }
 #resumePage(index:number,page:Page){
  const boxes=this.#manualDraft?.restore(index,page);
  if(!boxes?.length)return;
  page.originalViewed=false;
  // Keep normal validation, undo and audit, without republishing a partial draft.
  for(const box of boxes)this.#applyDecision({op:'add',page:index,revision:page.revision,box});
 }
 snapshot(){return{schemaVersion:'visual-review-state-v1',...(this.#manualDraft?{manualDraft:this.#manualDraft.status()}:{}),format:this.format,inputSha256:this.inputSha256,phase:this.#phase,verifiedPages:this.#verifiedPages,perceptionReady:this.#perception!==null,productionQualification:false,pages:this.#pages.map((page,index)=>({index,...this.#protection(index),width:page.width,height:page.height,pdfWidth:page.pdfWidth,pdfHeight:page.pdfHeight,revision:page.revision,confirmed:page.confirmed===page.revision,canUndo:this.#history.get(page)?.canUndo??false,canRedo:this.#history.get(page)?.canRedo??false,previewed:page.previewed===page.revision,boxes:page.boxes.map(box=>({...box})),assessment:page.assessment,dispositions:page.dispositions.map(item=>({...item}))}))};}
 /** Ticket 35: the transcript source — the FIRST scan's OCR text per page with
  * the ticket-34 verdict. Rescan passes never overwrite #analyses, so this is
  * the initial recognition the ticket names. Fails closed without perception. */
 transcriptPages():readonly{page:number;state:VisualPageState;text:string}[]{
  if(this.#perception===null||this.#analyses.length!==this.#pages.length)throw new Error('visual_perception_models_required');
  return this.#pages.map((page,index)=>({page:index+1,state:page.assessment?.state??'clean',text:this.#analyses[index]!.ocr.text}));
 }
 draft():VisualReviewDraft{if(this.#pages.some(page=>page.width===0))throw new Error('visual_page_not_ready');return{schemaVersion:'visual-review-draft-v1',inputSha256:this.inputSha256,format:this.format,pages:this.#pages.map((page,index)=>({page:index,sourcePageSha256:page.digest,width:page.width,height:page.height,revision:page.revision,boxes:page.boxes.map(box=>({...box}))}))};}
 /** A restored decision is not a restored observation or human confirmation. */
 restoreDraft(value:unknown):void{
  this.#editable();if(this.#pages.some(page=>page.width===0))throw new Error('visual_page_not_ready');const invalid=():never=>{throw new Error('visual_draft_invalid');},keys=(object:unknown,allowed:string[])=>{if(!object||typeof object!=='object'||Array.isArray(object)||Object.keys(object).some(key=>!allowed.includes(key)))invalid();};
  keys(value,['schemaVersion','inputSha256','format','pages']);const draft=value as VisualReviewDraft;if(draft.schemaVersion!=='visual-review-draft-v1'||draft.inputSha256!==this.inputSha256||draft.format!==this.format||!Array.isArray(draft.pages)||draft.pages.length!==this.#pages.length)invalid();
  const ids=new Set<number>(),restored:VisualBox[][]=[];
  for(let i=0;i<this.#pages.length;i++){const saved=draft.pages[i]!,page=this.#pages[i]!;keys(saved,['page','sourcePageSha256','width','height','revision','boxes']);if(saved.page!==i||saved.sourcePageSha256!==page.digest||saved.width!==page.width||saved.height!==page.height||!Number.isSafeInteger(saved.revision)||saved.revision<0||!Array.isArray(saved.boxes))invalid();
   restored.push(saved.boxes.map(box=>{keys(box,['id','kind','category','decision','x','y','width','height','shape']);if(!Number.isSafeInteger(box.id)||box.id<1||ids.has(box.id)||!['ocr','face','seal','signature','barcode','manual'].includes(box.kind)||!['mask','keep'].includes(box.decision)||box.shape!=='rect'||![box.x,box.y,box.width,box.height].every(Number.isFinite)||box.x<0||box.y<0||box.width<=0||box.height<=0||box.x+box.width>page.width||box.y+box.height>page.height||box.category!==undefined&&(typeof box.category!=='string'||!/^[a-z0-9_]{1,80}$/i.test(box.category)))invalid();ids.add(box.id);return{...box};}));
  }
  this.#preview=undefined;this.#rescans.clear();this.#history.clear();this.#nextId=1;
  for(let i=0;i<this.#pages.length;i++){
   const page=this.#pages[i]!,boxes=restored[i]!;
   // Only the new scan decides what is mandatory. Draft ordering and IDs
   // may differ, so bind the fresh positions to the reissued IDs.
   const idsByProposal=new Map<number,number>();
   for(const fresh of page.boxes){
    let at=boxes.findIndex(old=>old.kind===fresh.kind&&old.category===fresh.category&&
      old.x===fresh.x&&old.y===fresh.y&&old.width===fresh.width&&old.height===fresh.height);
    if(at===-1)at=boxes.push({...fresh})-1;
    idsByProposal.set(fresh.id,this.#nextId+at);
   }
   for(const hit of this.#required.get(i)??[])hit.id=idsByProposal.get(hit.id)??invalid();
   page.boxes=boxes.map(box=>({...box,id:this.#nextId++}));
   page.revision=draft.pages[i]!.revision+1;
   page.confirmed=null;page.previewed=null;page.originalViewed=false;page.dispositions=[];
  }
 }
 #page(index:number):Page{if(!Number.isInteger(index)||!this.#pages[index])throw new Error('visual_page_invalid');return this.#pages[index]!;}
 #isClosed(){return this.#phase==='closed';}
 #editable(){if(this.#phase!=='reviewing')throw new Error('visual_session_busy_or_closed');}
 /** 票35b: the review panel may open once the FIRST page's perception results
  * are published; the remaining pages arrive progressively. Resolves at that
  * point, rejects if detection settled without publishing any page. */
 panelReady():Promise<void>{
  if(this.#panelGate===null)throw new Error('visual_panel_gate_not_armed');
  return this.#panelGate;
 }
 /** Page-level bounded concurrency (票35b: 2–3 in flight; default 2 — the low
  * end of the band, see the measured note below). Pages publish in page order
  * regardless of completion order, so box ids, revisions and the snapshot stay
  * identical to the serial run (逐页框一致). A page error fails the whole
  * detection fail-closed; a session closed (cancelled) mid-run publishes
  * nothing further and resolves without delivering anything.
  *
  * Measured (real-density fixture tiled from an actual scanned page, 8 pages,
  * detect wall total): serial 292.6s, concurrency 2 266.6s (−9%), concurrency
  * 3 316.7s (+8%, first page 3.1× slower); real 97-page text PDF S07: serial
  * 229s (pre-change record) vs concurrency 3 514s. On dense real pages the
  * shared ORT sessions contend, so 3 in flight regresses — 2 is the shipped
  * default, 3 stays available via the option. */
 async detect(engine:Engine,options:{modelsDir?:string;vaultRoot?:string;pageConcurrency?:number}={}):Promise<void>{
  this.#editable();if(this.#perception)throw new Error('visual_perception_already_ready');
  if(options.pageConcurrency!==undefined&&(!Number.isInteger(options.pageConcurrency)||options.pageConcurrency<1||options.pageConcurrency>3))throw new Error('visual_detect_concurrency_invalid');
  this.#pageConcurrency=options.pageConcurrency??2;
  this.#phase='detecting';
  let openGate!:()=>void,failGate!:(error:unknown)=>void,opened=false;this.#panelGate=new Promise<void>((resolve,reject)=>{openGate=resolve;failGate=reject;});
  // Callers that never await panelReady (e.g. the single-image MCP path) must
  // not turn a detection failure into an unhandled rejection — the error is
  // still surfaced by detect() itself and by every panelReady awaiter.
  this.#panelGate.catch(()=>{});
  const work=(async()=>{
   try{
    // Start verification and model loading on the existing NER thread
    // while ORT builds the vision sessions. Never admit a failed warmup.
    const parallel=availableParallelism()>1;
    const ready=parallel?engine.prepareNer?.({shareCpu:true}).then(()=>true,()=>false):undefined;
    const perception=await createVisualPerception(engine,options,this.#pages.length>1 && parallel);
    try{
     if((await ready)===false)throw new Error('visual_primary_ner_unavailable');
     const analyses=new Array<Analysis|undefined>(this.#pages.length);let published=0;
     const publishReady=()=>{while(published<this.#pages.length&&analyses[published]!==undefined){
      const index=published++;const page=this.#pages[index]!,analysis=analyses[index]!;
      this.#analyses.push(analysis);
      if(this.#perception===null)this.#perception=perception;
      page.assessment=assessPage({width:page.width,height:page.height,inkRatio:page.inkRatio,ocrLineCount:analysis.ocr.lines.length,lineBoxes:analysis.ocr.lines.map(line=>rectangle(line.box,page.width,page.height)),autoBoxes:analysis.observations.map(item=>item.box)});
      page.boxes=analysis.observations.map(item=>({...item.box,id:this.#nextId++,kind:item.kind,...(item.category?{category:item.category}:{}),decision:'mask'}));
      this.#history.delete(page);page.revision++;page.confirmed=null;page.previewed=null;page.dispositions=[];this.#resumePage(index,page);}
      if(!opened&&published>0){opened=true;openGate();}};
     // Pixel-identical pages within this initial pass share perception
     // only. Each has independent boxes, revisions and confirmation.
     const repeated=new Map<string,Promise<Analysis>>();
     let failed:unknown=null;
     const detectPage=async(index:number)=>{
      if(failed!==null||this.#phase!=='detecting')return;
      try{
       const page=this.#pages[index]!;await page.ready;if(this.#phase!=='detecting')return;
       let analysis=page.textLayer?undefined:repeated.get(page.digest);
       if(!analysis){
        analysis=observe(page.image,perception,[],{first:index===0,textLayer:page.textLayer});
        if(repeated.size>=24)repeated.delete(repeated.keys().next().value!);
        if(!page.textLayer)repeated.set(page.digest,analysis);
       }
       const scanned=await analysis;
       analyses[index]=scanned;
       // A line, logo or scan rules out the text-only shortcut. Keep real
       // OCR and also check positioned strings for partially read fields.
       const layer=page.supplement;
       if(layer && layer.width===page.width && layer.height===page.height){
        const detected=await engine.detectText(layer.text,{shareCpu:true});
        if(!detected.ner.available)throw new Error('visual_primary_ner_unavailable');
        const observations=[...scanned.observations];
        for(const span of detected.spans){
         if(actionForDetection(engine.mode,span)==='keep')continue;
         for(const coords of ocrSpanBoxes(layer,span.start,span.end)){
          const box=rectangle(coords,page.width,page.height);
          if(observations.some(item=>item.kind==='ocr'&&contains(item.box,box)))continue;
          observations.push({kind:'ocr',category:span.type,box,surface:layer.text.slice(span.start,span.end)});
         }
        }
        analyses[index]={...scanned,observations};
       }
      }
      catch(error){failed??=error;return;}
      if(this.#phase!=='detecting')return;
      publishReady();
     };
     // Dedicate the first inference to page one. Other workers previously
     // competed for the same sessions before anything was visible.
     await detectPage(0);
     if(failed===null&&this.#phase==='detecting'){
      await runBounded(this.#pages.length-1,this.#pageConcurrency,index=>detectPage(index+1));
     }
     perception.ocr.clearLineCache();
     if(failed!==null)throw failed;
     if(this.#phase!=='detecting')throw new Error('visual_session_closed');
     if(published!==this.#pages.length||this.#analyses.length!==this.#pages.length)throw new Error('visual_detection_incomplete');
     // Reopen only pages whose proposals changed after the last page
     // arrived. Keep the same ownership for the original and for readback.
     const texts=this.#analyses.map(a=>a.ocr),terms=engine.mandatoryTerms??[];
     const names=new Set<string>();
     for(const analysis of this.#analyses)for(const item of analysis.observations){
      if(item.category==='org_suffix'&&item.surface)names.add(literalKey(item.surface));
     }
     const changed=new Set<number>();
     const propose=(index:number,hit:PixelBox,mandatory:boolean)=>{
      const page=this.#pages[index]!,box=rectangle(hit,page.width,page.height);
      const existing=page.boxes.find(item=>item.kind!=='manual'&&item.decision==='mask'&&contains(item,box,0));
      const id=existing?.id??this.#nextId++;
      if(mandatory){
       const required=this.#required.get(index)??[];
       required.push({id,box:rectangle(hit,page.width,page.height,0)});
       this.#required.set(index,required);
      }
      if(existing)return;
      page.boxes.push({...box,id,kind:'ocr',category:mandatory?'custom':'org_suffix',decision:'mask'});
      changed.add(index);
     };
     for(const [index,hits] of pageTerms(texts,terms))for(const hit of hits)propose(index,hit,true);
     for(const hit of pageContinuations(texts,terms,names))propose(hit.index,hit.box,hit.mandatory);
     for(const index of changed){
      const page=this.#pages[index]!;
      page.revision++;page.confirmed=null;page.previewed=null;
      this.#history.delete(page);
     }}
    catch(error){
     this.#perception=this.#perception===perception?null:this.#perception;
     const cleanup=await Promise.allSettled([perception.ocr.dispose(),perception.face.dispose(),perception.seal.dispose(),perception.signature.dispose()]);if(cleanup.some(result=>result.status==='rejected'))throw new Error('visual_perception_initialization_cleanup_failed',{cause:error});
     // 票35b: pages already published must not leave a half-detected session
     // open for decisions — close it (fail-closed) before surfacing.
     const cancelled=this.#phase==='closed';
     if(this.#analyses.length>0)this.#phase='closed';
     if(!opened)failGate(cancelled?new Error('visual_session_closed'):error);
     if(cancelled)return; // cancelled: no panel opened, nothing delivered
     throw error;}}
   catch(error){if(!opened)failGate(error);throw error;}
   finally{if(this.#phase==='detecting')this.#phase='reviewing';}
  })();
  this.#detectWork=work;
  try{await work;}finally{if(this.#detectWork===work)this.#detectWork=null;}
 }
 async original(index:number):Promise<Uint8Array>{const page=this.#page(index);if(this.#phase==='closed')throw new Error('visual_session_closed');await page.ready;page.originalViewed=true;return Uint8Array.from(page.image);}
 async preview(index:number,revision:number){
  const page=this.#page(index);
  const assertCurrent=()=>{if(this.#isClosed()||revision!==page.revision)throw Error('visual_preview_stale');};
  assertCurrent();await page.ready;assertCurrent();
  // Reopening a verified preview must not pay for another PNG decode,
  // encode and pixel comparison. Only keep the most recent page.
  const previous=this.#preview;
  if(this.#preview?.page!==page||this.#preview.revision!==revision){
   const result=renderNormalizedPage(page.image,page.boxes.filter(box=>box.decision==='mask'));
   this.#preview={page,revision,result};
   result.catch(()=>{if(this.#preview?.result===result)this.#preview=undefined;});
  }
  const result=await this.#preview.result;
  assertCurrent();page.previewed=revision;
  // Native inference can block the request loop. Let the next preview
  // finish before handing its predecessor to the single rescan slot.
  if(previous&&previous.page!==page)this.#startRescan(previous);
  return {image:Uint8Array.from(result.image),report:{...result.report}};
 }
 decision(body:VisualDecision):void{
  this.#applyDecision(body);
  if(body.op!=='confirm')this.#manualDraft?.save(body.page,this.#page(body.page));
 }
 #applyDecision(body:VisualDecision):void{
  const page=this.#page(body.page);
  // 票41: while later pages are still being recognized, the pages already
  // published are actionable (the reviewer reads page 1 meanwhile); a page
  // not published yet, or not rasterized yet, refuses every decision. Export
  // still waits for the whole detection (renderApproved).
  if(this.#phase!=='reviewing'&&this.#phase!=='detecting')throw new Error('visual_session_busy_or_closed');
  if(page.width===0||(this.#phase==='detecting'&&page.assessment===null))throw new Error('visual_page_not_ready');
  if(body.revision!==page.revision)throw new Error('visual_revision_stale');
  if(body.op==='confirm'){if(!page.originalViewed||page.previewed!==page.revision)throw new Error('visual_actual_preview_required');if(page.assessment!==null&&blockingPageState(page.assessment.state)&&!page.boxes.some(box=>box.kind==='manual'&&box.decision==='mask'))throw new Error('visual_unresolved_page_requires_disposition');page.confirmed=page.revision;return;}
  const history=this.#history.get(page)??new VisualHistory();
  this.#history.set(page,history);
  if(body.op==='undo')history.undo();
  else if(body.op==='redo')history.redo();
  else if(body.op==='add'){
   const box=body.box;
   if(!box||!validManualBox(box,page.width,page.height))throw new Error('visual_box_invalid');
   const manual:VisualBox={x:box.x,y:box.y,width:box.width,height:box.height,shape:'rect',id:this.#nextId++,kind:'manual',decision:'mask'};
   const count=page.dispositions.length;
   history.change(()=>{
    page.boxes.push(manual);
    if(page.assessment!==null&&blockingPageState(page.assessment.state))page.dispositions.push({kind:manual.x===0&&manual.y===0&&manual.width===page.width&&manual.height===page.height?'blacken':'boxes',revision:page.revision+1});
   },()=>{page.boxes.pop();page.dispositions.length=count;});
  }
  else if(body.op==='remove'||body.op==='restore'){
   const box=page.boxes.find(box=>box.id===body.id);if(!box)throw new Error('visual_box_missing');
   const before=box.decision,after=body.op==='remove'?'keep':'mask';
   history.change(()=>{box.decision=after;},()=>{box.decision=before;});
  }
  else if(body.op==='keep_many'||body.op==='keep_category'){
   // 票42: one explicit page-scoped "keep" for several boxes — the listed ids,
   // or every mask box of one category on this page. Validated whole before
   // anything changes; one revision bump; each box keeps its own mask/keep
   // decision in the signed plan. This is a disposition, not a confirmation:
   // the page still needs a fresh candidate view and its own confirm.
   const wanted=body.op==='keep_many'?body.ids:body.category;
   if(body.op==='keep_many'&&(!Array.isArray(wanted)||!wanted.every(id=>Number.isSafeInteger(id))))throw new Error('visual_box_invalid');
   if(body.op==='keep_category'&&(typeof wanted!=='string'||wanted.length===0))throw new Error('visual_box_invalid');
   const targets=body.op==='keep_many'?[...new Set(wanted as number[])].map(id=>page.boxes.find(box=>box.id===id)):page.boxes.filter(box=>box.decision==='mask'&&(box.category??box.kind)===wanted);
   if(targets.length===0||targets.some(box=>box===undefined))throw new Error('visual_box_missing');
   const masked=targets.filter(box=>box!.decision==='mask');
   history.change(()=>{for(const box of masked)box!.decision='keep';},()=>{for(const box of masked)box!.decision='mask';});
  }
  else throw new Error('visual_operation_invalid');this.#rescans.delete(page);page.revision++;page.confirmed=null;page.previewed=null;
 }
 async renderApproved(){
  this.#editable();if(!this.#perception)throw new Error('visual_perception_models_required');if(this.#pages.some(page=>page.confirmed!==page.revision))throw new Error('visual_all_pages_must_be_confirmed');this.#phase='applying';this.#verifiedPages=0;
  try{const rendered:Awaited<ReturnType<typeof renderVisualPage>>[]=[];
   // 票30视觉半: every failing page is collected (the loop no longer stops at
   // the first one) so the interception names 哪页、哪类、几处 in one body.
   // The gate verdict is unchanged — any block still fails the delivery.
   const perception=this.#perception;
   // 票35b: the masked rescan and the re-rasterized final rescan run with the
   // same page-level bounded concurrency as detection. Per-page blocks are
   // merged in page order, so the interception detail and the reports arrays
   // stay exactly the serial version's (逐页框一致).
   const pageReports:(Record<string,unknown>|undefined)[]=new Array(this.#pages.length),pageBlocks:VisualBlockPage[][]=this.#pages.map(()=>[]);
   const readback:OcrImageResult[]=[];
   const check=async(i:number,analysis:Analysis,image:Uint8Array):Promise<{checked:Awaited<ReturnType<typeof visualRescanApproval>>|null;blocks:VisualBlockPage[]}>=>{const page=this.#pages[i]!;
    if(perception.engine.mandatoryTerms?.length)readback[i]=analysis.ocr;
    try{return{checked:await visualRescanApproval({initial:this.#analyses[i]!.observations,initialOcrText:this.#analyses[i]!.ocr.text,rescan:analysis,page:{width:page.width,height:page.height,image:page.image},rescanImage:image,boxes:page.boxes}),blocks:[]};}
    catch(error){if(!(error instanceof VisualBlockError))throw error;const detail=error.detail as VisualRescanBlockDetail,entries=detail.kinds.length?detail.kinds:[{kind:'ocr',residuals:0}],produced:VisualBlockPage[]=[];for(const kind of entries)produced.push({page:i+1,kind:kind.kind,residuals:kind.residuals,money:detail.money,dates:detail.dates,boxes:detail.boxes.filter(box=>box.kind===kind.kind)});return{checked:null,blocks:produced};}};
   const blockError=(blocks:VisualBlockPage[])=>{const code=blocks.some(block=>block.residuals>0)?'visual_perception_residual_requires_review':'visual_ocr_legal_facts_changed';return new VisualBlockError(code,{pages:blocks});};
   const blocksOf=(list:VisualBlockPage[][])=>{
    const blocks=list.flat();
    for(const [i,hits] of pageTerms(readback,perception.engine.mandatoryTerms??[],true)){
     const page=this.#pages[i]!;
     blocks.push({page:i+1,kind:'ocr',residuals:hits.length,money:0,dates:0,
      boxes:hits.map(hit=>({...rectangle(hit,page.width,page.height),kind:'ocr'}))});
    }
    const required=perception.engine.mandatoryTerms??[];
    if(required.length)for(const hit of pageContinuations(readback,required,new Set(),true)){
     const page=this.#pages[hit.index]!;
     blocks.push({page:hit.index+1,kind:'ocr',residuals:1,money:0,dates:0,
       boxes:[{...rectangle(hit.box,page.width,page.height),kind:'ocr'}]});
    }
    return blocks;
   };
   const missing:VisualBlockPage[]=[];
   for(const index of this.#required.keys()){
    const boxes=this.#uncovered(index).map(hit=>({...hit.box,kind:'ocr'}));
    if(boxes.length)missing.push({page:index+1,kind:'ocr',residuals:boxes.length,money:0,dates:0,boxes});
   }
   if(missing.length)throw blockError(missing);
   await this.#background;
   if(this.#isClosed())throw Error('visual_session_closed');
   await runBounded(this.#pages.length,this.#pageConcurrency,async i=>{
    const page=this.#pages[i]!,masks=page.boxes.filter(box=>box.decision==='mask');
    const result=await renderNormalizedPage(page.image,masks);
    const prior=this.#rescans.get(page),digest=hash(result.image);
    const reuse=prior!==undefined&&prior.revision===page.revision&&prior.digest===digest;
    const analysis=reuse?prior.analysis:await observe(result.image,perception,masks);
    if(!reuse&&!this.#isClosed()&&this.#pages.length>1){
     this.#rescans.set(page,{revision:page.revision,digest,analysis});
    }
    const outcome=await check(i,analysis,result.image);
    rendered[i]=result;
    pageReports[i]=outcome.checked===null?undefined:{page:i,pixels:result.report,
     initial:this.#analyses[i]!.modelEvidence,rescan:outcome.checked,
     maskedRescanSource:reuse?'same_revision_identical_render':'export',productionQualification:false};
    pageBlocks[i]=outcome.blocks;
    this.#verifiedPages++;
   });
   let blocks=blocksOf(pageBlocks);
   if(this.#phase!=='applying')throw new Error('visual_session_closed');
   if(blocks.length)throw blockError(blocks);
   const output=this.format==='pdf'?await rebuildVisualPdf(rendered.map((result,i)=>({...this.#pages[i]!,image:result.image}))):rendered[0]!.image;
   if(this.format==='pdf'){
    const final=await openPdf(output);
    try{
     await runBounded(this.#pages.length,this.#pageConcurrency,async i=>{
      const image=await final.rasterizePage(i,[],{scale:2,jpegQuality:100,format:'png'});
      const report=pageReports[i]!;
      // Each independently rendered PDF page is compared against the
      // freshly scanned masked raster. Reuse only for identical RGB data
      // and dimensions. A single changed pixel forces a fresh scan.
      const decode=(bytes:Uint8Array)=>sharp(bytes).flatten({background:'#ffffff'})
       .removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
      const [candidate,delivered]=await Promise.all([decode(rendered[i]!.image),decode(image)]);
      if(candidate.info.width===delivered.info.width&&candidate.info.height===delivered.info.height&&candidate.data.equals(delivered.data)){
       report.finalBinaryPageRescan=report.rescan;
       report.finalVerificationMethod='identical_decoded_pixels_after_pdf_render';
      }else{
       const masks=this.#pages[i]!.boxes.filter(box=>box.decision==='mask');
       const outcome=await check(i,await observe(image,perception,masks),image);
       if(outcome.checked!==null)report.finalBinaryPageRescan=outcome.checked;
       report.finalVerificationMethod='full_rescan_after_pdf_render';
       pageBlocks[i]=outcome.blocks;
      }
      this.#verifiedPages++;
     });
    }finally{await final.destroy();}
   }
   if(this.#phase!=='applying')throw new Error('visual_session_closed');
   blocks=blocksOf(pageBlocks);
   if(blocks.length)throw blockError(blocks);
   const reports=pageReports as Record<string,unknown>[];
   // Ticket 34: the delivery status is derived from the actual gate results,
   // never asserted. Any failed gate (residuals, utility conservation, PDF
   // final rescan, or a blocking page state without a manual disposition)
   // fails closed instead of producing a plan.
   const gates=reports.map((report,i)=>{const page=this.#pages[i]!,rescan=report.rescan as{residuals:number;utility:{status:string}},final=report.finalBinaryPageRescan as{residuals:number;utility:{status:string}}|undefined,blocking=page.assessment!==null&&blockingPageState(page.assessment.state),dispositioned=page.boxes.some(box=>box.kind==='manual'&&box.decision==='mask');
    return{page:i,assessment:page.assessment,dispositions:page.dispositions,dispositionRequired:blocking,dispositioned,residuals:rescan.residuals,utility:rescan.utility.status,finalBinaryResiduals:final===undefined?null:final.residuals,finalBinaryUtility:final===undefined?null:final.utility.status,ok:rescan.residuals===0&&rescan.utility.status==='pass'&&(final===undefined||final.residuals===0&&final.utility.status==='pass')&&(!blocking||dispositioned)};});
   const verificationStatus:'pass'|'failed'=gates.every(gate=>gate.ok)?'pass':'failed';
   if(verificationStatus!=='pass')throw new Error('visual_delivery_gate_failed');
   this.#rescans.clear();
   const plan={schemaVersion:'visual-review-plan-v1',inputSha256:this.inputSha256,outputSha256:hash(output),format:this.format,pages:this.#pages.map((page,i)=>({page:i,sourcePageSha256:page.digest,outputPageSha256:hash(rendered[i]!.image),width:page.width,height:page.height,pdfWidth:page.pdfWidth,pdfHeight:page.pdfHeight,revision:page.revision,confirmedRevision:page.confirmed,boxes:page.boxes,assessment:page.assessment,dispositions:page.dispositions})),verification:{status:verificationStatus,gates,reports,productionQualification:false,unproven:['recognition quality is not established by successful loading or rescan','independent semantic quality qualification is not established by this visual report','source PDF rasterization uses JPEG quality 100 at scale 2 before normalized PNG review']}};
   return{input:Uint8Array.from(this.#input),output,plan};
  }catch(error){if(this.#phase==='applying')this.#phase='reviewing';throw error;}
 }
 markApplied(){if(this.#phase!=='applying')throw new Error('visual_session_closed');this.#phase='applied';}
 publicationFailed(){if(this.#phase==='applying')this.#phase='reviewing';}
 cancel(){this.#phase='closed';this.#rescans.clear();this.#preview=undefined;this.#history.clear();}
 async dispose(){this.cancel();await this.#background;const work=this.#detectWork;this.#detectWork=null;if(work!==null){try{await work;}catch{/* cancelled mid-detection: a closing session discards detection outcomes — nothing can be delivered (fail-closed by phase) */}}
  await this.#raster; // stops on close and destroys the pdfjs document
  const perception=this.#perception;this.#perception=null;if(perception){const results=await Promise.allSettled([perception.ocr.dispose(),perception.face.dispose(),perception.seal.dispose(),perception.signature.dispose()]);if(results.some(result=>result.status==='rejected'))throw new Error('visual_perception_dispose_failed');}}
}

export const prepareVisualReview=(input:Uint8Array,options:{format:'image'|'pdf';extraOcr?:boolean})=>VisualReviewSession.open(input,options.format,options.extraOcr);
export async function startVisualReviewServer(options:{session:VisualReviewSession;vaultRoot:string;matterId:string;outPath:string;studioOrigin?:string;port?:number;onDraft?:(draft:VisualReviewDraft)=>void;onPlan?:(plan:unknown)=>void}){
 const studio=options.studioOrigin,studioToken=process.env.LCA_STUDIO_TOKEN;
 if(studio!==undefined&&(!/^http:\/\/127\.0\.0\.1:\d+$/.test(studio)||!studioToken))throw new Error('studio_origin');
 if(extname(options.outPath).toLowerCase()!==(options.session.format==='pdf'?'.pdf':'.png'))throw new Error('visual_output_extension_required');
 const draft=studio&&process.send?openStudioDraft(options.vaultRoot,options.matterId,process.env.LCA_STUDIO_EDITION,'visual'):undefined;
 const lock=acquireMatterLock(options.vaultRoot,options.matterId),token=randomBytes(32).toString('hex'),base=`/${token}`,session=options.session;
 try{if(draft)session.attachManualDraft(draft);}catch(error){releaseMatterLock(lock);throw error;}
 let origin='',cancelled=false;const pending=new Set<Promise<void>>();let finish!:()=>void,fail!:(error:unknown)=>void;const closed=new Promise<void>((resolve,reject)=>{finish=resolve;fail=reject;});
 const json=(res:ServerResponse,status:number,value:unknown)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
 async function handle(req:IncomingMessage,res:ServerResponse){
  if(req.headers.host!==origin.slice(7)||req.headers.origin!==undefined&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site'){json(res,403,{error:'visual_origin_rejected'});return;}
  const url=new URL(req.url??'/',origin);if(!url.pathname.startsWith(base+'/')){json(res,404,{error:'visual_not_found'});return;}
  const path=url.pathname.slice(base.length);
  if(req.method==='GET'&&path==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; frame-ancestors "+(studio??"'none'")+"; base-uri 'none'",'referrer-policy':'no-referrer'});res.end(VISUAL_PANEL_HTML);return;}
  if(studio&&req.headers['x-lca-token']!==studioToken){json(res,403,{error:'visual_origin_rejected'});return;}
  if(req.method==='GET'&&path==='/api/state'){json(res,200,session.snapshot());return;}
  if(req.method==='GET'&&path==='/api/page'){const index=Number(url.searchParams.get('page')),image=url.searchParams.get('view')==='original'?await session.original(index):(await session.preview(index,Number(url.searchParams.get('revision')))).image;res.writeHead(200,{'content-type':'image/png','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(image);return;}
  if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-lca-review']!=='1'){json(res,403,{error:'visual_write_origin_guard'});return;}
  if(path==='/api/shutdown'){if(session.snapshot().phase!=='applied')throw new Error('visual_save_before_close_required');json(res,200,{closed:true,saved:true});close();return;}
  if(path==='/api/cancel'){if(!['reviewing','detecting'].includes(session.snapshot().phase))throw new Error('visual_session_busy_or_closed');session.cancel();json(res,200,{cancelled:true});close();return;}
  if(path==='/api/apply'){
   // Only the request that acquired approval may roll back publication.
   // renderApproved handles its own failures, including a busy session.
   const result=await session.renderApproved();
   try{
    if(cancelled)throw new Error('visual_session_closed');
    options.onPlan?.(result.plan);
    saveReviewApproval(options.vaultRoot,result.input,result.output,result.plan,options.matterId);
    verifyReviewApproval(options.vaultRoot,result.input,result.output,result.plan,options.matterId);
    if(cancelled)throw new Error('visual_session_closed');
    try{publishNewFileSync(options.outPath,result.output);}catch{throw new Error('visual_save_failed');}
    session.markApplied();
    // Drain this response like the text panel. The manual close helper forces pending
    // connections down and is reserved for cancellation or manual close.
    if(studio&&process.send){res.shouldKeepAlive=false;server.close();}
    json(res,200,{schemaVersion:'visual-review-apply-v1',outputSha256:hash(result.output),pages:result.plan.pages.length,productionQualification:false,verification:result.plan.verification});
   }catch(error){session.publicationFailed();throw error;}
   return;
  }
  if(path==='/api/decision'){let size=0,body='';for await(const chunk of req){size+=chunk.length;if(size>16384)throw new Error('visual_request_too_large');body+=chunk.toString('utf8');}let value;try{value=JSON.parse(body);}catch{throw new Error('visual_json_invalid');}session.decision(value);options.onDraft?.(session.draft());json(res,200,session.snapshot());return;}
  json(res,404,{error:'visual_not_found'});
 }
 // 票30视觉半: interception errors expose their structured page detail
 // (page/kind/counts only) beside the code — the panel locates the page.
 const server=createServer((req,res)=>{const work=handle(req,res).catch(error=>{const message=error instanceof Error&&/^visual_[a-z0-9_]+$/.test(error.message)?error.message:'visual_request_failed';const detail=error instanceof VisualBlockError&&'pages' in error.detail?error.detail:null;json(res,409,detail?{error:message,pages:detail.pages}:{error:message});}).finally(()=>pending.delete(work));pending.add(work);});
 function close(){if(cancelled)return;cancelled=true;session.cancel();server.close();server.closeAllConnections();}
 server.once('close',()=>{void(async()=>{try{try{await Promise.allSettled([...pending]);await session.dispose();}finally{releaseMatterLock(lock);}finish();}catch(error){fail(error);}})();});
 try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',()=>resolve());});}catch(error){try{await session.dispose();}finally{releaseMatterLock(lock);}throw error;}
 const address=server.address();if(!address||typeof address==='string')throw new Error('visual_listen_failed');origin=`http://127.0.0.1:${address.port}`;
 return{url:`${origin}${base}/`,port:address.port,close,closed};
}
