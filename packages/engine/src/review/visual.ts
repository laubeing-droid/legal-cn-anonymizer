import {createHash,randomBytes} from 'node:crypto';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {extname} from 'node:path';
import {PDFDocument,PDFName,PDFNumber,PDFDict,PDFRawStream,decodePDFRawStream} from '@cantoo/pdf-lib';
import sharp from 'sharp';
import {actionForDetection,type Engine} from '../engine.ts';
import {OcrSession,ocrSpanBoxes,type OcrImageResult} from '../ocr/pipeline.ts';
import {FaceSession} from '../face/yunet.ts';
import {SealSession} from '../seal/detect.ts';
import {SignatureSession} from '../signature/detect.ts';
import {detectBarcodes} from '../barcode/detect.ts';
import {scrubImageBuffer,type ImageMaskBox} from '../writeback/image.ts';
import {openPdf} from '../writeback/pdf-read.ts';
import {inspectPdfHidden} from '../writeback/pdf.ts';
import {acquireMatterLock,releaseMatterLock} from '../ledger/matterlock.ts';
import {publishNewFileSync} from '../storage.ts';
import {CodeLedger} from '../ledger/ledger.ts';
import {verifyDelivery} from '../verify/verify.ts';
import {saveReviewApproval,verifyReviewApproval} from './approval.ts';
import {VISUAL_PANEL_HTML} from './visual-panel.ts';

const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
type Kind='ocr'|'face'|'seal'|'signature'|'barcode'|'manual';
export interface VisualBox extends ImageMaskBox {id:number;kind:Kind;category?:string;decision:'mask'|'keep';}
interface Page {image:Uint8Array;width:number;height:number;pdfWidth:number;pdfHeight:number;revision:number;confirmed:number|null;previewed:number|null;originalViewed:boolean;boxes:VisualBox[];}
interface Observation {kind:Exclude<Kind,'manual'>;box:ImageMaskBox;category?:string;surface?:string;}
interface Analysis {ocr:OcrImageResult;observations:Observation[];modelEvidence:Record<string,unknown>;}
interface Perception {engine:Engine;ocr:OcrSession;face:FaceSession;seal:SealSession;signature:SignatureSession;}
export interface VisualPixelReport {status:'pass';width:number;height:number;maskedPixels:number;outsidePixels:number;outsideChanged:0;uncoveredMaskPixels:0;metadataStripped:true;}

/** The first decode applies EXIF orientation and removes transparent hidden RGB.
 * All boxes and outside-pixel comparisons use these normalized opaque RGB pixels. */
async function normalized(input:Uint8Array):Promise<Buffer>{return sharp(input).rotate().flatten({background:'#ffffff'}).removeAlpha().toColourspace('srgb').png().toBuffer();}

