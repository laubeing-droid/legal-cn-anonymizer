import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createSemanticVerifier } from '../src/verify/semantic.ts';
import { allOccurrences, loadDataset } from '../eval/ruler.ts';
const workspace=resolve(import.meta.dirname,'../../../..');
const golden=JSON.parse(readFileSync(resolve(workspace,'施工门禁/prod-gliner-golden.json'),'utf8')) as Array<{text:string;inputs:Record<string,{dims:number[];data:unknown[]}>;outputShape:number[];logits:number[]}>;
const verifier=await createSemanticVerifier(resolve(workspace,'legal-cn-anonymizer/models/ner/gliner-medium-v21-onnx'));
const rows=[];
try {
 for(let index=0;index<golden.length;index++){
  const item=golden[index];const words=[...item.text.matchAll(/\p{Script=Han}|[A-Za-z0-9_]+|[^\s]/gu)].map(m=>m[0]);
  const output=await verifier.infer(words);
  for(const [name,expected] of Object.entries(item.inputs)){
   const actual=output.feeds[name as keyof typeof output.feeds];
   assert.deepEqual(actual.dims,expected.dims,`case${index} ${name} dims`);
   assert.deepEqual(Array.from(actual.data as BigInt64Array|Uint8Array,Number),expected.data.flat(3).map(Number),`case${index} ${name} values`);
  }
  assert.deepEqual(output.logits.dims,item.outputShape);
  const data=output.logits.data as Float32Array;
  let maxDelta=0;for(let i=0;i<data.length;i++)maxDelta=Math.max(maxDelta,Math.abs(data[i]-item.logits[i]));
  assert.ok(maxDelta<0.001,`case${index} logit max delta ${maxDelta}`);
  const scan=await verifier.scan(item.text);assert.equal(scan.qualified,false);rows.push({case:index,tensorInputsMatched:6,logitElements:data.length,maxDelta,...scan});
 }
 const unicode=await verifier.scan('🧾被告赵明哲住在福建省厦门市。');assert.equal(unicode.qualified,false);assert.ok(unicode.spans.every(span=>span.start>=2));
 console.log(JSON.stringify({runtime:'node26+onnxruntimeCPU',actualModel:true,available:true,qualified:false,cases:rows,unicodeOffsetsChecked:true},null,2));
 writeFileSync(resolve(workspace,'施工门禁/prod-gliner-ts-results.json'),JSON.stringify(rows,null,2));
 if(process.argv.includes('--quality')) {
  const dataset=loadDataset(resolve(workspace,'legal-cn-anonymizer/eval/fixtures/v42-synthetic.jsonl'));
  const totals:Record<string,{gold:number;overlap:number;fullyCovered:number;exact:number}>={};let falsePositiveChars=0,nonsensitiveChars=0;
  const latencies:number[]=[];
  for(const doc of dataset.docs){
   const start=performance.now();const result=await verifier.scan(doc.text);latencies.push(performance.now()-start);
   const sensitive=new Uint8Array(doc.text.length),predicted=new Uint8Array(doc.text.length);
   for(const entity of doc.entities){
    if(!['person','org','location'].includes(entity.category))continue;
    const type=entity.category==='location'?'address':entity.category;
    const total=totals[entity.category]??={gold:0,overlap:0,fullyCovered:0,exact:0};
    for(const [a,b] of allOccurrences(doc.text,entity.surface)){
     total.gold++;sensitive.fill(1,a,b);const matching=result.spans.filter(span=>span.type===type);
     if(matching.some(span=>span.start<b&&a<span.end))total.overlap++;
     const covered=new Uint8Array(b-a);for(const span of matching)for(let i=Math.max(a,span.start);i<Math.min(b,span.end);i++)covered[i-a]=1;
     if(covered.every(Boolean))total.fullyCovered++;
     if(matching.some(span=>span.start===a&&span.end===b))total.exact++;
    }
   }
   for(const span of result.spans)predicted.fill(1,span.start,span.end);
   for(let i=0;i<doc.text.length;i++)if(!sensitive[i]){nonsensitiveChars++;if(predicted[i])falsePositiveChars++;}
  }
  latencies.sort((a,b)=>a-b);
  const quality={available:true,qualified:false,status:'DIAGNOSTIC_NOT_QUALIFICATION',modelId:verifier.modelId,sourceSha256:verifier.sourceSha256,datasetRevision:dataset.revision,documents:dataset.docs.length,perCategory:totals,falsePositiveChars,nonsensitiveChars,falsePositiveRate:falsePositiveChars/nonsensitiveChars,p95Ms:latencies[Math.ceil(latencies.length*.95)-1],reasons:['Frozen benchmark is diagnostic, not an independent held-out qualification set.','Incomplete Chinese entity coverage and false positives prevent automatic delivery qualification.']};
  writeFileSync(resolve(workspace,'施工门禁/prod-gliner-quality.json'),JSON.stringify(quality,null,2));console.log(JSON.stringify(quality,null,2));
 }
}finally{await verifier.dispose();}
