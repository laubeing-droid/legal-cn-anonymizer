// Synthetic workload construction only: no model, office application or quality scoring.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import {PDFDocument} from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import {createCanvas,GlobalFonts} from '@napi-rs/canvas';
import sharp from 'sharp';
import {buildDoc97Sample,buildXls97Sample,type Xls97Cell} from './legacy-samples.ts';
import {parseCfb,rootStream} from '../src/writeback/cfb.ts';
import {parseFib,parseClx,extractDocText} from '../src/writeback/word97.ts';
import {extractCellText} from '../src/writeback/xls97.ts';
import {extractDocxText} from '../src/writeback/docx.ts';
import {openPdf} from '../src/writeback/pdf-read.ts';

const counts={doc:100,docx:200,xls:100,xlsx:200,pdf:150,png:100,jpeg:50,md:50,txt:50};
type Format=keyof typeof counts;
type Role='protect'|'money'|'legalDate'|'keep';
type Chunk={text:string;role?:Role;category?:string};
type Line={kind:'title'|'heading'|'paragraph'|'table';chunks:Chunk[];cells?:Chunk[][]};
type Location={surface:string;part?:string;line?:number;sheet?:string;cell?:string;start:number;end:number};
type Target={surface:string;category:string;location:Location};
type Region={surface:string;category:string;role:Role;pageIndex:number;rect:{x:number;y:number;width:number;height:number};units:'pixels'};
type Gold={id:string;format:Format;body:string;sourceText:string;protectedSurfaces:Target[];preservedMoney:Target[];preservedLegalDates:Target[];preservedOrdinary:Target[];visualRegions:Region[];pageSizesPixels:{width:number;height:number}[];hiddenLocations:Record<string,unknown>[];limitations:string[]};
const plain=(text:string):Chunk=>({text});
const mark=(text:string,role:Role,category:string):Chunk=>({text,role,category});
const text=(chunks:Chunk[])=>chunks.map(chunk=>chunk.text).join('');
const xml=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const sha=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const fontPath=resolve(import.meta.dirname,'../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf');
assert.ok(existsSync(fontPath),'synthetic_font_asset_missing');
GlobalFonts.registerFromPath(fontPath,'SyntheticCorpusFont');
const fontBytes=readFileSync(fontPath);
const families=['服务合同','民事起诉状','民事答辩状','证据目录','调解记录','财务附表'];

