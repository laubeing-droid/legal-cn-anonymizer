import{test}from'node:test';import assert from'node:assert/strict';import{readFileSync}from'node:fs';import{join}from'node:path';
import{BertWordPieceTokenizer}from'../src/ner/tokenizer.ts';
test('shipped BERT WordPiece preprocessing matches independent Python reference including controls and special tokens',()=>{
 const tokenizer=new BertWordPieceTokenizer(join(import.meta.dirname,'../../../models/ner-cn-v3/vocab.txt'));
 const gold=JSON.parse(readFileSync(join(import.meta.dirname,'fixtures/primary-tokenizer-reference.json'),'utf8'));
 for(let i=0;i<gold.cases.length;i++){
  const row=gold.cases[i],actual=tokenizer.encode(row.text,4096);
  assert.deepEqual(actual.inputIds,row.inputIds,'input IDs case '+i);
  assert.deepEqual(actual.attentionMask,row.attentionMask,'attention case '+i);
  assert.deepEqual(actual.tokenTypeIds,row.tokenTypeIds,'segments case '+i);
  assert.deepEqual(actual.pieceOffsets,row.fastOffsets,'UTF16 offsets case '+i);
 }
});
