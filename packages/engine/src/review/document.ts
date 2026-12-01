import JSZip from 'jszip';
import type { Engine, RenderPlan } from '../engine.ts';
import { CodeLedger } from '../ledger/ledger.ts';
import { decodeXmlAttribute, normalizeXmlNames, scrubDocxBuffer } from '../writeback/docx.ts';
import { scrubDoc97Buffer } from '../writeback/word97.ts';
import { scrubXlsxBuffer } from '../writeback/spreadsheet.ts';
import { prepareXlsReview } from './xls.ts';

async function hasImageParts(zip:JSZip):Promise<boolean> {
 const files=Object.keys(zip.files).filter(name=>!zip.files[name]!.dir);
 for(const name of files.filter(name=>name.endsWith('.rels')||name==='[Content_Types].xml')) {
  const types=name==='[Content_Types].xml';
  const raw=normalizeXmlNames(await zip.file(name)!.async('string'),`http://schemas.openxmlformats.org/package/2006/${types?'content-types':'relationships'}`,'',types?'Types':'Relationships');
  for(const match of raw.matchAll(/<(Relationship|Default|Override)\b([^>]*)>/g)) {
   const attrs=Object.fromEntries([...match[2]!.matchAll(/\b([\w]+)="([^"]*)"/g)].map(attr=>[attr[1],decodeXmlAttribute(attr[2]!) ]));
   if(!types&&/\/image$/.test(attrs.Type??'')) return true;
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

/** Collect the same parser inputs that the native writer consumes. No output is
 * published here; apply replays the reviewed ranges through the native writer. */
export async function prepareDocumentReview(input: Uint8Array, engine: Engine, ledger: CodeLedger, format:'docx'|'doc'|'xlsx'|'xls'='docx') {
 if(format==='xls') return prepareXlsReview(input,engine,ledger);
 if(format==='docx') {
  const zip=await JSZip.loadAsync(input);
  if(await hasImageParts(zip)||Object.keys(zip.files).some(name=>/^word\/(?:embeddings|activeX)\//.test(name)||/vbaProject\.bin$/i.test(name))) throw new Error('docx_payload_visual_review_required');
 }
 if(format==='xlsx') {
  const zip=await JSZip.loadAsync(input);
  // These parts need their own visual/active-content review rather than a
  // cell-only panel. Do not silently preserve them behind a text signature.
  if(await hasImageParts(zip)||Object.keys(zip.files).some(name=>!name.endsWith('/')&&(/^xl\/(?:embeddings|activeX|externalLinks|charts|pivotCache|pivotTables|drawings)\//.test(name)&&!name.endsWith('.vml')&&!name.includes('/_rels/')||/^customXml\//.test(name)))||zip.file('xl/vbaProject.bin')) throw new Error('xlsx_payload_visual_review_required');
  const workbook=await zip.file('xl/workbook.xml')?.async('string');
  if(workbook && /<(?:\w+:)?definedName\b(?![^>]*\bname=["']_xlnm\.)/.test(workbook)) throw new Error('xlsx_defined_names_review_required');
 }
 const fragments:{text:string;start:number;end:number}[]=[];
 let text='';
 const options={removeComments:true,removeWatermark:true,tableHeaderRows:[]};
 const write=async(source:Parameters<typeof scrubDocxBuffer>[1])=>{
  if(format==='xlsx') {
   const result=await scrubXlsxBuffer(input,source,{ledger,storeRules:false,spreadsheetHeaderSearchRows:[],occurrenceReview:true});
   return {bytes:result.xlsx,writeback:result.writeback,valid:result.writeback.strategy==='excel_model'&&result.writeback.structurePreserved&&result.writeback.residualHits===0};
  }
  if(format==='doc') {
   const result=await scrubDoc97Buffer(input,source,{ledger});
   return {bytes:result.doc,writeback:result.writeback,valid:result.writeback.structurePreserved&&result.writeback.unprocessedStoryChars===0&&result.writeback.residualHits===0};
  }
  const result=await scrubDocxBuffer(input,source,options),receipt=result.writeback;
  return {bytes:result.docx,writeback:receipt,valid:receipt.strategy==='in_place'&&receipt.textRoundTrip&&receipt.residualHits===0&&(receipt.additionalStories?.residualHits??0)===0&&(receipt.headerFooter?.keptResidualHits??0)===0};
 };
 await write({scrubText:async(value,context?:{ledger?:CodeLedger;locator?:string})=>{
  text+=`\n\n【${context?.locator??`文档部分 ${fragments.length+1}`}】\n`;
  const start=text.length;text+=value;fragments.push({text:value,start,end:text.length});
  return {text:value,ledger,receipt:{spans:[],mode:engine.mode}};
 }});
 if(!fragments.some(fragment=>fragment.text.trim())) throw new Error('document_text_layer_empty_review_required');
 return {text,async render(plan:RenderPlan){
  for(const span of plan.spans) if(!fragments.some(fragment=>span.start>=fragment.start&&span.end<=fragment.end)) throw new Error('review_cross_part_span');
  let index=0;
  const result=await write({scrubText:async(value)=>{
   const fragment=fragments[index++];
   if(!fragment||fragment.text!==value) throw new Error('review_document_parser_drift');
   const local:RenderPlan={...plan,spans:plan.spans.filter(span=>span.start>=fragment.start&&span.end<=fragment.end).map(span=>({...span,start:span.start-fragment.start,end:span.end-fragment.start})),exemptions:(plan.exemptions??[]).filter(span=>span.start>=fragment.start&&span.end<=fragment.end).map(span=>({start:span.start-fragment.start,end:span.end-fragment.start}))};
   const rendered=await engine.scrubText(value,{plan:local,ledger});
   if(rendered.receipt.verify.status!=='pass') throw new Error('review_document_part_verification_failed');
   return rendered;
  }});
  if(index!==fragments.length||!result.valid) throw new Error('review_document_writeback_failed');
  return {bytes:result.bytes,writeback:result.writeback};
 }};
}
export { prepareDocumentReview as prepareDocxReview };
