// Compare the exact same verified signature model, including its scores.
// Model-independent reference regions come from synthetic brush strokes.
import assert from "node:assert/strict";
import { SignatureSession } from "../src/signature/detect.ts";
import { openSignatureWorker } from "../src/review/signature-client.ts";
import { buildSignatureFixtures } from "../eval/signature-fixtures.ts";

const fixtures = buildSignatureFixtures();
const samples = ["p9-two-signatures", "n3-blank", "p1-baseline"].map(
  name => fixtures.find(f => f.name === name)!,
);
const direct = await SignatureSession.create();
const expected = [];
try {
  for (const sample of samples) expected.push((await direct.detect(sample.png)).signatures);
} finally {
  await direct.dispose();
}
const worker = await openSignatureWorker({});
try {
  const responses = await Promise.all(samples.map(sample => worker.detect(sample.png)));
  assert.deepEqual(responses.map(r => r.signatures), expected);
  for (const [i, sample] of samples.entries()) {
    const found = responses[i]!.signatures;
    if (!sample.gt.length) assert.equal(found.length, 0);
    for (const region of sample.gt) {
      const x = (region.x0 + region.x1) / 2, y = (region.y0 + region.y1) / 2;
      assert.ok(found.some(b => b.x0 < x && x < b.x1 && b.y0 < y && y < b.y1));
    }
  }
  await assert.rejects(worker.detect(new Uint8Array([0])), /visual_signature_detection_failed/);
} finally {
  await worker.dispose();
}
await assert.rejects(worker.detect(samples[0]!.png), /visual_signature_worker_closed/);
await assert.rejects(openSignatureWorker({ modelsDir: import.meta.dirname }));
console.log(JSON.stringify({ matched: expected.map(boxes => boxes.length), checks: "passed" }));
