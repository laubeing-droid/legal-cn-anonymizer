import{test}from'node:test';import assert from'node:assert/strict';import{readFileSync}from'node:fs';import{join}from'node:path';
import{decodeOffsetSpans}from'../src/ner/inference.ts';import{mergeContinuations}from'../src/ner/continuation.ts';
const gold=JSON.parse(readFileSync(join(import.meta.dirname,'fixtures/ner-orphan-native-reference.json'),'utf8'));
test('observed native orphan I runs retain mandatory review without invented confidence',()=>{
 for(const row of gold.cases){
  const spans=decodeOffsetSpans(row.tokens,row.labels,row.pieceOffsets),reviewed=spans.filter(span=>span.reviewRequired);
  assert.deepEqual(reviewed.map(({label,start,end,reviewRequired})=>({label,start,end,reviewRequired})),row.expectedReview,'actual native frame document '+row.document);
  for(const span of reviewed){assert.equal(span.score,undefined);assert.equal(span.entropy,undefined);}
 }
});
test('continuation propagates mandatory review from either observed fragment',()=>{
 const[first,second]=[...gold.continuationSurface]as string[],text=first+'\n'+second;
 for(const reviewOnFirst of[true,false]){
  const result=mergeContinuations([{start:0,end:first.length,type:'ORG',...(reviewOnFirst?{reviewRequired:true}:{})},{start:first.length+1,end:text.length,type:'ORG',...(!reviewOnFirst?{reviewRequired:true}:{})}],text);
  assert.equal(result.mergedCount,1);assert.equal(result.spans.length,1);assert.equal(result.spans[0].reviewRequired,true);
 }
});
