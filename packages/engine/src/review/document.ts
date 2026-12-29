import { includeSplitOrganizations, splitOrganizationFields } from '../writeback/xlsx-split.ts';
import { crossCellTerms, includeCellTerms, unprotectedCellTerms } from '../rules/cells.ts';
import { regionIndexAt } from '../ner/segment.ts';
import JSZip from 'jszip';
import { verifyPackageTerms, sheetImageLayout } from './recipient.ts';
import type { DetectResult, DetectTextOptions, Engine, RenderPlan } from '../engine.ts';
import { CodeLedger } from '../ledger/ledger.ts';
import { decodeXmlAttribute, normalizeXmlNames, scrubDocxBuffer } from '../writeback/docx.ts';
import type { DocxImageReview, DocxImagePlan, DocxMediaImage } from './docx-images.ts';

const relResolve=(base:string,spec:string):string=>{const out=base?base.split('/'):[];for(const step of spec.split('/')){if(step===''||step==='.')continue;if(step==='..')out.pop();else out.push(step);}return out.join('/');};

// 票38: the native writeback self-check may refuse the package (residuals,
// fallback, drift). The bare code left the reviewer without any actionable
// detail; this carries the 票30 detail contract — stable reason enums, plain
// counts and ordinals ONLY. Never a raw parser/fallback message, a part
// name, or any original surface; unknown causes still fail closed.
interface WritebackFailDetail {
 reasons:string[];
 gates:Record<string,string>;
 residuals:Record<string,number|boolean>;
 candidates:readonly {start:number;end:number;index?:number}[];
}
function writebackFailure(reasons:string[],residuals:Record<string,number|boolean>,candidates:readonly {start:number;end:number;index?:number}[]=[]):Error{
 const error=new Error('review_document_writeback_failed') as Error & {detail?:WritebackFailDetail};
 error.detail={reasons,gates:{},residuals,candidates};
 return error;
}

/** `excluded` lists the word/media parts that already entered the embedded-
 * image review (票32); when empty the scan is byte-for-byte the old one. */