function content(id:string,serial:number,family:string,sizeClass:string) {
 const name=['陈','林','郑','许','黄','吴'][serial%6]+['澄','映','砚','予','泊','晴'][Math.floor(serial/6)%6]+['安','宁','言','舟','棠','远'][Math.floor(serial/36)%6];
 const person=()=>mark(name,'protect','person');
 const phone=()=>mark('138'+String(21000000+serial).padStart(8,'0'),'protect','phone');
 const email=()=>mark(`synthetic${serial}@example.invalid`,'protect','email');
 const org=()=>mark(`合成${['青禾','远岑','清湾','松砚','星岸','澄川'][serial%6]}${serial}服务有限公司`,'protect','organization');
 const address=()=>mark(`合成市清溪区合成路${serial+10}号`,'protect','address');
 const money=(n=0)=>mark(`${(1000+serial*7+n*13).toFixed(2)}元`,'money','money');
 const date=(n=0)=>mark(`2025年${1+(serial+n)%12}月${1+(serial*3+n)%27}日`,'legalDate','legal_event_date');
 const keep=()=>mark('《中华人民共和国民法典》','keep','public_law_title');
 const lines:Line[]=[{kind:'title',chunks:[plain(`独立合成材料：${family}`)]},{kind:'paragraph',chunks:[plain(`材料编号：${id}；用途：仅限软件验收，不对应真实案件。`)]}];
 const para=(...chunks:Chunk[])=>lines.push({kind:'paragraph',chunks});
 const heading=(value:string)=>lines.push({kind:'heading',chunks:[plain(value)]});
 if(family==='服务合同') {
  heading('一、合同主体与履行安排');para(plain('委托方：'),person(),plain('。受托方：'),org(),plain('。'));
  para(plain('服务送达地址：'),address(),plain('；联系人电话：'),phone(),plain('；电子邮箱：'),email(),plain('。'));
  para(plain('双方于'),date(),plain('签订本合成服务合同，约定总价为'),money(),plain('。'));
  para(plain('合同内容依次包括需求确认、资料整理、交付验收和争议协商，公开引用'),keep(),plain('。'));
 } else if(family==='民事起诉状') {
  heading('一、当事人与诉讼请求');para(plain('原告：'),person(),plain('；被告：'),org(),plain('。'));
  para(plain('原告送达地址：'),address(),plain('，联系电话'),phone(),plain('，邮箱'),email(),plain('。'));
  para(plain('请求支付合成合同欠款'),money(),plain('；合同签订日期为'),date(),plain('。'));
  para(plain('二、事实与理由：本材料仅模拟请求、事实、证据对应关系。法律检索题名为'),keep(),plain('。'));
 } else if(family==='民事答辩状') {
  heading('一、答辩人基本情况');para(plain('答辩人：'),org(),plain('；经办人：'),person(),plain('。'));
  para(plain('联系地点：'),address(),plain('；核对电话：'),phone(),plain('；联系邮箱：'),email(),plain('。'));
  para(plain('答辩意见：对合成计价项目提出核对申请，争议账款为'),money(),plain('，原约定结算日期为'),date(),plain('。'));
  para(plain('附列交付记录、往来凭据及对账说明；公开引用'),keep(),plain('仅作为保留文本。'));
 } else if(family==='证据目录') {
  heading('一、提交主体与证据目的');para(plain('提交人：'),person(),plain('；材料制作单位：'),org(),plain('。'));
  para(plain('联系地址：'),address(),plain('；补正联络电话：'),phone(),plain('；电子送达邮箱：'),email(),plain('。'));
  para(plain('第一组证据拟证明合同于'),date(),plain('形成，所涉金额为'),money(),plain('。'));
  para(plain('证据说明包含页码、来源、形成时间和证明目的，公开引用'),keep(),plain('。'));
 } else if(family==='调解记录') {
  heading('一、参与人与程序记录');para(plain('合成参与人：'),person(),plain('；对方单位：'),org(),plain('。'));
  para(plain('回访地址：'),address(),plain('，电话'),phone(),plain('，邮箱'),email(),plain('。'));
  para(plain('双方于'),date(),plain('核对调解事项，就合成款项'),money(),plain('讨论分期履行安排。'));
  para(plain('记录依次列明陈述、分歧、协商及待确认事项；公开题名'),keep(),plain('应完整保留。'));
 } else {
  heading('一、编制与复核信息');para(plain('编制单位：'),org(),plain('；复核人：'),person(),plain('。'));
  para(plain('复核地点：'),address(),plain('；电话：'),phone(),plain('；邮箱：'),email(),plain('。'));
  para(plain('合成结算基准日为'),date(),plain('，首项计价金额为'),money(),plain('。'));
  para(plain('附表区分应付、已付、待核对项目，公开引用'),keep(),plain('不构成身份字段。'));
 }
 const clauses=sizeClass==='short'?10:sizeClass==='medium'?42:126;
 const subjects={服务合同:['需求确认','交付步骤','验收范围','付款条件','争议协商','资料返还'],民事起诉状:['履行事实','催告经过','请求依据','证据对应','金额计算','送达安排'],民事答辩状:['争点说明','履行核对','差额来源','证明责任','账款复核','补充材料'],证据目录:['合同附件','交付凭证','对账记录','往来通知','付款说明','补充页码'],调解记录:['初步陈述','分歧事项','协商进展','履行方式','再次确认','后续安排'],财务附表:['应付项目','已付项目','核对差额','归集口径','期间明细','结算备注']}[family]!;
 for(let n=0;n<clauses;n++) {
  if(n%7===0) heading(`${Math.floor(n/7)+2}、${subjects[n%subjects.length]}记录`);
  para(plain(`第${n+1}项${subjects[n%subjects.length]}：本独立材料第${serial}组记录采用${['分批','逐项','按期','交叉'][n%4]}核对方式，分别登记形成过程、对应附件及待说明内容。`));
  if(n%3===0) para(plain(`该项约定法律事件日期为`),date(n),plain('，对应计价金额为'),money(n),plain('；只核对业务事实，不将该日期视为出生日期。'));
  if(n%4===0) {
   const cells=[[plain(String(n+1))],[plain(`${subjects[n%subjects.length]}-${serial}-${n}`)],[money(n+1)],[date(n+1)]];
   lines.push({kind:'table',cells,chunks:cells.flatMap((cell,index)=>index?[plain('\t'),...cell]:cell)});
  }
 }
 para(plain('结尾核对：以上为独立虚构流程材料。普通保留文本：'),mark('公开法条题名与业务标题保持原样','keep','ordinary_text'),plain('。'));
 return {lines,header:[plain(`合成归档 ${id}；复核电话`),phone()],footer:[plain('合成联络邮箱'),email()],note:[plain('仅供核验的附注；联络电话'),phone()],author:[person()],phone,email};
}

