import assert from 'node:assert/strict';
import {test} from 'node:test';
import {inflateSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import fontkit from '@cantoo/fontkit';
import {PDFDocument,PDFDict,PDFArray,PDFName,PDFRawStream,PDFString,StandardFonts,type PDFObject} from '@cantoo/pdf-lib';
import {cleanPdfHiddenInfo,inspectPdfHidden} from '../src/writeback/pdf.ts';
import {openPdf} from '../src/writeback/pdf-read.ts';
import {MASTER_FONT_PATH} from '../eval/font-channel.ts';

const N=PDFName.of;
const secrets=['SyntheticAttachmentIdentity','SyntheticOrphanIdentity','SyntheticJavaScriptIdentity','SyntheticNestedScriptIdentity','SyntheticXmpIdentity','SyntheticAnnotationIdentity'];
function decodedObjects(doc:PDFDocument):string {
 const parts:string[]=[],pending=doc.context.enumerateIndirectObjects().map(([,obj])=>obj),seen=new Set<PDFObject>();
 while(pending.length){const object=pending.pop()!;if(seen.has(object))continue;seen.add(object);
  if(object instanceof PDFRawStream){let bytes=Buffer.from(object.getContents());if(object.dict.get(N('Filter'))?.toString()==='/FlateDecode')bytes=inflateSync(bytes);parts.push(bytes.toString('utf8'));pending.push(object.dict);}
  else if(object instanceof PDFDict)pending.push(...object.entries().map(([,v])=>v));
  else if(object instanceof PDFArray)pending.push(...object.asArray());
  else if('decodeText' in object&&typeof object.decodeText==='function')parts.push(object.decodeText());
 }return parts.join('\n');
}

test('PDF hidden clean removes actual orphan/AF/annotation/nested-JS/XMP bytes and preserves pages/fonts/form/bookmark/link',async()=>{
 const doc=await PDFDocument.create();doc.registerFontkit(fontkit);const font=await doc.embedFont(StandardFonts.Helvetica),cjk=await doc.embedFont(readFileSync(MASTER_FONT_PATH),{subset:true}),page1=doc.addPage([500,400]),page2=doc.addPage([500,400]);
 page1.drawText('Synthetic public body amount 100',{x:20,y:330,font,size:18});page2.drawText('合成中文第二页。金额100元。日期2026年12月1日。',{x:20,y:330,font:cjk,size:16});
 const field=doc.getForm().createTextField('SyntheticPublicField');field.setText('Public form 100');field.addToPage(page1,{x:20,y:240,width:150,height:25});
 doc.setAuthor('SyntheticPrivateAuthor');doc.setTitle('SyntheticPrivateTitle');await doc.attach(Buffer.from(secrets[0]!),'synthetic-secret.txt');doc.addJavaScript('synthetic-script',`void("${secrets[2]}")`);await doc.flush();
 const context=doc.context,names=doc.catalog.lookup(N('Names'),PDFDict),fileNames=names.lookup(N('EmbeddedFiles'),PDFDict).lookup(N('Names'),PDFArray),fileRef=fileNames.get(1);
 const annotation=context.register(context.obj({Type:'Annot',Subtype:context.register(N('FileAttachment')),Rect:[450,20,470,40],FS:fileRef,Contents:PDFString.of(secrets[5]!)}));page1.node.addAnnot(annotation);page1.node.set(N('AF'),context.obj([fileRef]));
 const publicAction=context.register(context.obj({S:'GoTo',D:[page2.ref,'Fit']}));doc.catalog.set(N('OpenAction'),publicAction);
 const script=context.register(context.obj({S:context.register(N('JavaScript')),JS:PDFString.of(`void("${secrets[3]}")`)}));page1.node.set(N('AA'),context.obj({O:script,C:publicAction}));
 const link=context.register(context.obj({Type:'Annot',Subtype:'Link',Rect:[20,310,200,335],A:publicAction}));page1.node.addAnnot(link);
 const outlineRef=context.nextRef(),itemRef=context.nextRef();context.assign(outlineRef,context.obj({Type:'Outlines',First:itemRef,Last:itemRef,Count:1}));context.assign(itemRef,context.obj({Title:PDFString.of('Synthetic public bookmark'),Parent:outlineRef,Dest:[page2.ref,'Fit']}));doc.catalog.set(N('Outlines'),outlineRef);
 page1.node.set(N('Metadata'),context.register(context.flateStream(`<xmp>${secrets[4]}</xmp>`,{Type:'Metadata',Subtype:'XML'})));
 context.register(context.flateStream(secrets[1]!,{Type:'EmbeddedFile'}));
 const base=await doc.save({useObjectStreams:true}),revision=await PDFDocument.load(base,{forIncrementalUpdate:true,updateMetadata:false});revision.setSubject('Synthetic incremental revision');
 const source=await revision.save({useObjectStreams:false}),original=source.slice(),before=await PDFDocument.load(source,{updateMetadata:false});assert.ok(Buffer.from(source.subarray(0,base.length)).equals(Buffer.from(base)),'fixture actually carries an original incremental revision');
 for(const secret of secrets)assert.ok(decodedObjects(before).includes(secret),'seeded private content exists in actual objects');
 const hidden=await inspectPdfHidden(source);assert.equal(hidden.attachments,2);assert.equal(hidden.javascript,2);assert.equal(hidden.xmp,true);
 const cleaned=await cleanPdfHiddenInfo(source),after=await PDFDocument.load(cleaned.pdf,{updateMetadata:false});
 assert.equal(Buffer.from(cleaned.pdf.subarray(0,base.length)).equals(Buffer.from(base)),false,'prior PDF revision is absent');
 for(const[,object]of before.context.enumerateIndirectObjects())if(object instanceof PDFRawStream){let raw=Buffer.from(object.getContents()),decoded=raw;if(object.dict.get(N('Filter'))?.toString()==='/FlateDecode')decoded=inflateSync(raw);if(secrets.some(secret=>decoded.includes(Buffer.from(secret))))assert.equal(Buffer.from(cleaned.pdf).includes(raw),false,'original private compressed stream bytes absent even outside the final xref');}
 assert.deepEqual(source,original);assert.equal(cleaned.removed.attachments,2);assert.equal(cleaned.removed.javascript,2);assert.equal(cleaned.removed.xmp,true);assert.deepEqual(await inspectPdfHidden(cleaned.pdf),{metadataFields:0,xmp:false,attachments:0,javascript:0});
 const actual=decodedObjects(after);for(const secret of [...secrets,'SyntheticPrivateAuthor','SyntheticPrivateTitle'])assert.equal(actual.includes(secret),false,'private content absent from all actual decoded objects');
 assert.equal(after.getPageCount(),2);assert.equal(after.getForm().getTextField('SyntheticPublicField').getText(),'Public form 100');
 assert.equal(after.catalog.get(N('Outlines'))?.toString(),before.catalog.get(N('Outlines'))?.toString());assert.equal(after.catalog.get(N('OpenAction'))?.toString(),before.catalog.get(N('OpenAction'))?.toString());
 const annotations=after.getPage(0).node.Annots()!;assert.equal(annotations.size(),2);assert.equal(annotations.asArray().some(ref=>after.context.lookup(ref,PDFDict).get(N('Subtype'))?.toString()==='/FileAttachment'),false);
 assert.equal(after.context.lookup(link,PDFDict).get(N('A'))?.toString(),publicAction.toString());
 for(let i=0;i<2;i++){const oldPage=before.getPage(i),newPage=after.getPage(i);assert.deepEqual(newPage.getSize(),oldPage.getSize());assert.equal(newPage.node.get(N('Resources'))?.toString(),oldPage.node.get(N('Resources'))?.toString());assert.equal(newPage.node.get(N('Contents'))?.toString(),oldPage.node.get(N('Contents'))?.toString());}
 const sourceView=await openPdf(source),outputView=await openPdf(cleaned.pdf);
 try{assert.equal(outputView.joinedText,sourceView.joinedText);const options={scale:1,jpegQuality:90};assert.deepEqual(await outputView.rasterizePage(1,[],options),await sourceView.rasterizePage(1,[],options),'unchanged second page raster is byte-identical');}finally{await sourceView.destroy();await outputView.destroy()}
});

test('PDF hidden clean refuses still-reachable unhandled embedded-file references',async()=>{
 const doc=await PDFDocument.create();doc.addPage().drawText('Synthetic public page');const payload=doc.context.register(doc.context.flateStream('SyntheticUnhandledPayload',{Type:'EmbeddedFile'}));doc.catalog.set(N('UnknownPayloadReference'),payload);
 await assert.rejects(cleanPdfHiddenInfo(await doc.save({useObjectStreams:false})),/pdf_hidden_clean_embedded_payload_remaining/);
});

test('PDF hidden clean fails closed on actually encrypted PDF input',async()=>{
 const doc=await PDFDocument.create();doc.addPage().drawText('Synthetic encrypted material');doc.encrypt({userPassword:'synthetic-user-password',ownerPassword:'synthetic-owner-password'});
 await assert.rejects(cleanPdfHiddenInfo(await doc.save({useObjectStreams:false})),/pdf_hidden_clean_encrypted_manual_review/);
});
