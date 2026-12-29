import {createCanvas,GlobalFonts} from '@napi-rs/canvas';
import {PDFDocument} from '@cantoo/pdf-lib';
import {writeBarcode} from './local-barcode-writer.ts';
import sharp from 'sharp';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {buildSealFixtures} from '../eval/seal-fixtures.ts';
import {buildSignatureFixtures} from '../eval/signature-fixtures.ts';

// Reuse the repository's procedural positive families in a real multi-page
// PDF. These are invented pixels, not photographs or real signatures/seals.
GlobalFonts.registerFromPath(resolve(import.meta.dirname,'../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf'),'SyntheticVisual');
const portrait=createCanvas(480,480),ctx=portrait.getContext('2d'),cx=240,cy=250,fw=95,fh=120;
ctx.fillStyle='#e8e8e8';ctx.fillRect(0,0,480,480);
const gradient=ctx.createRadialGradient(cx-fw*.3,cy-fh*.3,fw*.2,cx,cy,fw*1.3);gradient.addColorStop(0,'#f2c9a0');gradient.addColorStop(1,'#d9a878');
ctx.fillStyle='#2b2b2b';ctx.beginPath();ctx.ellipse(cx,cy-fh*.35,fw*1.18,fh*1.05,0,0,Math.PI*2);ctx.fill();
ctx.fillStyle=gradient;ctx.beginPath();ctx.ellipse(cx,cy,fw,fh,0,0,Math.PI*2);ctx.fill();
ctx.fillStyle='#2b2b2b';ctx.beginPath();ctx.ellipse(cx,cy-fh*.62,fw*1.02,fh*.42,0,Math.PI,0);ctx.fill();
for(const sign of [-1,1]){const x=cx+sign*fw*.32,y=cy-fh*.12;ctx.fillStyle='#f5f5f0';ctx.beginPath();ctx.ellipse(x,y,fw*.16,fh*.09,0,0,Math.PI*2);ctx.fill();ctx.fillStyle='#4a6b4a';ctx.beginPath();ctx.arc(x,y,fw*.085,0,Math.PI*2);ctx.fill();ctx.fillStyle='#111';ctx.beginPath();ctx.arc(x,y,fw*.04,0,Math.PI*2);ctx.fill();}
ctx.strokeStyle='#a05252';ctx.lineWidth=Math.max(2,fw*.04);ctx.beginPath();ctx.moveTo(cx-fw*.24,cy+fh*.4);ctx.quadraticCurveTo(cx,cy+fh*.5,cx+fw*.24,cy+fh*.4);ctx.stroke();
const seal=(await buildSealFixtures()).find(item=>item.name==='p1-baseline')!,signature=buildSignatureFixtures().find(item=>item.name==='p1-baseline')!;
const barcode=await writeBarcode('SYNTHETIC-VISUAL-QR-ABC123',{format:'QRCode',scale:6});if(barcode.error||!barcode.image)throw Error('synthetic_qr_build_failed');
const qr=await sharp({create:{width:600,height:600,channels:3,background:'#fff'}}).composite([{input:Buffer.from(await barcode.image.arrayBuffer()),left:120,top:120}]).png().toBuffer();
const pages=[{kind:'face',image:portrait.toBuffer('image/png')},{kind:'signature',image:signature.png},{kind:'seal',image:seal.png},{kind:'barcode',image:qr}],document=await PDFDocument.create(),sizes:number[][]=[];
for(const page of pages){const meta=await sharp(page.image).metadata(),image=await document.embedPng(page.image),size:[number,number]=[meta.width!/2,meta.height!/2];document.addPage(size).drawImage(image,{x:0,y:0,width:size[0],height:size[1]});sizes.push(size);}
const root=mkdtempSync(resolve('施工门禁/visual-positive-pdf-')),input=join(root,'synthetic.pdf');writeFileSync(input,await document.save());const fixture={syntheticOnly:true,input,pages:pages.map(page=>page.kind),pageSizes:sizes,expectedPositiveKinds:['face','signature','seal','barcode'],qualityQualification:false};writeFileSync(join(root,'fixture.json'),JSON.stringify(fixture,null,2));console.log(JSON.stringify(fixture));
