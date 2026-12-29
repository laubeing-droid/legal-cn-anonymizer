import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStudioDraft } from '../src/review/draft.ts';
import { VisualDraft } from '../src/review/visual-draft.ts';
import type { VisualBox } from '../src/review/visual.ts';

const input = 'a'.repeat(64);
const edition = 'b'.repeat(64);
const rect = { x: 10, y: 15, width: 28, height: 11, shape: 'rect' as const };
const manual: VisualBox = { ...rect, id: 1, kind: 'manual', decision: 'mask' };
const page = { digest: 'c'.repeat(64), width: 180, height: 90, boxes: [manual] };

test('visual recovery keeps only positive manual additions, tied to edition, input, page and raster', t => {
  const root = mkdtempSync(join(tmpdir(), 'lca-visual-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = randomUUID();
  const store = openStudioDraft(root, id, edition, 'visual')!;
  const first = new VisualDraft(store, input, 2);
  first.save(1, { ...page, boxes: [
    manual,
    { ...manual, id: 2, kind: 'ocr', decision: 'mask' },
    { ...manual, id: 3, kind: 'face', decision: 'keep' },
    { ...manual, id: 4, decision: 'keep' },
  ]});
  assert.equal(first.status().saved, true);
  assert.equal(new VisualDraft(openStudioDraft(root, id, 'd'.repeat(64), 'visual')!, input, 2).status().invalid, true);
  assert.equal(new VisualDraft(store, edition, 2).status().invalid, true);
  assert.equal(new VisualDraft(store, input, 1).status().invalid, true);
  const changed = new VisualDraft(store, input, 2);
  assert.deepEqual(changed.restore(1, { ...page, digest: 'e'.repeat(64) }), []);
  assert.deepEqual(changed.status().skipped, [2]);
  assert.deepEqual(new VisualDraft(store, input, 2).restore(1, { ...page, height: 100 }), []);
  const early = new VisualDraft(store, input, 2);
  assert.deepEqual(early.restore(0, page), []); // Two identical PDF pages must stay distinct.
  early.save(0, { ...page, boxes: [{ ...manual, x: 40 }] }); // Page 2 still loading.
  const resumed = new VisualDraft(store, input, 2);
  assert.deepEqual(resumed.restore(0, page), [{ ...rect, x: 40 }]);
  assert.deepEqual(resumed.restore(1, page), [rect]);
  assert.equal(resumed.status().restored, 2);
  resumed.save(0, { ...page, boxes: [] });
  assert.deepEqual(new VisualDraft(store, input, 2).restore(0, page), []);
});

test('invalid or unwritable drafts never silently authorize a decision, next edit retries', () => {
  let failed = true;
  let data: any;
  const store = {
    load: () => structuredClone(data),
    clear: () => { data = undefined; },
    save: (value: unknown) => { if (failed) throw Error('write'); data = structuredClone(value); },
  };
  const first = new VisualDraft(store, input, 1);
  first.save(0, page);
  assert.equal(first.status().writeFailed, true);
  failed = false;
  first.save(0, page);
  assert.equal(first.status().writeFailed, false);
  for (const extra of [{ decision: 'keep' }, { width: 0 }, { x: -1 }, { y: 91 }, { shape: 'ellipse' }]) {
    data.pages[0].boxes[0] = { ...rect, ...extra };
    const restored = new VisualDraft(store, input, 1);
    assert.equal(restored.status().invalid, true);
    assert.deepEqual(restored.restore(0, page), []);
  }
});
