import test from 'node:test';
import assert from 'node:assert/strict';
import { utilityFormatCases } from '../tools/verify-utility-formats.ts';
import { verifyUtilityConservation } from '../src/verify/verify.ts';

test('actual rendering conserves every declared money/date family including additions, multiplicity and DOB exceptions', async () => {
  const { rows } = await utilityFormatCases();
  assert.equal(rows.length, 169);
  assert.deepEqual(new Set(rows.map(row => row.family)), new Set(['money.arabic', 'money.chinese', 'money.en', 'date.cn', 'date.en']));
  for (const row of rows) {
    assert.equal(row.actualUtility, row.expectedUtility, row.id);
    assert.equal(row.integrity, 'pass', row.id);
    const changes = row.expectedUtility === 'fail' ? 1 : 0;
    assert.equal(row.moneyChanges, row.family.startsWith('money') ? changes : 0, row.id);
    assert.equal(row.dateChanges, row.family.startsWith('date') ? changes : 0, row.id);
  }
});

test('pure utility recount detects currency changes without a privacy scan and preserves unchanged facts', () => {
  const before = '价款USD 100，开庭March 3, 2027。';
  assert.deepEqual(verifyUtilityConservation(before, before), { utility: 'pass', moneyInvariantFailures: 0, legalDateInvariantFailures: 0 });
  assert.equal(verifyUtilityConservation(before, before.replace('USD', 'EUR')).utility, 'fail');
});
