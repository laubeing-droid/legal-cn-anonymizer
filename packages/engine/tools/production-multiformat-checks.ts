import assert from 'node:assert/strict';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import {SaxesParser} from 'saxes';
import {parseCfb,rootStream} from '../src/writeback/cfb.ts';
import {parseFib,parseClx,extractDocText} from '../src/writeback/word97.ts';
import {parseBiffGlobals} from '../src/writeback/xls97.ts';

type Node={name:string;uri:string;attrs:Record<string,string>;children:(Node|string)[]};
type Location={surface:string;part?:string;line?:number;sheet?:string;cell?:string;start:number;end:number};
const count=(text:string,value:string)=>text.split(value).length-1;
export function readXml(raw:string){
 const stack:Node[]=[],values:string[]=[],names:string[]=[],texts:string[]=[];let root:Node|undefined;
 const parser=new SaxesParser({xmlns:true});
 parser.on('doctype',()=>{throw Error('acceptance_xml_doctype_forbidden');});
 parser.on('opentag',tag=>{const node:Node={name:tag.local,uri:tag.uri,attrs:{},children:[]};for(const attr of Object.values(tag.attributes)){node.attrs[attr.local]=attr.value;values.push(attr.value);names.push(attr.name);}names.push(tag.name);if(stack.length)stack.at(-1)!.children.push(node);else root=node;stack.push(node);});
 parser.on('closetag',()=>{stack.pop();});
 for(const event of ['text','cdata'] as const)parser.on(event,value=>{texts.push(value);stack.at(-1)?.children.push(value);});
 parser.on('comment',value=>{values.push(value);});
 parser.on('processinginstruction',value=>{values.push(value.target,value.body);});
 try{parser.write(raw).close();}catch(error){throw Error(error instanceof Error&&error.message==='acceptance_xml_doctype_forbidden'?error.message:'acceptance_xml_parse_failed');}
 assert.ok(root,'acceptance_xml_root_missing');
 return {root,text:texts.join(''),all:[texts.join(''),...values,...names].join('\n')};
}
const child=(node:Node,name:string)=>node.children.filter((value):value is Node=>typeof value!=='string'&&value.name===name);
function wordText(node:Node):string {if(node.name==='t'||node.name==='instrText'||node.name==='delText')return node.children.filter(value=>typeof value==='string').join('');if(node.name==='tab')return '\t';return node.children.filter((value):value is Node=>typeof value!=='string').map(wordText).join('');}
type DocumentText={all:string;local:(location:Location)=>string|undefined;bytes?:Buffer};
export async function readTextDocument(bytes:Buffer,format:string):Promise<DocumentText>{
 if(format==='docx'||format==='xlsx'){
  const zip=await JSZip.loadAsync(bytes),parsed=new Map<string,ReturnType<typeof readXml>>();
  for(const name of Object.keys(zip.files).filter(name=>!zip.files[name]!.dir&&/\.(xml|rels)$/.test(name)))parsed.set(name,readXml(await zip.file(name)!.async('string')));
  const all=[...parsed.values()].map(part=>part.all).join('\n');
  if(format==='docx'){
   const body=child(parsed.get('word/document.xml')!.root,'body')[0]!,lines=body.children.filter((node):node is Node=>typeof node!=='string'&&(node.name==='p'||node.name==='tbl'));
   return{all,local(location){const node=lines[location.line??-1];if(!node)return undefined;if(location.cell){const col=Number(/-col-(\d+)$/.exec(location.cell)?.[1]),cell=child(child(node,'tr')[0]!,'tc')[col];return cell&&wordText(cell);}return wordText(node);}};
  }
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  return{all,local(location){const sheet=wb.getWorksheet(location.sheet??'');return sheet&&location.cell?sheet.getCell(location.cell).text:undefined;}};
 }
 if(format==='doc'||format==='xls'){
  const cfb=parseCfb(bytes);
  if(format==='doc'){const word=rootStream(cfb.root,'WordDocument')!,pre=parseFib(word,Number.MAX_SAFE_INTEGER),table=rootStream(cfb.root,pre.flags&0x200?'1Table':'0Table')!,fib=parseFib(word,table.length),clx=parseClx(table,fib.fcClx,fib.lcbClx),all=extractDocText(word,clx,clx.cpTotal).text,lines=all.split('\r');return{all,bytes,local:location=>lines[location.line??-1]};}
  const stream=Buffer.from(rootStream(cfb.root,'Workbook','Book')!),globals=parseBiffGlobals(stream),cells=new Map<string,string>();let sheet='';
  for(let offset=0;offset+4<=stream.length;){const id=stream.readUInt16LE(offset),length=stream.readUInt16LE(offset+2),body=stream.subarray(offset+4,offset+4+length);assert.equal(body.length,length,'acceptance_biff_record_truncated');const nextSheet=globals.sheets.find(item=>item.plyPos===offset);if(nextSheet)sheet=nextSheet.name;
   if(sheet&&(id===0x204||id===0xfd||id===0x203)){
    assert.ok(body.length>=6,'acceptance_biff_cell_truncated');const row=body.readUInt16LE(0)+1;let col=body.readUInt16LE(2)+1,address='';while(col){address=String.fromCharCode(65+(col-1)%26)+address;col=Math.floor((col-1)/26);}
    let value:string;if(id===0x204){const chars=body.readUInt16LE(6),wide=body[8]!&1,end=9+chars*(wide?2:1);assert.ok(end<=body.length,'acceptance_biff_string_truncated');value=body.subarray(9,end).toString(wide?'utf16le':'latin1');}else if(id===0xfd){const entry=globals.sst?.strings[body.readUInt32LE(6)];assert.ok(entry,'acceptance_biff_sst_missing');value=entry.text;}else value=String(body.readDoubleLE(6));
    cells.set(`${sheet}!${address}${row}`,value);
   }
   offset+=4+length;
  }
  return{all:[...cells.values()].join('\n'),bytes,local:location=>cells.get(`${location.sheet}!${location.cell}`)};
 }
 const all=new TextDecoder('utf8',{fatal:true}).decode(bytes),lines=format==='md'?all.split(/\r?\n\r?\n/).map(line=>line.replace(/^#{1,6} /,'').replaceAll(' | ','\t')):all.split(/\r?\n/);
 return{all,local:location=>lines[location.line??-1]};
}
export function assertGold(gold:any){
 for(const key of ['protectedSurfaces','preservedMoney','preservedLegalDates','preservedOrdinary']){
  assert.ok(Array.isArray(gold[key])&&gold[key].length>0,'acceptance_gold_targets_missing');
  for(const target of gold[key])assert.ok(typeof target.surface==='string'&&target.surface.length>0&&target.location&&typeof target.location.surface==='string','acceptance_gold_target_invalid');
 }
 if(['pdf','png','jpeg','jpg'].includes(gold.format))assert.ok(Array.isArray(gold.visualRegions)&&gold.visualRegions.some((region:any)=>region.role==='protect')&&gold.visualRegions.some((region:any)=>region.role!=='protect')&&gold.pageSizesPixels?.length,'acceptance_visual_gold_missing');
}
export async function checkTextOutput(input:Buffer,output:Buffer,format:string,gold:any){
 assertGold(gold);const before=await readTextDocument(input,format),after=await readTextDocument(output,format);
 for(const target of gold.protectedSurfaces){assert.ok(before.all.includes(target.surface)||input.includes(Buffer.from(target.surface,'utf16le')),'acceptance_gold_input_surface_missing');assert.equal(after.all.includes(target.surface),false,'acceptance_protected_surface_remaining');if(after.bytes)for(const encoding of ['utf8','utf16le'] as const)assert.equal(after.bytes.includes(Buffer.from(target.surface,encoding)),false,'acceptance_protected_binary_surface_remaining');}
 for(const target of [...gold.preservedMoney,...gold.preservedLegalDates,...gold.preservedOrdinary]){
  const source=before.local(target.location),actual=after.local(target.location);assert.ok(typeof source==='string'&&typeof actual==='string','acceptance_gold_location_missing');
  assert.ok(source.slice(target.location.start,target.location.end)===target.surface,'acceptance_gold_input_location_mismatch');
  assert.equal(count(actual,target.surface),count(source,target.surface),'acceptance_preserved_occurrence_changed');
 }
 return{sourceSurfaceChecks:gold.protectedSurfaces.length,preservedLocationChecks:gold.preservedMoney.length+gold.preservedLegalDates.length+gold.preservedOrdinary.length};
}
export function assertForward(inference:any,expected:number){const metas=Array.isArray(inference)?inference:[inference];assert.equal(metas.length,expected,'acceptance_ner_page_evidence_missing');for(const meta of metas)assert.ok(Number.isInteger(meta?.pass1?.batches)&&meta.pass1.batches>=0&&Number.isInteger(meta.pass2?.batches??0)&&(meta.pass2?.batches??0)>=0&&(meta.pass1.batches+(meta.pass2?.batches??0)>0),'actual_ner_forward_batches_required');}
export function assertWorkload(manifest:any,smoke:boolean){
 const expected:Record<string,number>={doc:100,docx:200,xls:100,xlsx:200,pdf:150,png:100,jpeg:50,md:50,txt:50};
 assert.equal(manifest.schema,'production-multiformat-corpus-v1');assert.ok(Array.isArray(manifest.documents));
 assert.equal(new Set(manifest.documents.map((doc:any)=>doc.id)).size,manifest.documents.length,'acceptance_duplicate_input_id');assert.equal(new Set(manifest.documents.map((doc:any)=>doc.path)).size,manifest.documents.length,'acceptance_duplicate_input_path');assert.equal(new Set(manifest.documents.map((doc:any)=>doc.sha256)).size,manifest.documents.length,'acceptance_duplicate_input_hash');
 const counts=Object.fromEntries(Object.keys(expected).map(format=>[format,manifest.documents.filter((doc:any)=>doc.format===format).length]));
 assert.equal(Object.values(counts).reduce((a,b)=>a+b,0),manifest.documents.length,'acceptance_unknown_format');
 if(smoke)for(const count of Object.values(counts))assert.ok(count>=2,'acceptance_smoke_format_missing');else for(const [format,count]of Object.entries(expected))assert.equal(counts[format],count,'acceptance_full_format_quota_missing');
 return expected;
}
export function assertPixelOutput(before:Buffer,after:Buffer,width:number,height:number,regions:any[]){
 assert.ok(Number.isInteger(width)&&width>0&&Number.isInteger(height)&&height>0,'acceptance_pixel_geometry_invalid');assert.equal(before.length,width*height*3,'acceptance_source_pixel_length_invalid');assert.equal(after.length,before.length,'acceptance_output_pixel_length_invalid');
 const covered=new Uint8Array(width*height);
 for(const region of regions){const r=region.rect;assert.ok([r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.x>=0&&r.y>=0&&r.width>0&&r.height>0&&Math.ceil(r.x+r.width)<=width&&Math.ceil(r.y+r.height)<=height,'acceptance_gold_pixel_bounds_invalid');if(region.role==='protect')for(let y=Math.floor(r.y);y<Math.ceil(r.y+r.height);y++)covered.fill(1,y*width+Math.floor(r.x),y*width+Math.ceil(r.x+r.width));}
 let nonBlack=0,outsideChanged=0;for(let pixel=0;pixel<covered.length;pixel++){const at=pixel*3;if(covered[pixel]){if(after[at]!|after[at+1]!|after[at+2]!)nonBlack++;}else if(after[at]!==before[at]||after[at+1]!==before[at+1]||after[at+2]!==before[at+2])outsideChanged++;}
 assert.equal(nonBlack,0,'gold_region_black');assert.equal(outsideChanged,0,'gold_outside_pixels_changed');
}