function newGold(id:string,format:Format,lines:Line[]):Gold {
 const body=lines.map(line=>text(line.chunks)).join('\n');
 return {id,format,body,sourceText:body,protectedSurfaces:[],preservedMoney:[],preservedLegalDates:[],preservedOrdinary:[],visualRegions:[],pageSizesPixels:[],hiddenLocations:[],limitations:[]};
}
function register(gold:Gold,chunks:Chunk[],location:Omit<Location,'start'|'end'>) {
 let start=0;
 for(const chunk of chunks) {
  if(chunk.role) {
   const target={surface:chunk.text,category:chunk.category!,location:{...location,start,end:start+chunk.text.length}};
   const key=chunk.role==='protect'?'protectedSurfaces':chunk.role==='money'?'preservedMoney':chunk.role==='legalDate'?'preservedLegalDates':'preservedOrdinary';
   gold[key].push(target);
  }
  start+=chunk.text.length;
 }
 if(location.surface!=='body') {gold.hiddenLocations.push({...location,seeded:true,text:text(chunks)});gold.sourceText+='\n'+text(chunks);}
}
const relNs='http://schemas.openxmlformats.org/package/2006/relationships';
const officeRel='http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const wNs='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function runs(chunks:Chunk[]) {return chunks.map(chunk=>`<w:r><w:t xml:space="preserve">${xml(chunk.text)}</w:t></w:r>`).join('');}

