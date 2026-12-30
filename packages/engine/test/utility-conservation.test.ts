import test from 'node:test';
import assert from 'node:assert/strict';
import { utilityConservationCases } from '../tools/verify-utility-conservation.ts';

test('actual reviewed rendering rejects added/changed/repeated facts and preserves ordinary aliases and DOB policy', async () => {
  const rows = await utilityConservationCases();
  assert.equal(rows.length, 16);
  for (const row of rows) {
    assert.equal(row.actualUtility, row.expectedUtility, row.id);
    assert.equal(row.integrity, 'pass', row.id);
    assert.equal(row.privacy, 'pass', row.id);
    assert.equal(row.status, row.expectedUtility === 'fail' ? 'blocked' : 'pass', row.id);
    assert.equal(row.moneyChanges, row.changedField === 'money' ? row.expectedChanges : 0, row.id);
    assert.equal(row.dateChanges, row.changedField === 'date' ? row.expectedChanges : 0, row.id);
  }
});
