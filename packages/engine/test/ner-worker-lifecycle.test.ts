import assert from 'node:assert/strict';
import {copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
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

test("a warm desktop session verifies the next material and never reuses the first one's batches", async () => {
  const root = mkdtempSync(join(tmpdir(), "lca-warm-"));
  const client = new NerWorkerClient();
  const source = join(import.meta.dirname, "../../../models/ner-cn-v3");
  const infer = () => client.call({ type:"infer", text:"申请人提交资料。", verifySource:true, modelDir:root });
  try {
    const { files } = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"));
    for (const file of ["manifest.json", ...Object.keys(files)])
      copyFileSync(join(source, file), join(root, file));
    for (let i = 0; i < 2; i++) {
      const reply = await infer();
      assert.ok(reply.ok && reply.type === "spans");
      assert.ok(reply.meta.pass1.batches > 0);
      assert.equal(reply.meta.reusedBatches ?? 0, 0);
    }
    writeFileSync(join(root, "vocab.txt"), "");
    const refused = await infer();
    assert.ok(!refused.ok && refused.code === "model_unavailable");
    copyFileSync(join(source, "vocab.txt"), join(root, "vocab.txt"));
    assert.ok((await infer()).ok);
  } finally {
    await client.dispose();
    rmSync(root, {recursive:true,force:true});
  }
});