/** Actual native masking followed by an independent fresh raw-pixel comparison. */
export async function renderVisualPage(image:Uint8Array,boxes:readonly ImageMaskBox[]):Promise<{image:Uint8Array;report:VisualPixelReport}>{
 const original=await normalized(image),source=await sharp(original).raw().toBuffer({resolveWithObject:true});
 for(const box of boxes)if(box.shape!=='rect'||![box.x,box.y,box.width,box.height].every(Number.isFinite)||box.width<=0||box.height<=0||box.x<0||box.y<0||box.x+box.width>source.info.width||box.y+box.height>source.info.height)throw new Error('visual_box_invalid');
 const result=await scrubImageBuffer(original,boxes),out=await sharp(result.image).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
 if(out.info.width!==source.info.width||out.info.height!==source.info.height||out.info.channels!==3||source.info.channels!==3)throw new Error('visual_pixel_dimensions_changed');
 const covered=new Uint8Array(source.info.width*source.info.height);
 for(const box of boxes)for(let y=Math.floor(box.y);y<Math.ceil(box.y+box.height);y++)covered.fill(1,y*source.info.width+Math.floor(box.x),y*source.info.width+Math.ceil(box.x+box.width));
 let maskedPixels=0;for(let pixel=0;pixel<covered.length;pixel++){const at=pixel*3;if(covered[pixel]){maskedPixels++;if(out.data[at]!==0||out.data[at+1]!==0||out.data[at+2]!==0)throw new Error('visual_mask_pixel_verification_failed');}else if(!source.data.subarray(at,at+3).equals(out.data.subarray(at,at+3)))throw new Error('visual_outside_pixel_changed');}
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

const contains=(outer:ImageMaskBox,inner:ImageMaskBox)=>inner.x>=outer.x-2&&inner.y>=outer.y-2&&inner.x+inner.width<=outer.x+outer.width+2&&inner.y+inner.height<=outer.y+outer.height+2;
function rectangle(box:{x0:number;y0:number;x1:number;y1:number},width:number,height:number,margin=2):ImageMaskBox{const x=Math.max(0,Math.floor(box.x0-margin)),y=Math.max(0,Math.floor(box.y0-margin));return{x,y,width:Math.min(width,Math.ceil(box.x1+margin))-x,height:Math.min(height,Math.ceil(box.y1+margin))-y,shape:'rect'};}

async function observe(image:Uint8Array,perception:Perception):Promise<Analysis>{
 const {ocr,face,seal,signature,engine}=perception,result=await ocr.ocrImage(image),detection=await engine.detectText(result.text);
 if(!detection.ner.available)throw new Error('visual_primary_ner_unavailable');
 if(result.lines.some(line=>line.text.trim()&&line.score<.8))throw new Error('visual_ocr_low_confidence_requires_review');
 const observations:Observation[]=[];
 for(const span of detection.spans){if(actionForDetection(engine.mode,span)==='keep')continue;const covered=result.lines.flatMap((line,i)=>span.end>result.lineStarts[i]!&&span.start<result.lineStarts[i]!+line.text.length?ocrSpanBoxes(result,result.lineStarts[i]!,result.lineStarts[i]!+line.text.length):[]);if(!covered.length)throw new Error('visual_ocr_span_geometry_missing');for(const box of covered)observations.push({kind:'ocr',category:span.type,box:rectangle(box,result.width,result.height),surface:result.text.slice(span.start,span.end)});}
 const faces=await face.detect(image);for(const item of faces.faces)observations.push({kind:'face',box:rectangle(item,result.width,result.height)});
 const seals=await seal.detect(image);for(const item of seals.regions)observations.push({kind:'seal',box:rectangle(item.bbox,result.width,result.height)});
 const signatures=await signature.detect(image);for(const item of signatures.signatures)observations.push({kind:'signature',box:rectangle(item,result.width,result.height)});
 const barcodes=await detectBarcodes(image);for(const item of barcodes.symbols)observations.push({kind:'barcode',box:rectangle(item.bbox,result.width,result.height),surface:item.text});
 const boxesByCategory:Record<string,number>={};for(const item of observations)if(item.kind==='ocr')boxesByCategory[item.category!]=(boxesByCategory[item.category!]??0)+1;
 return{ocr:result,observations,modelEvidence:{ocr:{origin:ocr.modelOrigin,lines:result.lines.length,meanScore:result.lines.length?result.lines.reduce((sum,line)=>sum+line.score,0)/result.lines.length:0,minimumLineScoreGate:.8,boxesByCategory},primaryNer:detection.ner,face:{origin:face.modelOrigin,variant:face.modelVariant,count:faces.faces.length},seal:{origin:seal.modelOrigin,count:seals.regions.length},signature:{origin:signature.modelOrigin,count:signatures.signatures.length},barcode:{reader:'zxing-wasm',count:barcodes.symbols.length},recognitionQualityQualified:false}};
}

export class VisualReviewSession {
 readonly format:'image'|'pdf';readonly inputSha256:string;
 #input:Uint8Array;#pages:Page[];#perception:Perception|null=null;#analyses:Analysis[]=[];#phase:'reviewing'|'detecting'|'applying'|'applied'|'closed'='reviewing';#nextId=1;
 private constructor(input:Uint8Array,format:'image'|'pdf',pages:Page[]){this.#input=Uint8Array.from(input);this.inputSha256=hash(input);this.format=format;this.#pages=pages;}
 static async open(input:Uint8Array,format:'image'|'pdf'):Promise<VisualReviewSession>{
  input=Uint8Array.from(input); // immutable input snapshot before the first decode await
  const pages:Page[]=[];const add=async(image:Uint8Array,pdfWidth?:number,pdfHeight?:number)=>{const clean=await normalized(image),meta=await sharp(clean).metadata();pages.push({image:clean,width:meta.width!,height:meta.height!,pdfWidth:pdfWidth??meta.width!,pdfHeight:pdfHeight??meta.height!,revision:0,confirmed:null,previewed:null,originalViewed:false,boxes:[]});};
  if(format==='pdf'){const source=await openPdf(input);try{const geometry=await PDFDocument.load(input,{updateMetadata:false});for(let i=0;i<source.pageCount;i++){const page=geometry.getPage(i),crop=page.getCropBox(),rotation=((page.getRotation().angle%360)+360)%360,unit=geometry.context.lookupMaybe(page.node.get(PDFName.of('UserUnit')),PDFNumber)?.asNumber()??1;if(rotation%90||!Number.isFinite(unit)||unit<=0)throw new Error('visual_pdf_page_geometry_unsupported');const rotated=rotation===90||rotation===270,image=await source.rasterizePage(i,[],{scale:2,jpegQuality:100});await add(image,(rotated?crop.height:crop.width)*unit,(rotated?crop.width:crop.height)*unit);}}finally{await source.destroy();}}
  else{const meta=await sharp(input).metadata();if(meta.format!=='jpeg'&&meta.format!=='png')throw new Error('visual_image_format_unsupported');if((meta.pages??1)!==1)throw new Error('visual_animated_image_unsupported');await add(input);}
  return new VisualReviewSession(input,format,pages);
 }
 snapshot(){return{schemaVersion:'visual-review-state-v1',format:this.format,inputSha256:this.inputSha256,phase:this.#phase,perceptionReady:this.#perception!==null,productionQualification:false,pages:this.#pages.map((page,index)=>({index,width:page.width,height:page.height,pdfWidth:page.pdfWidth,pdfHeight:page.pdfHeight,revision:page.revision,confirmed:page.confirmed===page.revision,previewed:page.previewed===page.revision,boxes:page.boxes.map(box=>({...box}))}))};}
 #page(index:number):Page{if(!Number.isInteger(index)||!this.#pages[index])throw new Error('visual_page_invalid');return this.#pages[index]!;}
 #editable(){if(this.#phase!=='reviewing')throw new Error('visual_session_busy_or_closed');}
 async detect(engine:Engine,options:{modelsDir?:string}={}):Promise<void>{
  this.#editable();if(this.#perception)throw new Error('visual_perception_already_ready');this.#phase='detecting';let ocr:OcrSession|undefined,face:FaceSession|undefined,seal:SealSession|undefined,signature:SignatureSession|undefined;
  try{ocr=await OcrSession.create(options);face=await FaceSession.create(options);seal=await SealSession.create(options);signature=await SignatureSession.create(options);const perception={engine,ocr,face,seal,signature},analyses:Analysis[]=[];for(const page of this.#pages)analyses.push(await observe(page.image,perception));if(this.#phase!=='detecting')throw new Error('visual_session_closed');this.#perception=perception;this.#analyses=analyses;for(let i=0;i<this.#pages.length;i++){const page=this.#pages[i]!;page.boxes=analyses[i]!.observations.map(item=>({...item.box,id:this.#nextId++,kind:item.kind,...(item.category?{category:item.category}:{}),decision:'mask'}));page.revision++;page.confirmed=null;page.previewed=null;}}
  catch(error){const cleanup=await Promise.allSettled([ocr?.dispose(),face?.dispose(),seal?.dispose(),signature?.dispose()]);if(cleanup.some(result=>result.status==='rejected'))throw new Error('visual_perception_initialization_cleanup_failed',{cause:error});throw error;}finally{if(this.#phase==='detecting')this.#phase='reviewing';}
 }
 async original(index:number):Promise<Uint8Array>{const page=this.#page(index);if(this.#phase==='closed')throw new Error('visual_session_closed');page.originalViewed=true;return Uint8Array.from(page.image);}
 async preview(index:number,revision:number){const page=this.#page(index);if(this.#phase==='closed'||revision!==page.revision)throw new Error('visual_preview_stale');const result=await renderVisualPage(page.image,page.boxes.filter(box=>box.decision==='mask'));if(page.revision!==revision||this.snapshot().phase==='closed')throw new Error('visual_preview_stale');page.previewed=revision;return result;}
 decision(body:{op:string;page:number;revision:number;id?:number;box?:ImageMaskBox}):void{
  this.#editable();const page=this.#page(body.page);if(body.revision!==page.revision)throw new Error('visual_revision_stale');
  if(body.op==='confirm'){if(!page.originalViewed||page.previewed!==page.revision)throw new Error('visual_actual_preview_required');page.confirmed=page.revision;return;}
  if(body.op==='add'){const box=body.box;if(!box||box.shape!=='rect'||![box.x,box.y,box.width,box.height].every(Number.isFinite)||box.x<0||box.y<0||box.width<=0||box.height<=0||box.x+box.width>page.width||box.y+box.height>page.height)throw new Error('visual_box_invalid');page.boxes.push({x:box.x,y:box.y,width:box.width,height:box.height,shape:'rect',id:this.#nextId++,kind:'manual',decision:'mask'});}
  else if(body.op==='remove'||body.op==='restore'){const box=page.boxes.find(box=>box.id===body.id);if(!box)throw new Error('visual_box_missing');box.decision=body.op==='remove'?'keep':'mask';}
  else throw new Error('visual_operation_invalid');page.revision++;page.confirmed=null;page.previewed=null;
 }
 async renderApproved(){
  this.#editable();if(!this.#perception)throw new Error('visual_perception_models_required');if(this.#pages.some(page=>page.confirmed!==page.revision))throw new Error('visual_all_pages_must_be_confirmed');this.#phase='applying';
  try{const rendered:Awaited<ReturnType<typeof renderVisualPage>>[]=[],reports:Record<string,unknown>[]=[];
   const check=(i:number,analysis:Analysis)=>{const kept=this.#pages[i]!.boxes.filter(box=>box.decision==='keep');let residuals=0;
    for(const item of analysis.observations)if(!kept.some(box=>box.kind===item.kind&&contains(box,item.box)&&this.#analyses[i]!.observations.some(before=>before.kind===item.kind&&contains(box,before.box)&&before.surface===item.surface)))residuals++;
    if(residuals)throw new Error('visual_perception_residual_requires_review');
    // Only reuse the existing utility result. Pixel/OCR text are not a text
    // re-render receipt, so its other gates must not be represented as passing.
    const utility=verifyDelivery({inputText:this.#analyses[i]!.ocr.text,outputText:analysis.ocr.text,spans:[],ledger:new CodeLedger()});
    if(utility.gates.utility!=='pass')throw new Error('visual_ocr_legal_facts_changed');
    return{modelEvidence:analysis.modelEvidence,residuals,utility:{status:utility.gates.utility,moneyInvariantFailures:utility.residuals.moneyInvariantFailures,legalDateInvariantFailures:utility.residuals.legalDateInvariantFailures},explicitlyKept:kept.length};
   };
   for(let i=0;i<this.#pages.length;i++){const page=this.#pages[i]!,result=await renderVisualPage(page.image,page.boxes.filter(box=>box.decision==='mask')),checked=check(i,await observe(result.image,this.#perception));rendered.push(result);reports.push({page:i,pixels:result.report,initial:this.#analyses[i]!.modelEvidence,rescan:checked,productionQualification:false});}
   if(this.#phase!=='applying')throw new Error('visual_session_closed');const output=this.format==='pdf'?await rebuildVisualPdf(rendered.map((result,i)=>({...this.#pages[i]!,image:result.image}))):rendered[0]!.image;
   if(this.format==='pdf'){const final=await openPdf(output);try{for(let i=0;i<this.#pages.length;i++)reports[i]!.finalBinaryPageRescan=check(i,await observe(await final.rasterizePage(i,[],{scale:2,jpegQuality:100}),this.#perception));}finally{await final.destroy();}}
   if(this.#phase!=='applying')throw new Error('visual_session_closed');const plan={schemaVersion:'visual-review-plan-v1',inputSha256:this.inputSha256,outputSha256:hash(output),format:this.format,pages:this.#pages.map((page,i)=>({page:i,sourcePageSha256:hash(page.image),outputPageSha256:hash(rendered[i]!.image),width:page.width,height:page.height,pdfWidth:page.pdfWidth,pdfHeight:page.pdfHeight,revision:page.revision,confirmedRevision:page.confirmed,boxes:page.boxes})),verification:{status:'pass',reports,productionQualification:false,unproven:['recognition quality is not established by successful loading or rescan','independent semantic quality qualification is not established by this visual report','source PDF rasterization uses JPEG quality 100 at scale 2 before normalized PNG review']}};
   return{input:Uint8Array.from(this.#input),output,plan};
  }catch(error){if(this.#phase==='applying')this.#phase='reviewing';throw error;}
 }
 markApplied(){if(this.#phase!=='applying')throw new Error('visual_session_closed');this.#phase='applied';}
 publicationFailed(){if(this.#phase==='applying')this.#phase='reviewing';}
 cancel(){this.#phase='closed';}
 async dispose(){this.cancel();const perception=this.#perception;this.#perception=null;if(perception){const results=await Promise.allSettled([perception.ocr.dispose(),perception.face.dispose(),perception.seal.dispose(),perception.signature.dispose()]);if(results.some(result=>result.status==='rejected'))throw new Error('visual_perception_dispose_failed');}}
}

export const prepareVisualReview=(input:Uint8Array,options:{format:'image'|'pdf'})=>VisualReviewSession.open(input,options.format);
export async function startVisualReviewServer(options:{session:VisualReviewSession;vaultRoot:string;matterId:string;outPath:string;port?:number}){
 if(extname(options.outPath).toLowerCase()!==(options.session.format==='pdf'?'.pdf':'.png'))throw new Error('visual_output_extension_required');
 const lock=acquireMatterLock(options.vaultRoot,options.matterId),token=randomBytes(32).toString('hex'),base=`/${token}`,session=options.session;
 let origin='',cancelled=false;const pending=new Set<Promise<void>>();let finish!:()=>void,fail!:(error:unknown)=>void;const closed=new Promise<void>((resolve,reject)=>{finish=resolve;fail=reject;});
 const json=(res:ServerResponse,status:number,value:unknown)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
 async function handle(req:IncomingMessage,res:ServerResponse){
  if(req.headers.host!==origin.slice(7)||req.headers.origin!==undefined&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site'){json(res,403,{error:'visual_origin_rejected'});return;}
  const url=new URL(req.url??'/',origin);if(!url.pathname.startsWith(base+'/')){json(res,404,{error:'visual_not_found'});return;}
  const path=url.pathname.slice(base.length);
  if(req.method==='GET'&&path==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",'referrer-policy':'no-referrer'});res.end(VISUAL_PANEL_HTML);return;}
  if(req.method==='GET'&&path==='/api/state'){json(res,200,session.snapshot());return;}
  if(req.method==='GET'&&path==='/api/page'){const index=Number(url.searchParams.get('page')),image=url.searchParams.get('view')==='original'?await session.original(index):(await session.preview(index,Number(url.searchParams.get('revision')))).image;res.writeHead(200,{'content-type':'image/png','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(image);return;}
  if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-lca-review']!=='1'){json(res,403,{error:'visual_write_origin_guard'});return;}
  if(path==='/api/shutdown'){if(session.snapshot().phase!=='applied')throw new Error('visual_save_before_close_required');json(res,200,{closed:true,saved:true});close();return;}
  if(path==='/api/cancel'){if(!['reviewing','detecting'].includes(session.snapshot().phase))throw new Error('visual_session_busy_or_closed');session.cancel();json(res,200,{cancelled:true});close();return;}
  if(path==='/api/apply'){try{const result=await session.renderApproved();if(cancelled)throw new Error('visual_session_closed');saveReviewApproval(options.vaultRoot,result.input,result.output,result.plan,options.matterId);verifyReviewApproval(options.vaultRoot,result.input,result.output,result.plan,options.matterId);if(cancelled)throw new Error('visual_session_closed');publishNewFileSync(options.outPath,result.output);session.markApplied();json(res,200,{schemaVersion:'visual-review-apply-v1',outputSha256:hash(result.output),pages:result.plan.pages.length,productionQualification:false,verification:result.plan.verification});}catch(error){session.publicationFailed();throw error;}return;}
  if(path==='/api/decision'){let size=0,body='';for await(const chunk of req){size+=chunk.length;if(size>16384)throw new Error('visual_request_too_large');body+=chunk.toString('utf8');}let value;try{value=JSON.parse(body);}catch{throw new Error('visual_json_invalid');}session.decision(value);json(res,200,session.snapshot());return;}
  json(res,404,{error:'visual_not_found'});
 }
 const server=createServer((req,res)=>{const work=handle(req,res).catch(error=>{const message=error instanceof Error&&/^visual_[a-z0-9_]+$/.test(error.message)?error.message:'visual_request_failed';json(res,409,{error:message});}).finally(()=>pending.delete(work));pending.add(work);});
 function close(){if(cancelled)return;cancelled=true;session.cancel();server.close();server.closeAllConnections();}
 server.once('close',()=>{void(async()=>{try{try{await Promise.allSettled([...pending]);await session.dispose();}finally{releaseMatterLock(lock);}finish();}catch(error){fail(error);}})();});
 try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',()=>resolve());});}catch(error){try{await session.dispose();}finally{releaseMatterLock(lock);}throw error;}
 const address=server.address();if(!address||typeof address==='string')throw new Error('visual_listen_failed');origin=`http://127.0.0.1:${address.port}`;
 return{url:`${origin}${base}/`,port:address.port,close,closed};
}
