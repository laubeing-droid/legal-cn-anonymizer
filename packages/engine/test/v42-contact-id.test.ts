// v42 contact/id acceptance test (ticket 2): the merged rules canon must
// produce contact/id numbers strictly above the frozen legacy baseline
// (release-default.json: id=0/3, contact=9/15) over the same frozen dataset
// with the same span-overlap semantics. Synthetic dataset only.

import assert from "node:assert/strict";
import { test } from "node:test";

import { runV42 } from "../tools/v42-contact-id.ts";

test("v42: contact recall strictly above the frozen baseline", () => {
  const result = runV42(false);
  assert.equal(result.contact.groundTruthCount, 15);
  assert.ok(
    result.contact.hitCount > result.contact.baseline.hitCount,
    `contact ${result.contact.hitCount} must exceed baseline ${result.contact.baseline.hitCount}`,
  );
  assert.ok(result.contact.strictlyAboveBaseline);
});

test("v42: id recall strictly above the frozen baseline", () => {
  const result = runV42(false);
  assert.equal(result.id.groundTruthCount, 3);
  assert.ok(
    result.id.hitCount > result.id.baseline.hitCount,
    `id ${result.id.hitCount} must exceed baseline ${result.id.baseline.hitCount}`,
  );
  assert.ok(result.id.strictlyAboveBaseline);
});

test("v42: honest masking proxy stays within the 5% utility gate", () => {
  const result = runV42(false);
  assert.ok(
    result.falsePositiveRate.value <= 0.05,
    `FPR ${result.falsePositiveRate.value}`,
  );
  assert.equal(result.pass, true);
});
