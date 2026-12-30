import {PDFDocument,PDFName,PDFString} from '@cantoo/pdf-lib';
import {createCanvas,GlobalFonts} from '@napi-rs/canvas';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const root=mkdtempSync(resolve('施工门禁/visual-pdf-fixture-'));
GlobalFonts.registerFromPath(resolve(import.meta.dirname,'../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf'),'SyntheticPdf');
const document=await PDFDocument.create();
for(const [index,width,height] of [[0,1100,600],[1,1280,720]]){
 const canvas=createCanvas(width,height),ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);ctx.fillStyle='#000';ctx.font='48px SyntheticPdf';
 const lines=index===0?['联系电话：13812345678','出生日期：1990年3月7日','签订日期：2024年5月6日','合同金额：100.25元','合成第一页材料']:['联系电话：13987654321','出生日期：1988年4月8日','签订日期：2025年6月7日','合同金额：200.50元','合成第二页材料'];
 for(let i=0;i<lines.length;i++)ctx.fillText(lines[i],70,110+i*100);
 const page=document.addPage([width/2,height/2]),image=await document.embedPng(await canvas.encode('png'));page.drawImage(image,{x:0,y:0,width:width/2,height:height/2});
 page.node.set(PDFName.of('Annots'),document.context.obj([document.context.register(document.context.obj({Type:'Annot',Subtype:'Text',Rect:[10,10,20,20],Contents:PDFString.of('SYNTHETIC_HIDDEN_ANNOTATION')}))]));
}
document.setTitle('SYNTHETIC_HIDDEN_METADATA');await document.attach(new TextEncoder().encode('SYNTHETIC_HIDDEN_ATTACHMENT'),'synthetic.txt',{mimeType:'text/plain'});
const input=join(root,'synthetic.pdf');writeFileSync(input,await document.save());console.log(JSON.stringify({input,pages:2,pageSizes:[[550,300],[640,360]],syntheticOnly:true}));
