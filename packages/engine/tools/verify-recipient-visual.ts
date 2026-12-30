// Synthetic readback of the exported binary, using fixture coordinates for
// correctness. No OCR text, private ledger or signing material is published.
import { mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve,join } from 'node:path';
import { createHash } from 'node:crypto';
import { PDFDocument,PDFName,PDFString } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { createCanvas,GlobalFonts } from '@napi-rs/canvas';
import sharp from 'sharp';
import { createEngine } from '../src/engine.ts';
import { compileCustomRules,emptyRulesStore } from '../src/rules/custom.ts';
import { prepareVisualReview } from '../src/review/visual.ts';
import { saveReviewApproval,verifyReviewApproval } from '../src/review/approval.ts';
import { openPdf } from '../src/writeback/pdf-read.ts';
import { inspectPdfHidden } from '../src/writeback/pdf.ts';

const fontPath=resolve(import.meta.dirname,'../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf');
GlobalFonts.registerFromPath(fontPath,'NotoSansSC');
const marker='春江商贸有限公司',metaMarker='Synthetic_0408_Content';
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const width=1000,height=1200,chatHeight=4000;
const messages=Array.from({length:8},(_,i)=>({left:i%2?86:0,top:i*490}));
const lines=['原告：'+marker,'判令被告支付货款人民币17540.34元','本院于2025年9月8日立案受理','以上为合成证据'];
function raster(){
  const canvas=createCanvas(width,height),ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);
  ctx.fillStyle='#111';ctx.font='40px NotoSansSC';
  lines.forEach((line,i)=>ctx.fillText(line,60,142+100*i));
  return canvas.encode('png');
}

async function chat(){
  const canvas=createCanvas(width,chatHeight),ctx=canvas.getContext('2d');
  ctx.fillStyle='#f1f2f4';ctx.fillRect(0,0,width,chatHeight);
  ctx.fillStyle='#111';ctx.font='40px NotoSansSC';
  for(const [i,{left,top}] of messages.entries()){
    ctx.fillStyle=i%2?'#e1faf0':'#ffffff';
    ctx.fillRect(left+35,top+60,860,402);
    ctx.fillStyle='#111';
    lines.forEach((line,n)=>ctx.fillText(line,left+60,top+142+100*n));
  }
  return canvas.encode('png');
}

async function fixturePdf(){
  const doc=await PDFDocument.create({updateMetadata:false});
  doc.registerFontkit(fontkit);
  const font=await doc.embedFont(readFileSync(fontPath),{subset:true});
  // The first page contains selectable vector text, the second an image.
  const first=doc.addPage([width/2,height/2]);
  lines.forEach((line,i)=>first.drawText(line,{x:30,y:height/2-71-50*i,font,size:20}));
  const second=doc.addPage([width/2,height/2]);
  second.drawImage(await doc.embedPng(await raster()),{x:0,y:0,width:width/2,height:height/2});
  doc.setTitle(metaMarker);
  await doc.attach(Buffer.from(metaMarker),'synthetic.txt');
  const note=doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Text',Rect:[10,10,12,12],Contents:PDFString.of(metaMarker)}));
  second.node.set(PDFName.of('Annots'),doc.context.obj([note]));
  return Buffer.from(await doc.save());
}

async function checkPixels(before:Uint8Array,after:Uint8Array) {
  const rgb=(bytes:Uint8Array)=>sharp(bytes).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
  const [source,copy]=await Promise.all([rgb(before),rgb(after)]);
  if(copy.info.width!==width||copy.info.height!==height||source.info.width!==width||source.info.height!==height)
    throw Error('fixture_size_changed');
  let ink=0,uncovered=0,roleChanged=0,factsChanged=0;
  for(let y=90;y<470;y++)for(let x=45;x<940;x++){
    const p=3*(y*width+x);
    if(y<=160&&x>=180&&x<500&&source.data[p]!<120){
      ink++;
      if(copy.data[p]!==0||copy.data[p+1]!==0||copy.data[p+2]!==0)uncovered++;
    }
    if(copy.data[p]!==source.data[p]){
      if(y<=160&&x<140)roleChanged++;
      if(y>=180)factsChanged++;
    }
  }
  return {hasInk:ink>500,uncovered,roleChanged,factsChanged};
}