async function docx(model:ReturnType<typeof content>,gold:Gold) {
 const zip=new JSZip(),parts=['document','header1','footer1','footnotes'];
 const body=model.lines.map((line,index)=>{
  if(line.cells) {line.cells.forEach((cell,col)=>register(gold,cell,{surface:'body',part:'word/document.xml',line:index,cell:`table-row-${index}-col-${col}`}));return `<w:tbl><w:tr>${line.cells.map(cell=>`<w:tc><w:p>${runs(cell)}</w:p></w:tc>`).join('')}</w:tr></w:tbl>`;}
  register(gold,line.chunks,{surface:'body',part:'word/document.xml',line:index});
  return `<w:p>${line.kind==='heading'||line.kind==='title'?'<w:pPr><w:keepNext/></w:pPr>':''}${runs(line.chunks)}${index===3?'<w:r><w:footnoteReference w:id="1"/></w:r>':''}</w:p>`;
 }).join('');
 zip.file('word/document.xml',`<w:document xmlns:w="${wNs}" xmlns:r="${officeRel.slice(0,-1)}"><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`);
 for(const [part,root,chunks,surface] of [['header1','hdr',model.header,'header'],['footer1','ftr',model.footer,'footer']] as const) {zip.file(`word/${part}.xml`,`<w:${root} xmlns:w="${wNs}"><w:p>${runs([...chunks])}</w:p></w:${root}>`);register(gold,[...chunks],{surface,part:`word/${part}.xml`});}
 zip.file('word/footnotes.xml',`<w:footnotes xmlns:w="${wNs}"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p>${runs(model.note)}</w:p></w:footnote></w:footnotes>`);register(gold,model.note,{surface:'note',part:'word/footnotes.xml'});
 zip.file('docProps/core.xml',`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>${xml(text(model.author))}</dc:creator></cp:coreProperties>`);register(gold,model.author,{surface:'property',part:'docProps/core.xml/creator'});
 zip.file('word/_rels/document.xml.rels',`<Relationships xmlns="${relNs}"><Relationship Id="header" Type="${officeRel}header" Target="header1.xml"/><Relationship Id="footer" Type="${officeRel}footer" Target="footer1.xml"/><Relationship Id="notes" Type="${officeRel}footnotes" Target="footnotes.xml"/></Relationships>`);
 zip.file('_rels/.rels',`<Relationships xmlns="${relNs}"><Relationship Id="office" Type="${officeRel}officeDocument" Target="word/document.xml"/><Relationship Id="props" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
 zip.file('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${parts.map(part=>`<Override PartName="/word/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${part==='document'?'document.main':part==='header1'?'header':part==='footer1'?'footer':'footnotes'}+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
 return {bytes:await zip.generateAsync({type:'nodebuffer'}),dimensions:{paragraphCount:model.lines.length}};
}

async function spreadsheet(format:'xls'|'xlsx',model:ReturnType<typeof content>,gold:Gold) {
 if(format==='xls') {
  const cells:Xls97Cell[]=[];
  model.lines.forEach((line,row)=>(line.cells??[line.chunks]).forEach((chunks,col)=>{cells.push({kind:'label',row,col,value:text(chunks)});register(gold,chunks,{surface:'body',sheet:'行文',cell:`${String.fromCharCode(65+col)}${row+1}`,line:row});}));
  gold.limitations.push('Legacy XLS uses the existing synthetic BIFF8 subset: no Office-generated layout, notes, headers, metadata or drawing coverage is claimed.');
  return {bytes:Buffer.from(buildXls97Sample([{name:'行文',cells},{name:'核对',cells:[{kind:'label',row:0,col:0,value:`独立编号 ${gold.id}`}]}])),dimensions:{rowCount:model.lines.length,sheetCount:2}};
 }
 const wb=new ExcelJS.Workbook(),sheet=wb.addWorksheet('行文'),tail=wb.addWorksheet('核对');
 wb.created=new Date('2025-01-01T00:00:00Z');wb.modified=new Date('2025-01-01T00:00:00Z');wb.creator=text(model.author);register(gold,model.author,{surface:'property',part:'docProps/core.xml/creator'});
 model.lines.forEach((line,row)=>(line.cells??[line.chunks]).forEach((chunks,col)=>{const cell=sheet.getCell(row+1,col+1);cell.value=text(chunks);cell.alignment={wrapText:true,vertical:'top'};if(line.kind==='title'||line.kind==='heading')cell.font={bold:true};if(line.kind==='table')cell.border={bottom:{style:'thin'}};register(gold,chunks,{surface:'body',sheet:'行文',cell:cell.address,line:row});}));
 sheet.columns=[{width:36},{width:36},{width:22},{width:22}];sheet.headerFooter.oddHeader=text(model.header);sheet.headerFooter.oddFooter=text(model.footer)+' 第&P页';register(gold,model.header,{surface:'header',sheet:'行文',part:'oddHeader'});register(gold,model.footer,{surface:'footer',sheet:'行文',part:'oddFooter'});
 tail.getCell('A1').value=`独立编号 ${gold.id}`;tail.getCell('A2').value='合成附注';tail.getCell('A2').note=text(model.note);register(gold,model.note,{surface:'note',sheet:'核对',cell:'A2'});
 const link=[plain('https://example.invalid/contact?phone='),model.phone()];tail.getCell('A3').value={text:'合成业务链接',hyperlink:text(link)};register(gold,link,{surface:'hyperlink',sheet:'核对',cell:'A3'});
 return {bytes:Buffer.from(await wb.xlsx.writeBuffer()),dimensions:{rowCount:model.lines.length+3,sheetCount:2}};
}

type Draw={text:string;x:number;y:number;width:number;role?:Role;category?:string;pageIndex:number};
function layout(model:ReturnType<typeof content>,measure:(value:string)=>number,paginate:boolean) {
 const width=1190,pageHeight=1684,left=70,right=1120,step=36,draws:Draw[]=[];
 let x=left,y=100,pageIndex=0;
 const place=(chunks:Chunk[])=>{for(const chunk of chunks){
  if(chunk.role) {const w=measure(chunk.text);if(x+w>right){x=left;y+=step;}draws.push({...chunk,x,y,width:w,pageIndex});x+=w;continue;}
  let run='';for(const char of chunk.text.replaceAll('\t',' | ')){if(x+measure(run+char)>right&&run){draws.push({text:run,x,y,width:measure(run),pageIndex});x=left;y+=step;run='';}run+=char;}if(run){const w=measure(run);draws.push({text:run,x,y,width:w,pageIndex});x+=w;}
 }};
 const newPage=()=>{x=left;y=100;place(model.header);x=left;y+=step*2;};
 newPage();
 for(const line of model.lines) {
  const estimated=Math.max(1,Math.ceil(measure(text(line.chunks))/(right-left)));
  if(paginate&&y+estimated*step>pageHeight-100){x=left;y=pageHeight-55;place(model.footer);pageIndex++;newPage();}
  x=left;place(line.chunks);x=left;y+=step*(line.kind==='heading'||line.kind==='title'?1.5:1.15);
 }
 if(!paginate)y+=step;
 const height=paginate?pageHeight:Math.max(pageHeight,Math.ceil(y+100));
 x=left;y=height-55;place(model.footer);
 return {draws,width,height,pages:pageIndex+1};
}
function visualGold(gold:Gold,model:ReturnType<typeof content>,draws:Draw[],width:number,height:number,pages:number) {
 model.lines.forEach((line,index)=>register(gold,line.chunks,{surface:'body',line:index}));
 register(gold,model.header,{surface:'header'});register(gold,model.footer,{surface:'footer'});
 gold.hiddenLocations=[]; // These two surfaces are visible in raster/PDF pages, not hidden metadata.
 gold.pageSizesPixels=Array.from({length:pages},()=>({width,height}));
 for(const draw of draws) if(draw.role)gold.visualRegions.push({surface:draw.text,category:draw.category!,role:draw.role,pageIndex:draw.pageIndex,rect:{x:Math.floor(draw.x-2),y:Math.floor(draw.y-28),width:Math.ceil(draw.width+4),height:36},units:'pixels'});
}
async function visual(format:'pdf'|'png'|'jpeg',model:ReturnType<typeof content>,gold:Gold,serial:number) {
 const canvas=createCanvas(1190,1684),ctx=canvas.getContext('2d');ctx.font='24px SyntheticCorpusFont';
 const pdf=format==='pdf'?await PDFDocument.create():undefined;
 if(pdf)pdf.registerFontkit(fontkit);
 const font=pdf&&serial%2===0?await pdf.embedFont(fontBytes,{subset:true}):undefined;
 const plan=layout(model,value=>font?font.widthOfTextAtSize(value.replaceAll('\t',' | '),12)*2:ctx.measureText(value.replaceAll('\t',' | ')).width,format==='pdf');
 visualGold(gold,model,plan.draws,plan.width,plan.height,plan.pages);
 const rasterPage=async(index:number)=>{const surface=createCanvas(plan.width,plan.height),context=surface.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,plan.width,plan.height);context.fillStyle='#111';context.font='24px SyntheticCorpusFont';for(const draw of plan.draws.filter(draw=>draw.pageIndex===index))context.fillText(draw.text,draw.x,draw.y);return surface.encode('png');};
 if(pdf) {
  pdf.setCreationDate(new Date('2025-01-01T00:00:00Z'));pdf.setModificationDate(new Date('2025-01-01T00:00:00Z'));pdf.setAuthor(text(model.author));register(gold,model.author,{surface:'property',part:'Info/Author'});
  for(let pageIndex=0;pageIndex<plan.pages;pageIndex++) {const page=pdf.addPage([595,842]);if(font)for(const draw of plan.draws.filter(draw=>draw.pageIndex===pageIndex))page.drawText(draw.text,{x:draw.x/2,y:842-draw.y/2,size:12,font});else {const image=await pdf.embedPng(await rasterPage(pageIndex));page.drawImage(image,{x:0,y:0,width:595,height:842});}}
  gold.limitations.push(`PDF visual coordinates are 144-dpi pixels (scale=2), origin top-left; ${font?'native CJK text':'scanned raster-only'} pages. Boxes come from the exact draw calls, not OCR predictions.`);
  return {bytes:Buffer.from(await pdf.save({useObjectStreams:false})),dimensions:{pageCount:plan.pages,pdfMode:font?'text':'scan',pixelScale:2}};
 }
 const png=await rasterPage(0);gold.limitations.push('Pixel boxes describe the source draw calls; no OCR/NER quality or photographic face/seal/signature coverage is claimed.');
 return {bytes:format==='png'?Buffer.from(png):await sharp(png).jpeg({quality:94,chromaSubsampling:'4:4:4'}).toBuffer(),dimensions:{pageCount:1,width:plan.width,height:plan.height}};
}

