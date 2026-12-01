import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseCfb,rootStream,writeCfb,type CfbNode} from '../src/writeback/cfb.ts';
import {parseFib,scrubDoc97Buffer} from '../src/writeback/word97.ts';
import {createEngine} from '../src/engine.ts';
import {buildCfbSample,buildDoc97Sample} from '../tools/legacy-samples.ts';

test('CFB v4 reads sectors after the 4096-byte header and rejects missing declared bytes',()=>{
 const data=Buffer.alloc(4109,97),bytes=Buffer.alloc(4096*5),eoc=0xfffffffe;
 bytes.set([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);bytes.writeUInt16LE(4,26);bytes.writeUInt16LE(0xfffe,28);bytes.writeUInt16LE(12,30);bytes.writeUInt16LE(6,32);bytes.writeUInt32LE(1,40);bytes.writeUInt32LE(1,44);bytes.writeUInt32LE(0,48);bytes.writeUInt32LE(4096,56);bytes.writeUInt32LE(eoc,60);bytes.writeUInt32LE(eoc,68);bytes.fill(255,76,512);bytes.writeUInt32LE(3,76);
 for(const [id,name,type,start,size]of [[0,'Root Entry',5,eoc,0],[1,'Data',2,1,data.length]]as const){const at=4096+id*128;bytes.set(Buffer.from(name,'utf16le'),at);bytes.writeUInt16LE(name.length*2+2,at+64);bytes[at+66]=type;bytes[at+67]=1;bytes.writeUInt32LE(0xffffffff,at+68);bytes.writeUInt32LE(0xffffffff,at+72);bytes.writeUInt32LE(id===0?1:0xffffffff,at+76);bytes.writeUInt32LE(start,at+116);bytes.writeUInt32LE(size,at+120);}
 bytes.set(data,8192);bytes.fill(255,16384);for(const [id,next]of [[0,eoc],[1,2],[2,eoc],[3,0xfffffffd]])bytes.writeUInt32LE(next,16384+id*4);
 const parsed=parseCfb(bytes);assert.equal(parsed.version,4);assert.deepEqual(Buffer.from(rootStream(parsed.root,'Data')!),data);
 // Move the FAT before the data to make the final data sector physically last.
 const short=Buffer.from(bytes);short.copy(short,8192,16384,20480);short.copy(short,16384,12288,16384);short.fill(97,12288,16384);short.writeUInt32LE(1,76);short.writeUInt32LE(2,4096+128+116);short.fill(255,8192,12288);for(const [id,next]of [[0,eoc],[1,0xfffffffd],[2,3],[3,eoc]])short.writeUInt32LE(next,8192+id*4);
 const tail=short.subarray(0,16384+13);assert.deepEqual(Buffer.from(rootStream(parseCfb(tail).root,'Data')!),data);assert.throws(()=>parseCfb(tail.subarray(0,-1)),/cfb_sector_short/);
});

test('CFB rejects FREESECT/FATSECT/DIFSECT terminators in regular and mini chains',()=>{
 for(const mini of [false,true])for(const sentinel of [0xffffffff,0xfffffffd,0xfffffffc]){
  const bytes=Buffer.from(buildCfbSample()),fat=512+bytes.readUInt32LE(76)*512;
  const directory=512+bytes.readUInt32LE(48)*512;
  let entry=directory+128;
  while(entry<directory+512){const size=bytes.readUInt32LE(entry+120);if(mini?size>0&&size<4096:size>=4096)break;entry+=128;}
  let sector=bytes.readUInt32LE(entry+116),at=mini?512+bytes.readUInt32LE(60)*512:fat;
  while(bytes.readUInt32LE(at+sector*4)!==0xfffffffe)sector=bytes.readUInt32LE(at+sector*4);
  bytes.writeUInt32LE(sentinel,at+sector*4);
  assert.throws(()=>parseCfb(bytes),mini?/cfb_minichain_unterminated/:/cfb_chain_unterminated/);
 }
});

test('DOC rejects unknown storage, nonempty Data, and unknown table feature without mutating input',async()=>{
 const engine=createEngine({ner:false,mode:'alias'});
 try{
  for(const node of [
   {name:'ObjectPool',kind:'storage',children:[{name:'Payload',kind:'stream',data:Buffer.from('synthetic')}]} as CfbNode,
   {name:'Data',kind:'stream',data:Buffer.from([1])} as CfbNode,
   {name:'UnknownPayload',kind:'stream',data:Buffer.from('synthetic')} as CfbNode,
  ]){
   const cfb=parseCfb(buildDoc97Sample({paragraphs:['合成材料13812345678']}));cfb.root.children!.push(node);const input=writeCfb(cfb.root),before=input.slice();
   await assert.rejects(scrubDoc97Buffer(input,engine),/doc97_(embedded_storage|binary_payload|unknown_stream)_manual_review/);assert.deepEqual(input,before);
  }
  const cfb=parseCfb(buildDoc97Sample({paragraphs:['合成材料13812345678']})),wd=Buffer.from(rootStream(cfb.root,'WordDocument')!),table=rootStream(cfb.root,'0Table')!,fib=parseFib(wd,table.length);
  wd.writeUInt32LE(0,fib.fcLcbOffset+9*8);wd.writeUInt32LE(1,fib.fcLcbOffset+9*8+4);cfb.root.children!.find(n=>n.name==='WordDocument')!.data=wd;
  await assert.rejects(scrubDoc97Buffer(writeCfb(cfb.root),engine),/doc97_table_feature_unsupported:9/);
 }finally{await engine.dispose()}
});

test('DOC removes author/title/custom property streams even when body has no detected surfaces',async()=>{
 const cfb=parseCfb(buildDoc97Sample({paragraphs:['合成材料金额100元。']})),wd=Buffer.from(rootStream(cfb.root,'WordDocument')!),originalTable=rootStream(cfb.root,'0Table')!,fib=parseFib(wd,originalTable.length);
 const values=Array.from({length:18},(_,i)=>i===2?'SyntheticTitle':i===6?'SyntheticAuthor':'');
 const sttb=Buffer.concat([Buffer.from([255,255,18,0,0,0]),...values.flatMap(value=>{const count=Buffer.alloc(2);count.writeUInt16LE(value.length);return[count,Buffer.from(value,'utf16le')];})]);
 const table=Buffer.concat([originalTable,sttb]);wd.writeUInt32LE(originalTable.length,fib.fcLcbOffset+32*8);wd.writeUInt32LE(sttb.length,fib.fcLcbOffset+32*8+4);
 cfb.root.children!.find(n=>n.name==='WordDocument')!.data=wd;cfb.root.children!.find(n=>n.name==='0Table')!.data=table;
 for(const name of ['\u0005SummaryInformation','\u0005DocumentSummaryInformation'])cfb.root.children!.push({name,kind:'stream',data:Buffer.from('SyntheticProperty')});
 const input=writeCfb(cfb.root),before=input.slice(),engine=createEngine({ner:false,mode:'alias'});
 try{const result=await scrubDoc97Buffer(input,engine);assert.equal(result.writeback.changesApplied,0);assert.deepEqual(result.writeback.metadataRemoved,{propertyStreams:2,strings:2,commentInitials:0,bookmarkNames:0});assert.equal(Buffer.from(result.doc).includes(Buffer.from('SyntheticAuthor','utf16le')),false);assert.equal(Buffer.from(result.doc).includes(Buffer.from('SyntheticTitle','utf16le')),false);assert.equal(result.text,'合成材料金额100元。');assert.deepEqual(input,before);assert.equal(parseCfb(result.doc).root.children!.length,2);}finally{await engine.dispose()}
});