async function run(format:'pdf'|'png'|'jpeg'|'chat'){
  const temp=mkdtempSync(join(tmpdir(),'lca-visual-'));
  const input=format==='pdf'?await fixturePdf():format==='chat'?await chat():await sharp(await raster())
    .withMetadata({exif:{IFD0:{ImageDescription:metaMarker}}}).toFormat(format,{quality:99}).toBuffer();
  const hash=digest(input),start=performance.now();
  const review=await prepareVisualReview(input,{format:format==='pdf'?'pdf':'image'});
  const engine=createEngine({mode:'alias',ner:true,customRules:compileCustomRules({...emptyRulesStore(),blacklist:[marker]})});
  try{
    await review.detect(engine,{vaultRoot:temp});
    const detectMs=Math.round(performance.now()-start),pages=review.snapshot().pages;
    const originals:Uint8Array[]=[];
    for(const page of pages){
      originals.push(await review.original(page.index));
      await review.preview(page.index,page.revision);
      review.decision({op:'confirm',page:page.index,revision:page.revision});
    }
    const begin=performance.now();
    const {plan,output}=await review.renderApproved();
    const exportMs=Math.round(performance.now()-begin);
    const path=join(temp,'delivery.'+(format==='pdf'?'pdf':'png'));
    saveReviewApproval(temp,input,output,plan,format);
    writeFileSync(path,output,{flag:'wx'});
    const out=readFileSync(path);
    verifyReviewApproval(temp,input,out,plan,format);
    let cleanHidden=!out.includes(metaMarker),selectableChars=0;
    const pixels=[];
    if(format==='pdf'){
      const doc=await PDFDocument.load(out,{updateMetadata:false}),opened=await openPdf(out);
      try{
        const {metadataFields,xmp,javascript,attachments}=await inspectPdfHidden(out);
        selectableChars=opened.joinedText.trim().length;
        cleanHidden=cleanHidden&&!metadataFields&&!xmp&&!javascript&&!attachments&&opened.pageCount===2&&
          doc.getPages().every(page=>!page.node.has(PDFName.of('Annots')));
        for(const [i,before] of originals.entries()){
          const image=await opened.rasterizePage(i,[],{scale:2,jpegQuality:100,format:'png'});
          pixels.push(await checkPixels(before,image));
        }
      }finally{await opened.destroy();}
    }else{
      const meta=await sharp(out).metadata();
      cleanHidden=cleanHidden&&!meta.exif&&!meta.xmp&&meta.format==='png';
      if(format==='chat'){
        for(const {top,left} of messages){
          const region=(image:Uint8Array)=>sharp(image).extract({top,left,width:width-left,height:480})
            .extend({top:0,bottom:height-480,left:0,right:left,background:'#ffffff'}).png().toBuffer();
          pixels.push(await checkPixels(await region(originals[0]!),await region(out)));
        }
      }else pixels.push(await checkPixels(originals[0]!,out));
    }
    const sourceUnchanged=hash===digest(input);
    const passed=sourceUnchanged&&cleanHidden&&!selectableChars&&pixels.every(p=>p.hasInk&&!p.uncovered&&!p.roleChanged&&!p.factsChanged);
    console.log(JSON.stringify({format,passed,sourceUnchanged,cleanHidden,selectableChars,pixels,
      detectMs,exportMs,boxes:pages.map(p=>p.boxes.length),peakMiB:Math.round(process.resourceUsage().maxRSS/1024)}));
    if(!passed){process.exitCode=1;return;}
    const dir=process.argv.find(a=>a.startsWith('--copies='))?.slice(9);
    if(dir){
      mkdirSync(dir,{recursive:true});
      writeFileSync(join(dir,format==='pdf'?'synthetic.pdf':format+'-copy.png'),out,{flag:'wx'});
    }
  }finally{await review.dispose();await engine.dispose();rmSync(temp,{recursive:true,force:true});}
}

for(const format of ['pdf','png','jpeg','chat'] as const)if(!process.argv.includes('--only')||process.argv.includes(format))await run(format);
