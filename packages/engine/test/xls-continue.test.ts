import test from'node:test';import assert from'node:assert/strict';import{parseBiffGlobals,scrubXls97Buffer}from'../src/writeback/xls97.ts';import{parseCfb,rootStream,writeCfb}from'../src/writeback/cfb.ts';import{buildXls97Sample}from'../tools/legacy-samples.ts';import{createEngine}from'../src/engine.ts';
function rec(id:number,body:Uint8Array){const b=Buffer.alloc(body.length+4);b.writeUInt16LE(id,0);b.writeUInt16LE(body.length,2);b.set(body,4);return b}
function counts(n:number){const b=Buffer.alloc(8);b.writeUInt32LE(n,0);b.writeUInt32LE(n,4);return b}
function globals(parts:Uint8Array[]){const bof=Buffer.alloc(16);bof.writeUInt16LE(0x600,0);bof.writeUInt16LE(5,2);return Buffer.concat([rec(0x809,bof),...parts.map((part,i)=>rec(i===0?0xfc:0x3c,part)),rec(0xa,new Uint8Array())])}
function splitAsciiSst(text:string){const head=Buffer.alloc(3);head.writeUInt16LE(text.length,0);const payload=Buffer.concat([counts(1),head,Buffer.from(text,'latin1')]);const pieces=[payload.subarray(0,8224)];for(let p=8224;p<payload.length;){const n=Math.min(8223,payload.length-p);pieces.push(Buffer.concat([Buffer.from([0]),payload.subarray(p,p+n)]));p+=n}return pieces}
function workbook(text:string){const cfb=parseCfb(buildXls97Sample([{name:'Synthetic',cells:[{row:0,col:0,kind:'labelsst',value:'placeholder'},{row:1,col:0,kind:'number',value:123.45}]}]));const original=Buffer.from(rootStream(cfb.root,'Workbook')!);const replacement=Buffer.concat(splitAsciiSst(text).map((part,i)=>rec(i===0?0xfc:0x3c,part)));const chunks:Buffer[]=[];let delta=0;for(let p=0;p<original.length;){const id=original.readUInt16LE(p),length=original.readUInt16LE(p+2),part=Buffer.from(original.subarray(p,p+4+length));if(id===0xfc){chunks.push(replacement);delta=replacement.length-part.length}else chunks.push(part);p+=4+length}for(const part of chunks){if(part.readUInt16LE(0)===0x85)part.writeUInt32LE(part.readUInt32LE(4)+delta,4)}const stream=Buffer.concat(chunks);return writeCfb({...cfb.root,children:cfb.root.children!.map(node=>node.name==='Workbook'?{...node,data:stream}:node)})}

test('BIFF8 SST reads compression changes and raw rich/extended tails over CONTINUE',()=>{
 const head=Buffer.alloc(3);head.writeUInt16LE(6,0);const mixed=globals([Buffer.concat([counts(1),head,Buffer.from('AB')]),Buffer.concat([Buffer.from([1]),Buffer.from('中文','utf16le')]),Buffer.from([0,67,68])]);assert.equal(parseBiffGlobals(mixed).sst!.strings[0].text,'AB中文CD');
 const richHead=Buffer.alloc(9);richHead.writeUInt16LE(2,0);richHead[2]=12;richHead.writeUInt16LE(1,3);richHead.writeUInt32LE(4,5);const rich=globals([Buffer.concat([counts(1),richHead,Buffer.from('AB'),Buffer.from([0,0])]),Buffer.from([1,0,9,8,7,6])]);const value=parseBiffGlobals(rich).sst!.strings[0];assert.equal(value.text,'AB');assert.equal(value.rich,true);assert.equal(value.ext,true);
 const broken=globals([Buffer.concat([counts(1),head,Buffer.from('AB')]),Buffer.from([1,0x2d])]);assert.throws(()=>parseBiffGlobals(broken),/utf16_boundary/);
});

test('BIFF8 SST rewrites 8224 boundary and multiple continuations with alias restore and valid sheet offsets',async()=>{
 const engine=createEngine({ner:false,mode:'alias'});
 try{
  for(const totalBody of [8223,8224,8225,25000]){
   const text='A'.repeat(totalBody-11-12)+' 13812345678',input=workbook(text),original=Uint8Array.from(input),result=await scrubXls97Buffer(input,engine),stream=Buffer.from(rootStream(parseCfb(result.xls).root,'Workbook')!);assert.deepEqual(input,original);assert.equal(result.writeback.residualHits,0);assert.equal(result.ledger.restore(result.text).text,text);assert.ok(!result.text.includes('13812345678'));
   const g=parseBiffGlobals(stream);assert.equal(stream.readUInt16LE(g.sheets[0].plyPos),0x809);assert.ok(g.sst!.continueIndexes.length>=1);for(let p=0;p<stream.length;){const length=stream.readUInt16LE(p+2);assert.ok(length<=8224);p+=4+length}
  }
 }finally{await engine.dispose()}
});

test('BIFF8 rich SST is rewritten with font run positions rather than passed through leaking',async()=>{
 const engine=createEngine({ner:false,mode:'alias'});
 try{const source=buildXls97Sample([{name:'Synthetic',cells:[{row:0,col:0,kind:'labelsst',value:'联系13812345678'}]}],{richStringIndexes:[0]});const result=await scrubXls97Buffer(source,engine);assert.equal(result.writeback.richStringsLeft,0);assert.equal(result.writeback.richStringsRewritten,1);assert.equal(result.writeback.residualHits,0);assert.equal(result.ledger.restore(result.text).text,'联系13812345678');}finally{await engine.dispose()}
});

test('BIFF8 blank mode merges equal rebuilt SST entries and remaps all sheet references',async()=>{
 const input=buildXls97Sample([{name:'One',cells:[{row:0,col:0,kind:'labelsst',value:'13812345678'}]},{name:'Two',cells:[{row:0,col:0,kind:'labelsst',value:'13912345678'}]}]);const engine=createEngine({ner:false,mode:'blank'});
 try{const result=await scrubXls97Buffer(input,engine),stream=rootStream(parseCfb(result.xls).root,'Workbook')!,g=parseBiffGlobals(stream);assert.equal(g.sst!.strings.length,1);assert.equal(g.sst!.strings[0].text,'');assert.equal(result.writeback.residualHits,0);assert.ok(!result.text.includes('13812345678')&&!result.text.includes('13912345678'));assert.equal(result.writeback.sheets,2)}finally{await engine.dispose()}
});
