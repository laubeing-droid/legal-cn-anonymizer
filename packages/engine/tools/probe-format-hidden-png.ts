import JSZip from 'jszip';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createEngine} from '../src/engine.ts';
import {CodeLedger} from '../src/ledger/ledger.ts';
import {prepareDocumentReview} from '../src/review/document.ts';
import {imagePartFixture} from './probe-format-image-parts.ts';

const root=resolve(process.argv[2]??'施工门禁/prod-format-unmarked-before');mkdirSync(root,{recursive:true});
const engine=createEngine({mode:'full',ner:false});const rows=[];
try {
 for(const format of ['docx','xlsx'] as const) {
  const zip=await JSZip.loadAsync(await imagePartFixture(format,'relocated'));
  const relPath=format==='docx'?'word/_rels/document.xml.rels':'xl/worksheets/_rels/sheet1.xml.rels';
  zip.file(relPath,(await zip.file(relPath)!.async('string')).replace('/relationships/image','/relationships/syntheticUnclassified'));
  zip.file('[Content_Types].xml',(await zip.file('[Content_Types].xml')!.async('string')).replace('image/png','application/octet-stream'));
  const input=await zip.generateAsync({type:'nodebuffer'}),before=Buffer.from(input);
  writeFileSync(resolve(root,`unmarked.${format}`),input);
  try {
   const prepared=await prepareDocumentReview(input,engine,new CodeLedger('synthetic-unmarked'),format);
   const output=await prepared.render({spans:[],ner:{available:false,reason:'disabled'}});
   const result=await JSZip.loadAsync(output.bytes),part=format==='docx'?'word/photo.png':'xl/photo.png';
   const original=await zip.file(part)!.async('nodebuffer'),preserved=await result.file(part)?.async('nodebuffer');
   rows.push({format,result:'accepted',inputUnchanged:input.equals(before),pngHeader:original.subarray(0,8).toString('hex'),imagePreserved:preserved?.equals(original)??false});
  } catch(error) {rows.push({format,result:error instanceof Error?error.message:'unknown',inputUnchanged:input.equals(before)});}
 }
} finally {await engine.dispose();}
writeFileSync(resolve(root,'results.json'),JSON.stringify(rows,null,2)+'\n');console.log(JSON.stringify(rows,null,2));