async function hasImageParts(zip:JSZip,excluded:ReadonlySet<string>=new Set()):Promise<boolean> {
 const files=Object.keys(zip.files).filter(name=>!zip.files[name]!.dir&&!excluded.has(name));
 for(const name of files.filter(name=>name.endsWith('.rels')||name==='[Content_Types].xml')) {
  const types=name==='[Content_Types].xml';
  const raw=normalizeXmlNames(await zip.file(name)!.async('string'),`http://schemas.openxmlformats.org/package/2006/${types?'content-types':'relationships'}`,'',types?'Types':'Relationships');
  for(const match of raw.matchAll(/<(Relationship|Default|Override)\b([^>]*)>/g)) {
   const attrs=Object.fromEntries([...match[2]!.matchAll(/\b([\w]+)="([^"]*)"/g)].map(attr=>[attr[1],decodeXmlAttribute(attr[2]!) ]));
   if(!types&&/\/image$/.test(attrs.Type??'')) {
    if((attrs.TargetMode??'')==='External') return true;
    const spec=attrs.Target??'',base=name.slice(0,Math.max(0,name.lastIndexOf('/_rels/')));
    const target=spec.startsWith('/')?spec.slice(1):relResolve(base,spec);
    if(!excluded.has(target)) return true;
   }
   if(types&&/^image\//i.test(attrs.ContentType??'')) {
    if(match[1]==='Override'&&files.includes((attrs.PartName??'').replace(/^\//,''))) return true;
    if(match[1]==='Default'&&files.some(file=>file.split('/').at(-1)!.split('.').at(-1)!.toLowerCase()===attrs.Extension?.toLowerCase())) return true;
   }
  }
 }
 // Package declarations can be wrong; do not preserve recognizable image bytes
 // behind a text-only signature. Only signatures are inspected; content is never rendered.
 for(const name of files) {
  const bytes=await zip.file(name)!.async('nodebuffer');
  const header=bytes.subarray(0,12).toString('hex');
  if(/^(89504e470d0a1a0a|ffd8ff|474946383[79]61|424d|49492a00|4d4d002a|00000100)/.test(header)||/^52494646[0-9a-f]{8}57454250/.test(header)) return true;
 }
 return false;
}

const DOCX_MEDIA_PART=/^word\/media\//;
const IMAGE_MAGIC=/^(89504e470d0a1a0a|ffd8ff|474946383[79]61|424d|49492a00|4d4d002a|00000100)/;
const IMAGE_MEDIA_EXTENSIONS=new Set(['png','jpg','jpeg','jpe','jfif','bmp','dib','gif','tif','tiff','wmf','emf','emz','wmz','svg','webp','avif','heic','heif','ico','pict']);
// 票32 known boundary (不扩): only formats decodable for perception AND
// re-encodable for delivery enter the embedded-image review. WMF/EMF and the
// rest of the media zoo stay on the named-rejection path.
const DOCX_REVIEWABLE_MEDIA_FORMATS=new Set(['jpeg','png','webp','tiff']);
// repackDocx strips every docProps/* part unconditionally in both strategies,
// so their bytes can never ride out behind any signature — the writer-removed
// document-properties thumbnails (the real-race rejection driver) stay exempt
// from the image bar in both paths.
const DOCX_WRITER_REMOVED_PARTS=/^docProps\//;

/** Collect the word/media parts that enter the embedded-image review; throws
 * the same named rejection as before for anything image-like that cannot be
 * reviewed and re-delivered (outside word/media, undecodable, multi-page). */
export async function collectDocxMediaImages(zip:JSZip):Promise<DocxMediaImage[]>{
 return collectOfficeImages(zip,'docx');
}

async function collectOfficeImages(zip:JSZip,format:'docx'|'xlsx'):Promise<DocxMediaImage[]>{
 const word=format==='docx', reason=format+'_payload_visual_review_required';
 const files=Object.keys(zip.files).filter(name=>!zip.files[name]!.dir);
 const excluded=new Set<string>();const images:DocxMediaImage[]=[];
 for(const part of files.filter(name=>word?DOCX_MEDIA_PART.test(name):name.startsWith('xl/media/'))){
  if(!word&&!/^xl\/media\/image\d+\.(png|jpe?g)$/i.test(part))throw Error(reason);
  const bytes=await zip.file(part)!.async('nodebuffer');
  const looksImage=IMAGE_MAGIC.test(bytes.subarray(0,12).toString('hex'))||IMAGE_MEDIA_EXTENSIONS.has(part.split('.').at(-1)!.toLowerCase());
  if(!looksImage) throw Error(reason);
  let format:string|undefined;
  // A full decode is the entry proof: metadata alone parses corrupt payloads
  // (valid header, broken IDAT) that must fail closed, not enter review.
  try{
   // A single-page decode alone can report one page for animated media.
   const {default:sharp}=await import('sharp');
   const source=sharp(bytes),meta=await source.metadata();
   if((meta.pages??1)>1)throw Error(reason);
   const proof=await source.toBuffer({resolveWithObject:true});
   format=proof.info.format;
  }catch{format=undefined;}
  if(format===undefined||!DOCX_REVIEWABLE_MEDIA_FORMATS.has(format)) throw Error(reason);
  if(!word&&format!==(part.toLowerCase().endsWith('.png')?'png':'jpeg')) throw Error(reason);
  excluded.add(part);images.push({part,format,bytes});
 }
 if(word)for(const file of files)if(DOCX_WRITER_REMOVED_PARTS.test(file))excluded.add(file);
 if(await hasImageParts(zip,excluded)||files.some(name=>/^word\/(?:embeddings|activeX)\//.test(name)||/vbaProject\.bin$/i.test(name))) throw Error(reason);
 return images;
}

/** 票32 堵漏: the non-review scrub path now meets the same payload bar the
 * review path always had — any image, embedding or macro is rejected by name
 * instead of riding out behind a text-only signature. Writer-removed docProps
 * thumbnails are exempt (their parts never reach any output). */
export async function assertDocxScrubPayloadBlocked(input:Uint8Array):Promise<void>{
 const zip=await JSZip.loadAsync(input);
 const files=Object.keys(zip.files).filter(name=>!zip.files[name]!.dir);
 if(await hasImageParts(zip,new Set(files.filter(name=>DOCX_WRITER_REMOVED_PARTS.test(name))))||files.some(name=>/^word\/(?:embeddings|activeX)\//.test(name)||/vbaProject\.bin$/i.test(name))) throw new Error('docx_payload_visual_review_required');
}

/** Masked-image parts must REPLACE existing output parts, never re-add a part
 * the writer dropped — a missing target fails the writeback closed. */
async function replaceOfficeImages(bytes:Uint8Array,parts:readonly {part:string;bytes:Uint8Array}[],sheet?:{layout:string;media:DocxMediaImage[]}):Promise<Uint8Array>{
 if(!parts.length) return bytes;
 const zip=await JSZip.loadAsync(bytes);
 if(sheet){
  if(await sheetImageLayout(zip)!==sheet.layout)throw Error('xlsx_payload_visual_review_required');
  for(const image of sheet.media){
   if(!(await zip.file(image.part)?.async('nodebuffer'))?.equals(image.bytes))throw Error('xlsx_payload_visual_review_required');
  }
 }
 for(const [ordinal,item] of parts.entries()){
  if(zip.file(item.part)===null) throw writebackFailure(['writeback_image_part_missing'],{imagePartsExpected:parts.length,imagePartOrdinal:ordinal+1});
  zip.file(item.part,item.bytes,{compression:"STORE"});
 }
 // The writer has already packed the document. Preserve compressed XML
 // when inserting reviewed images instead of inflating every package part.
 return await zip.generateAsync({type:'uint8array',compression:'DEFLATE',compressionOptions:{level:1}});
}

/** Collect the same parser inputs that the native writer consumes. No output is
 * published here; apply replays the reviewed ranges through the native writer.
 * 票32: docx media images ride along as an embedded-image review (images). */
export async function prepareDocumentReview(input: Uint8Array, engine: Engine, ledger: CodeLedger, format:'docx'|'doc'|'xlsx'|'xls'='docx'): Promise<{text:string;images?:DocxImageReview;detect?:(runDetect:(text:string,options?:DetectTextOptions)=>Promise<DetectResult>)=>Promise<DetectResult>;/** 票46: locator-heading ranges of the panel text — program text, never document content. */headings?:{start:number;end:number}[];render(plan:RenderPlan):Promise<{bytes:Uint8Array;writeback:unknown;imagePlan?:DocxImagePlan}>}> {
 // A text-only DOCX needs neither ExcelJS nor the native PDF/image stack.
 // Keep the image signature and package checks unconditional above.
 if(format==='xls') return (await import('./xls.ts')).prepareXlsReview(input,engine,ledger);
 let images:DocxImageReview|undefined;
 let sheetImages:{layout:string;media:DocxMediaImage[]}|undefined;
 if(format==='docx') {
  const zip=await JSZip.loadAsync(input);
  const media=await collectDocxMediaImages(zip);
  images=media.length>0?await (await import('./docx-images.ts')).DocxImageReview.open(media):undefined;
 }
 if(format==='xlsx') {
  const zip=await JSZip.loadAsync(input);
  const media=await collectOfficeImages(zip,format);
  const charts=!media.length&&Object.keys(zip.files).some(name=>/^xl\/charts\/chart\d+\.xml$/.test(name));
  for(const name of Object.keys(zip.files)){
   if(name.endsWith('/'))continue;
   if(/^xl\/(?:embeddings|activeX|externalLinks|pivotCache|pivotTables)\//.test(name)||/^customXml\//.test(name)||
      /^xl\/charts\//.test(name)&&!charts||
      /^xl\/drawings\//.test(name)&&!name.endsWith('.vml')&&!name.includes('/_rels/')&&!((media.length||charts)&&/^xl\/drawings\/drawing\d+\.xml$/.test(name)))throw Error('xlsx_payload_visual_review_required');
  }
  if(media.length){
   sheetImages={layout:await sheetImageLayout(zip),media};
   images=await (await import('./docx-images.ts')).DocxImageReview.open(media);
  }
  const workbook=await zip.file('xl/workbook.xml')?.async('string');
  if(workbook && /<(?:\w+:)?definedName\b(?![^>]*\bname=["']_xlnm\.)/.test(workbook)) throw new Error('xlsx_defined_names_review_required');
 }
 const fragments:{text:string;heading:string;start:number;end:number}[]=[];
 let text='';
 const options={removeComments:true,removeWatermark:true,tableHeaderRows:[]};
 const write=async(source:Parameters<typeof scrubDocxBuffer>[1], delivering=false)=>{
  if(format==='xlsx') {
   const {scrubXlsxBuffer}=await import('../writeback/spreadsheet.ts');
   const result=await scrubXlsxBuffer(input,source,{ledger,storeRules:false,spreadsheetHeaderSearchRows:[],occurrenceReview:true,mandatoryTerms:delivering?engine.mandatoryTerms:undefined});
   return {bytes:result.xlsx,writeback:result.writeback,valid:result.writeback.strategy==='excel_model'&&result.writeback.structurePreserved&&result.writeback.residualHits===0};
  }
  if(format==='doc') {
   const {scrubDoc97Buffer}=await import('../writeback/word97.ts');
   const result=await scrubDoc97Buffer(input,source,{ledger});
   return {bytes:result.doc,writeback:result.writeback,valid:result.writeback.structurePreserved&&result.writeback.unprocessedStoryChars===0&&result.writeback.residualHits===0};
  }
  const result=await scrubDocxBuffer(input,source,options),receipt=result.writeback;
  return {bytes:result.docx,writeback:receipt,valid:receipt.strategy==='in_place'&&receipt.textRoundTrip&&receipt.residualHits===0&&(receipt.additionalStories?.residualHits??0)===0&&(receipt.headerFooter?.keptResidualHits??0)===0};
 };
 await write({scrubText:async(value,context?:{ledger?:CodeLedger;locator?:string})=>{
  const heading=`\n\n【${context?.locator??`文档部分 ${fragments.length+1}`}】\n`;
  text+=heading;
  const start=text.length;text+=value;fragments.push({text:value,heading,start,end:text.length});
  return {text:value,ledger,receipt:{spans:[],mode:engine.mode}};
 }});
 if(!fragments.some(fragment=>fragment.text.trim())) throw new Error('document_text_layer_empty_review_required');
 // 票33 复核去重缓存: same-text fragments share one detection run. The panel
 // text keeps EVERY occurrence fragment — each cell's boxes map back to its
 // own locator, and identical values in different cells stay individually
 // dispositionable (occurrenceReview semantics; the per-occurrence seam in
 // writeback/spreadsheet.ts is untouched). Detection itself runs on a
 // representative text holding each distinct fragment once: NER segments are
 // \n-bounded and never cross a fragment, and the sentence-bounded rule
 // windows (lawyer keep, role tags) never see past the fragment's own
 // newlines, so a duplicate's spans equal the first occurrence's spans
 // shifted into its own offsets. This is where the panel-entry cost was:
 // the combined text re-ran the model over every duplicate cell (ticket 33
 // fixture: 5000 duplicate cells measured 20.1 min in detection alone). A
 // span that does not fall wholly inside one distinct fragment has no stable
 // geometry in the representative — fall back to detecting the full panel
 // text (the previous behavior) instead of dropping a candidate (fail
 // closed, never "nothing found").
 let detect:((runDetect:(text:string,options?:DetectTextOptions)=>Promise<DetectResult>)=>Promise<DetectResult>)|undefined;
 const crossTerms=format==='xlsx'?crossCellTerms(fragments,engine.mandatoryTerms??[]):[];
 if(format==='xlsx') {
  const splitFields=splitOrganizationFields(fragments);
  const includeFields=(spans:DetectResult['spans'])=>includeSplitOrganizations(includeCellTerms(spans,crossTerms),splitFields);
  const repByText=new Map<string,{repStart:number;repEnd:number;occurrences:{start:number;end:number}[]}>();
  let rep='';
  for(const fragment of fragments){
   let entry=repByText.get(fragment.text);
   if(entry===undefined){
    rep+=fragment.heading;
    const repStart=rep.length;rep+=fragment.text;
    entry={repStart,repEnd:rep.length,occurrences:[]};
    repByText.set(fragment.text,entry);
   }
   entry.occurrences.push({start:fragment.start,end:fragment.end});
  }
  // 票40: the model sees the physical cell ranges only — the locator
  // headings between them are not inferred and no span crosses a cell edge.
  const representatives=[...repByText.values()];
  const regions=representatives.map(entry=>({start:entry.repStart,end:entry.repEnd}));
  detect=async(runDetect)=>{
   const result=await runDetect(rep,{regions});
   const spans:DetectResult['spans']=[];
   for(const span of result.spans){
    const target=representatives[regionIndexAt(regions,span.start)];
    if(!target || span.end>target.repEnd) {
     const full=await runDetect(text);
     return {...full,spans:includeFields(full.spans.sort((a,b)=>a.start-b.start))};
    }
    for(const occurrence of target.occurrences){
     const delta=occurrence.start-target.repStart;
     const sourceSpans=span.sourceSpans?.map(source=>({...source,start:source.start+delta,end:source.end+delta}));
     spans.push({...span,start:span.start+delta,end:span.end+delta,...(sourceSpans?{sourceSpans}:{})});
    }
   }
   spans.sort((a,b)=>a.start-b.start);
   return {...result,spans:includeFields(spans)};
  };
 }
 return {text,...(images!==undefined?{images}:{}),...(detect!==undefined?{detect}:{}),...{headings:fragments.map(fragment=>({start:fragment.start-fragment.heading.length,end:fragment.start}))},async render(plan:RenderPlan){
  // Index approved edits once; each native cell/part still renders and
  // verifies independently. A heading can be exempted, never written.
  const partition=<T extends {start:number;end:number}>(items:readonly T[],strict:boolean)=>{
   const buckets=new Map<number,T[]>();
   for(const item of items){
    const i=regionIndexAt(fragments,item.start), fragment=fragments[i];
    if(!fragment||item.end>fragment.end){
     if(strict) throw new Error('review_cross_part_span');
     continue;
    }
    const bucket=buckets.get(i)??[];
    bucket.push({...item,start:item.start-fragment.start,end:item.end-fragment.start});
    buckets.set(i,bucket);
   }
   return buckets;
  };
  const missing=unprotectedCellTerms(crossTerms,plan.spans);
  if(missing.length) throw writebackFailure(['writeback_residual_hits'],{residualHits:missing.length},missing);
  const edits=partition(plan.spans,true),exemptions=partition(plan.exemptions??[],false);
  let index=0;
  const result=await write({scrubText:async(value)=>{
   const fragment=fragments[index++];
   if(!fragment||fragment.text!==value) throw new Error('review_document_parser_drift');
   const local:RenderPlan={...plan,spans:edits.get(index-1)??[],exemptions:exemptions.get(index-1)??[]};
   const rendered=await engine.scrubText(value,{plan:local,ledger,cellSource:text});
   if(rendered.receipt.verify.status!=='pass') throw new Error('review_document_part_verification_failed');
   return rendered;
  }},true);
  if(index!==fragments.length||!result.valid){
   // 票38: named, countable refusal — which validity channel failed and how
   // many, plus the frame bookkeeping. The error code, every validity
   // conjunct and every gate verdict stay exactly as before; the enum string
   // never reflects a raw parser or fallback message.
   const reasons:string[]=[];
   const residuals:Record<string,number|boolean>={fragmentsWritten:index,fragmentsExpected:fragments.length};
   if(index!==fragments.length) reasons.push('writeback_fragment_count_mismatch');
   const receipt=(result.writeback??{}) as {residualHits?:unknown;strategy?:unknown;structurePreserved?:unknown;unprocessedStoryChars?:unknown;additionalStories?:{residualHits?:number};headerFooter?:{keptResidualHits?:number};comments?:{keptResidualHits?:number};residualRanges?:readonly {fragment:number;start:number;end:number}[]};
   const residualHits=typeof receipt.residualHits==='number'?receipt.residualHits:0;
   if(residualHits>0){reasons.push('writeback_residual_hits');residuals.residualHits=residualHits;}
   const sidecarResiduals=(receipt.additionalStories?.residualHits??0)+(receipt.headerFooter?.keptResidualHits??0)+(receipt.comments?.keptResidualHits??0);
   if(sidecarResiduals>0){reasons.push('writeback_sidecar_residual_hits');residuals.sidecarResidualHits=sidecarResiduals;}
   if(receipt.structurePreserved===false){reasons.push('writeback_structure_flag');residuals.structurePreserved=false;}
   const unprocessedStoryChars=typeof receipt.unprocessedStoryChars==='number'?receipt.unprocessedStoryChars:0;
   if(unprocessedStoryChars>0){reasons.push('writeback_unprocessed_story_chars');residuals.unprocessedStoryChars=unprocessedStoryChars;}
   const expectedStrategy=format==='xlsx'?'excel_model':format==='docx'?'in_place':undefined;
   if(expectedStrategy!==undefined&&receipt.strategy!==undefined&&receipt.strategy!==expectedStrategy){reasons.push('writeback_strategy_fallback');residuals.strategyFallback=true;}
   if(reasons.length===0) reasons.push('writeback_unspecified');
   // 票38: the writer's mapped residual offsets land in the reviewed panel
   // text (writer-walk channel 0 is the body fragment; the walk order is
   // parser-drift-guarded). Unknown channels contribute no candidate — the
   // refusal stays honest rather than inventing a position.
   const candidates=(receipt.residualRanges??[]).flatMap((range)=>{
    const fragment=fragments[range.fragment];
    if(fragment===undefined) return [];
    return [{start:fragment.start+range.start,end:fragment.start+range.end}];
   });
   throw writebackFailure(reasons,residuals,candidates);
  }
  let bytes=result.bytes,imagePlan:DocxImagePlan|undefined;
  if(images!==undefined){
   const applied=await images.renderApproved();
   bytes=await replaceOfficeImages(result.bytes,applied.parts,sheetImages);
   imagePlan=applied.plan;
   const delivered=await JSZip.loadAsync(bytes,{checkCRC32:true});
   for(const item of applied.parts){
    if(!(await delivered.file(item.part)?.async('nodebuffer'))?.equals(item.bytes))throw Error('review_package_image_mismatch');
   }
   await verifyPackageTerms(delivered,engine.mandatoryTerms??[]);
  }else if(format!=='doc'&&engine.mandatoryTerms?.length){
   await verifyPackageTerms(await JSZip.loadAsync(bytes),engine.mandatoryTerms);
  }
  return {bytes,writeback:result.writeback,...(imagePlan!==undefined?{imagePlan}:{})};
 }};
}
export { prepareDocumentReview as prepareDocxReview };
