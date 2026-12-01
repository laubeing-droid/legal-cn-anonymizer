import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Worker} from 'node:worker_threads';
import {NerWorkerClient} from '../src/ner/client.ts';

test('NER worker exit settles an unanswered request', {timeout:10000}, async()=>{
  const client=new NerWorkerClient();
  const response=client.call({type:'ping'});
  const worker=(client as unknown as {worker:Worker}).worker;
  await worker.terminate();
  const result=await response;
  assert.equal(result.ok,false);
  if(!result.ok) assert.equal(result.code,'ner_inference_failed');
  await client.dispose();
});
