// Signatures below are generated only in an isolated temporary test vault.
// They simulate legacy approvals and never claim a natural person reviewed them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { saveReviewApproval, verifyReviewApproval, verifyTextReviewApproval } from '../src/review/approval.ts';
import { CompatReceiptIdentity } from '../src/compat/receipt-v1.ts';
import { createEngine } from '../src/engine.ts';
import type { VerifyReport } from '../src/verify/verify.ts';

test('actual old wrong-pass reports remain authentic test signatures but fail current text admission', async () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/legacy-utility-approvals.json', import.meta.url), 'utf8'));
  assert.equal(fixture.schema, 'synthetic-old-verifier-reports-not-human-signatures');
  assert.match(fixture.sourceSha256, /^[a-f0-9]{64}$/); assert.equal(fixture.fixtures.length, 3);
  const prefix = join(tmpdir(), 'lca-test-legacy-utility-'), vault = mkdtempSync(prefix), matter = 'synthetic-legacy-test';
  try {
    for (const row of fixture.fixtures) {
      assert.equal(row.syntheticTestOnly, true); assert.equal(row.noHumanReviewClaim, true);
      assert.equal(row.verification.status, 'pass'); assert.equal(row.verification.gates.utility, 'pass');
      saveReviewApproval(vault, row.input, row.output, row.plan, matter, row.verification);
      assert.equal(verifyReviewApproval(vault, row.input, row.output, row.plan, matter).body.verification!.status, 'pass');
      assert.throws(() => verifyTextReviewApproval(vault, row.input, row.output, row.plan, matter), /review_approval_utility_failed/, row.id);
      assert.throws(() => verifyTextReviewApproval(vault, row.input, row.output + '篡改', row.plan, matter), /review_approval_/, row.id);
    }
    const sample = fixture.fixtures[0];
    saveReviewApproval(vault, sample.input, sample.output, sample.plan, 'test-missing-verification');
    assert.ok(verifyReviewApproval(vault, sample.input, sample.output, sample.plan, 'test-missing-verification'));
    assert.throws(() => verifyTextReviewApproval(vault, sample.input, sample.output, sample.plan, 'test-missing-verification'), /review_approval_complete_plan_required/);

    // Deliberately sign a test-only body without the historic plan field.
    const files = readdirSync(join(vault, 'review/approvals')).map(name => join(vault, 'review/approvals', name));
    const path = files.find(file => JSON.parse(readFileSync(file, 'utf8')).body.matterId === 'test-missing-verification')!;
    const body = JSON.parse(readFileSync(path, 'utf8')).body;
    delete body.plan; body.verification = sample.verification; body.syntheticTestOnly = true;
    const identity = CompatReceiptIdentity.ensure(join(vault, 'review/signing'));
    writeFileSync(path, JSON.stringify({ body, signature: identity.sign(body) }));
    assert.ok(verifyReviewApproval(vault, sample.input, sample.output, undefined, 'test-missing-verification'));
    assert.throws(() => verifyTextReviewApproval(vault, sample.input, sample.output, undefined, 'test-missing-verification'), /review_approval_complete_plan_required/);

    const engine = createEngine({ mode: 'full', ner: false });
    try {
      const input = '价款USD 125.25，开庭March 3, 2027。出生日期1991年4月23日。';
      const result = await engine.scrubText(input); assert.equal(result.receipt.verify.status, 'pass');
      assert.ok(!result.text.includes('1991年4月23日'));
      const plan = { spans: result.receipt.spans, ner: result.receipt.ner, syntheticTestOnly: true, reviewerKind: 'automated-regression-fixture' };
      saveReviewApproval(vault, input, result.text, plan, 'test-valid-current-utility', result.receipt.verify as VerifyReport);
      assert.equal(verifyTextReviewApproval(vault, input, result.text, plan, 'test-valid-current-utility').body.verification!.gates.utility, 'pass');
    } finally { await engine.dispose(); }
  } finally {
    assert.ok(resolve(vault).startsWith(resolve(prefix)), 'cleanup stays in the explicitly created test directory');
    rmSync(vault, { recursive: true, force: true });
  }
});
