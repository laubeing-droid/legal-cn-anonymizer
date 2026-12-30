import assert from'node:assert/strict';import{test}from'node:test';import{createHash,randomUUID}from'node:crypto';import{mkdirSync,writeFileSync,openSync,writeSync,closeSync,appendFileSync}from'node:fs';import{resolve,join}from'node:path';
import{verifyModelFiles}from'../src/ner/inference.ts';
test('model integrity checks the full bytes across chunk boundaries and rejects corruption/size changes',()=>{
 const dir=resolve(import.meta.dirname,'../../../../施工门禁/ner-chunk-integrity-'+randomUUID());mkdirSync(dir,{recursive:true});
 const data=Buffer.alloc(2*1048576+37,0x67);data[data.length-1]=0x42;
 const path=join(dir,'fixture.bin');writeFileSync(path,data);
 const manifest={files:{'fixture.bin':{bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')}},labels:{id2label:{}}};
 assert.doesNotThrow(()=>verifyModelFiles(dir,manifest));
 const fd=openSync(path,'r+');try{writeSync(fd,Buffer.from([0x22]),0,1,1048576+17);}finally{closeSync(fd);}
 assert.throws(()=>verifyModelFiles(dir,manifest),/model integrity check failed/);
 writeFileSync(path,data);appendFileSync(path,Buffer.from([0]));
 assert.throws(()=>verifyModelFiles(dir,manifest),/model integrity check failed/);
});