async function generate(format:Format,serial:number,local:number) {
 const id=`mf-${format}-${String(serial).padStart(4,'0')}`,sizeClass=['short','medium','long'][local%3]!,family=families[(local+Math.floor(serial/7))%families.length]!;
 const model=content(id,serial,family,sizeClass),gold=newGold(id,format,model.lines);
 let result:{bytes:Buffer;dimensions:Record<string,unknown>};
 if(format==='docx')result=await docx(model,gold);
 else if(format==='xlsx'||format==='xls')result=await spreadsheet(format,model,gold);
 else if(format==='pdf'||format==='png'||format==='jpeg')result=await visual(format,model,gold,serial);
 else {
  model.lines.forEach((line,index)=>register(gold,line.chunks,{surface:'body',part:format==='doc'?'WordDocument/main':undefined,line:index}));
  if(format==='doc') {gold.limitations.push('Legacy DOC uses the existing synthetic Word97 piece-table subset; body paragraphs and tab-delimited text only, not Office-generated headers/footers/FKP layout.');result={bytes:Buffer.from(buildDoc97Sample({paragraphs:model.lines.map(line=>text(line.chunks)),splitPiece:local%2===0,padWordDoc:true})),dimensions:{paragraphCount:model.lines.length}};}
  else {const body=format==='md'?model.lines.map(line=>`${line.kind==='title'?'# ':line.kind==='heading'?'## ':''}${text(line.chunks).replaceAll('\t',' | ')}`).join('\n\n'):gold.body;result={bytes:Buffer.from(body,'utf8'),dimensions:{paragraphCount:model.lines.length}};}
 }
 return {id,format,family,sizeClass,gold,...result};
}

async function inspect(format:Format,bytes:Buffer,gold:Gold,dimensions:Record<string,unknown>) {
 let extracted='',checks=0;
 if(format==='docx') {const zip=await JSZip.loadAsync(bytes);assert.ok(zip.file('[Content_Types].xml'));assert.ok((await zip.file('word/document.xml')!.async('string')).includes(`xmlns:r="${officeRel.slice(0,-1)}"`),'synthetic_opc_relationship_namespace_invalid');const relations=await zip.file('word/_rels/document.xml.rels')!.async('string');for(const match of relations.matchAll(/Target="([^"]+)"/g))assert.ok(zip.file('word/'+match[1]),'synthetic_opc_target_missing');for(const name of ['word/document.xml','word/header1.xml','word/footer1.xml','word/footnotes.xml'])extracted+='\n'+extractDocxText(await zip.file(name)!.async('string')).text;const core=await zip.file('docProps/core.xml')!.async('string');assert.ok(core.includes(xml(gold.protectedSurfaces.find(target=>target.location.surface==='property')!.surface)));checks+=3;}
 else if(format==='doc') {const cfb=parseCfb(bytes),word=rootStream(cfb.root,'WordDocument')!,table=rootStream(cfb.root,'1Table','0Table')!,fib=parseFib(word,table.length);extracted=extractDocText(word,parseClx(table,fib.fcClx,fib.lcbClx),fib.lw[3]!).text;checks++;}
 else if(format==='xls') {const cfb=parseCfb(bytes),stream=Buffer.from(rootStream(cfb.root,'Workbook','Book')!);for(let offset=0;offset+4<=stream.length;){const length=stream.readUInt16LE(offset+2);assert.ok(length<=8224&&offset+4+length<=stream.length,'synthetic_biff_record_limit');offset+=4+length;}extracted=extractCellText(stream);checks++;}
 else if(format==='xlsx') {const wb=new ExcelJS.Workbook();await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer);assert.equal(wb.worksheets.length,2);for(const sheet of wb.worksheets)sheet.eachRow(row=>row.eachCell(cell=>{extracted+='\n'+cell.text;}));const zip=await JSZip.loadAsync(bytes);assert.ok((await zip.file('xl/worksheets/sheet1.xml')!.async('string')).includes('<headerFooter>'));checks+=2;}
 else if(format==='pdf') {const document=await openPdf(bytes);try{assert.equal(document.pageCount,dimensions.pageCount);extracted=document.joinedText;if(dimensions.pdfMode==='scan'){assert.equal(extracted.trim(),'');const page=await document.rasterizePage(0,[],{scale:1,jpegQuality:90,format:'png'});assert.ok((await sharp(page).stats()).channels.some(channel=>channel.min<100));}checks+=2;}finally{await document.destroy();}}
 else if(format==='png'||format==='jpeg') {const image=sharp(bytes),metadata=await image.metadata();assert.equal(metadata.width,dimensions.width);assert.equal(metadata.height,dimensions.height);assert.equal(metadata.format,format==='jpeg'?'jpeg':'png');assert.ok((await image.stats()).channels.some(channel=>channel.min<100&&channel.max>200));checks+=4;}
 else {extracted=new TextDecoder('utf8',{fatal:true}).decode(bytes);checks++;}
 if(format!=='png'&&format!=='jpeg'&&!(format==='pdf'&&dimensions.pdfMode==='scan'))for(const target of [...gold.protectedSurfaces,...gold.preservedMoney,...gold.preservedLegalDates,...gold.preservedOrdinary].filter(target=>target.location.surface==='body')) {assert.ok(extracted.includes(target.surface),`synthetic_body_gold_not_found:${gold.id}:${target.category}`);checks++;}
 for(const region of gold.visualRegions) {const size=gold.pageSizesPixels[region.pageIndex]!;assert.ok(size&&region.rect.x>=0&&region.rect.y>=0&&region.rect.x+region.rect.width<=size.width&&region.rect.y+region.rect.height<=size.height,'synthetic_visual_gold_outside_page');checks++;}
 return {parser:format==='pdf'?'pdf.js':format==='png'||format==='jpeg'?'sharp/libvips':format==='doc'?'CFB/FIB/CLX reader':format==='xls'?'CFB/BIFF reader':format==='docx'?'JSZip + WordprocessingML reader':format==='xlsx'?'ExcelJS reload + independent ZIP inspection':'UTF8 fatal decoder',checks,valid:true};
}

async function negatives(root:string,positiveDocx:Buffer,positiveXlsx:Buffer) {
 const result=[];const png=await createCanvas(8,8).encode('png');
 for(const format of ['docx','xlsx'] as const)for(const relocated of [false,true]) {
  const zip=await JSZip.loadAsync(format==='docx'?positiveDocx:positiveXlsx),folder=format==='docx'?'word':'xl',part=`${folder}/${relocated?'photo.bin':'media/image1.png'}`;
  zip.file(part,png);
  let types=await zip.file('[Content_Types].xml')!.async('string');types=types.replace('</Types>',`<Override PartName="/${part}" ContentType="${relocated?'application/octet-stream':'image/png'}"/></Types>`);zip.file('[Content_Types].xml',types);
  const name=`attack-${format}-${relocated?'misdeclared':'embedded-image'}.${format}`,bytes=await zip.generateAsync({type:'nodebuffer'});writeFileSync(join(root,'attacks',name),bytes,{flag:'wx'});
  result.push({id:name,format,path:`attacks/${name}`,byteLength:bytes.length,sha256:sha(bytes),expectedError:`${format}_payload_visual_review_required`,positiveDenominator:false,operation:'Reads only; never execute embedded content'});
 }
 return result;
}

const mode=process.argv[2]??'--pilot';assert.ok(mode==='--pilot'||mode==='--full','use --pilot or --full <accepted-pilot-root>');
const sourceSha256=sha(readFileSync(import.meta.filename));
if(mode==='--full') {const pilot=JSON.parse(readFileSync(join(resolve(process.argv[3]??''),'manifest.json'),'utf8'));assert.equal(pilot.mode,'pilot');assert.equal(pilot.totalDocuments,18);assert.equal(pilot.parsingChecksPassed,true);assert.equal(pilot.generatorSha256,sourceSha256,'pilot_source_drift');}
const root=mkdtempSync(resolve(`施工门禁/prod-multiformat-corpus-${mode==='--pilot'?'pilot':'full'}-`));
// A corrected DOCX generator can reuse its own interrupted run's other formats.
// Each reused file and gold is parsed again; the old directory is never changed.
const priorRoot=mode==='--full'&&process.argv[4]?resolve(process.argv[4]):undefined;
const priorGeneratorEvidence=priorRoot?join(resolve(process.argv[5]??''),'manifest.json'):undefined;
const priorGeneratorSha256=priorGeneratorEvidence?JSON.parse(readFileSync(priorGeneratorEvidence,'utf8')).generatorSha256:undefined;
async function fromPrior(format:Format,serial:number,local:number) {
 if(!priorRoot||!(['doc','xls','xlsx','pdf'] as Format[]).includes(format))return undefined;
 const id=`mf-${format}-${String(serial).padStart(4,'0')}`,path=join(priorRoot,`inputs/${id}.${format==='jpeg'?'jpg':format}`),goldPath=join(priorRoot,`gold/${id}.json`);
 if(!existsSync(path)||!existsSync(goldPath))return undefined;
 const sizeClass=['short','medium','long'][local%3]!,family=families[(local+Math.floor(serial/7))%families.length]!,model=content(id,serial,family,sizeClass);
 const gold=JSON.parse(readFileSync(goldPath,'utf8')) as Gold,bytes=readFileSync(path);
 assert.equal(gold.body,newGold(id,format,model.lines).body,'prior_corpus_body_drift');assert.equal(gold.id,id);assert.equal(gold.format,format);
 let dimensions:Record<string,unknown>;
 if(format==='pdf')dimensions={pageCount:(await PDFDocument.load(bytes)).getPageCount(),pdfMode:serial%2===0?'text':'scan',pixelScale:2};
 else if(format==='png'||format==='jpeg') {const info=await sharp(bytes).metadata();dimensions={pageCount:1,width:info.width,height:info.height};}
 else if(format==='xls'||format==='xlsx')dimensions={rowCount:model.lines.length+(format==='xlsx'?3:0),sheetCount:2};
 else dimensions={paragraphCount:model.lines.length};
 return {id,format,family,sizeClass,gold,bytes,dimensions,reusedFrom:path};
}
for(const name of ['inputs','gold','attacks'])mkdirSync(join(root,name));
const manifest:any={schema:'production-multiformat-corpus-v1',status:'GENERATED_PENDING_ROOT_REVIEW',mode:mode==='--pilot'?'pilot':'full',syntheticOnly:true,modelRun:false,officeRun:false,qualityQualification:false,coordinates:{pageIndexBase:0,origin:'top-left',imageUnits:'native pixels',pdfUnits:'144dpi pixels; scale=2'},generatorSha256:sourceSha256,documents:[],counts:{},families:{},sizeClasses:{},totalDocuments:0,parsingChecksPassed:false,limitations:['Generated and structurally self-checked; independent root corpus/gold review is still required.','No model predictions or old blind documents are read; no production readiness or Office compatibility is asserted.','Legacy DOC/XLS fixtures exercise existing supported synthetic binary subsets; richer Office-native hidden surfaces require additional corpus work.']};
let serial=0,firstDocx:Buffer|undefined,firstXlsx:Buffer|undefined;
try {
 for(const [format,total] of Object.entries(counts) as [Format,number][]) {
  const count=mode==='--pilot'?2:total;
  for(let local=0;local<count;local++) {
   ++serial;const reused=await fromPrior(format,serial,local),doc=reused??await generate(format,serial,local),path=`inputs/${doc.id}.${format==='jpeg'?'jpg':format}`,goldPath=`gold/${doc.id}.json`;
   const validation=await inspect(format,doc.bytes,doc.gold,doc.dimensions);
   writeFileSync(join(root,path),doc.bytes,{flag:'wx'});writeFileSync(join(root,goldPath),JSON.stringify(doc.gold,null,2)+'\n',{flag:'wx'});
   if(reused)assert.ok(readFileSync(join(root,path)).equals(readFileSync(reused.reusedFrom)),'reused_input_bytes_changed');
   appendFileSync(join(root,'validation.jsonl'),JSON.stringify({id:doc.id,format,...validation})+'\n');
   manifest.documents.push({id:doc.id,format,path,goldPath,byteLength:doc.bytes.length,sha256:sha(doc.bytes),family:doc.family,sizeClass:doc.sizeClass,bodyCharacters:doc.gold.body.length,...doc.dimensions,...(reused?{reusedFrom:reused.reusedFrom,reusedSha256:sha(readFileSync(reused.reusedFrom)),reusedGeneratorSha256:priorGeneratorSha256,reusedGeneratorEvidence:priorGeneratorEvidence}:{})});
   manifest.counts[format]=(manifest.counts[format]??0)+1;manifest.families[doc.family]=(manifest.families[doc.family]??0)+1;manifest.sizeClasses[doc.sizeClass]=(manifest.sizeClasses[doc.sizeClass]??0)+1;
   if(format==='docx'&&!firstDocx)firstDocx=doc.bytes;if(format==='xlsx'&&!firstXlsx)firstXlsx=doc.bytes;
  }
  console.log(JSON.stringify({phase:'format_generated_and_parsed',format,count,totalCompleted:serial,root}));
 }
 manifest.attacks=await negatives(root,firstDocx!,firstXlsx!);manifest.totalDocuments=serial;manifest.parsingChecksPassed=true;
 assert.equal(new Set(manifest.documents.map((doc:any)=>doc.sha256)).size,serial);assert.equal(new Set(manifest.documents.map((doc:any)=>doc.id)).size,serial);assert.equal(serial,mode==='--pilot'?18:1000);
 writeFileSync(join(root,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
 writeFileSync(join(root,'freeze.json'),JSON.stringify({schema:'synthetic-corpus-input-freeze-v1',generatorSha256:sourceSha256,manifestSha256:sha(readFileSync(join(root,'manifest.json'))),goldSha256:Object.fromEntries(manifest.documents.map((doc:any)=>[doc.goldPath,sha(readFileSync(join(root,doc.goldPath)))])),frozenAt:new Date().toISOString(),predictionsRead:false,rootReviewApproved:false,qualityQualification:false},null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({phase:'frozen_pending_root_review',root,totalDocuments:serial,counts:manifest.counts,attacks:manifest.attacks.length,parsingChecksPassed:true,qualityQualification:false}));
} catch(error) {writeFileSync(join(root,'failed.json'),JSON.stringify({phase:'GENERATION_FAILED',completed:serial,formatCounts:manifest.counts,errorName:error instanceof Error?error.name:'unknown',productionQualification:false},null,2));throw error;}
