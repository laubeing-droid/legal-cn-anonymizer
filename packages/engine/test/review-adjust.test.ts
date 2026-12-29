import assert from "node:assert/strict";
import { test } from "node:test";
import type { DetectedSpan } from "../src/engine.ts";
import { CodeLedger, ReviewArchive, ReviewSession, createEngine, startReviewServer } from "../src/index.ts";
import { adjustmentWindow } from "../src/review/adjust.ts";
import { signedTextFields, restoreFields } from "../src/review/edition.ts";

function person(start: number, end: number, extra: Partial<DetectedSpan> = {}): DetectedSpan {
  return {
    start,
    end,
    type: "name",
    codeLabel: "姓名",
    track: "replace",
    role: null,
    provenance: "modelConfirmed",
    ...extra,
  };
}

function review(text: string, spans: DetectedSpan[]) {
  const archive = ReviewArchive.loadOrCreate(null, "adjust");
  const ledger = new CodeLedger("adjust");
  const detection = { spans, ner: { available: false, reason: "disabled" } as const };
  const open = () => new ReviewSession({ text, detection, ledger, archive, mode: "alias" });
  return { session: open(), open, archive, ledger };
}

test("a correction affects just one occurrence, invalidates approvals and is one undo", () => {
  const { session: s, open, archive } = review("致苏青。致苏青。", [person(0, 3), person(4, 7)]);
  s.confirmGroup("致苏青", null);
  s.assertReviewComplete();
  const previous = s.spansView()[0]!.code;
  const before = s.archiveRevision();
  s.adjust(0, 1, 3);
  assert.equal(s.archiveRevision(), before + 1);
  assert.equal(archive.eventsView().at(-1)?.detail?.operation, "adjust");
  assert.deepEqual(
    s.pendingConfirmationFrames().map((f) => f.index),
    [0, 1],
  );
  const corrected = s.spansView()[0]!;
  assert.equal(corrected.provenance, "manual");
  assert.notEqual(corrected.code, previous);
  assert.equal(s.spansView()[1]!.code, previous);
  assert.deepEqual(
    s.buildPlan().spans.map((s) => s.start),
    [1, 4],
  );
  assert.deepEqual(s.buildPlan().exemptions, []);
  s.undo();
  assert.equal(s.spansView()[0]!.code, previous);
  assert.throws(() => s.assertReviewComplete(), /review_confirmation_required/);
  s.redo();
  assert.equal(s.spansView()[0]!.code, corrected.code);
  s.confirm(0);
  assert.equal(archive.eventsView().at(-1)?.target?.start, 1);
  s.annotate(0, "fullMask");
  const draft = s.protectionDraft();
  assert.deepEqual(draft.masks, []);
  const fresh = open();
  fresh.recoverProtection(draft);
  assert.equal(fresh.spansView()[0]!.start, 0);
  assert.equal(fresh.spansView()[0]!.action, "code");
  assert.equal(fresh.pendingConfirmationFrames().length, 2);
});

test("both ends of an address can expand without consuming another hit or crossing a row", () => {
  const { session: s } = review("西海青桥路周宁\n南", [
    person(1, 4, { type: "address_label", codeLabel: "住址", track: "mask" }),
    person(5, 7),
  ]);
  s.adjust(0, 0, 5);
  assert.equal(s.spansView()[0]!.surface.length, 5);
  const before = s.archiveRevision();
  for (const [i, start, end] of [
    [0, 0, 6],
    [0, 0, 9],
    [1, 5, 9],
    [0, -1, 3],
    [0, 1, 1],
    [0, 0, 1],
    [0, 1.5, 5],
  ]) {
    assert.throws(() => s.adjust(i, start, end), /review_adjust_invalid/);
  }
  assert.equal(s.archiveRevision(), before);
  s.undo();
  assert.throws(() => s.adjust(0, 0, 4, [{ start: 0, end: 1 }]), /review_adjust_invalid/);
  s.patchAdd({ start: 0, end: 1, type: "name", action: "code" });
  assert.throws(() => s.adjust(0, 0, 4), /review_adjust_invalid/);
  s.drop(2);
  assert.throws(() => s.adjust(0, 0, 4), /review_adjust_invalid/);
});

test("no shortcut for facts, mandatory terms, mixed evidence or a folded logical entity", () => {
  for (const span of [
    person(0, 3, { track: "keep", type: "date" }),
    person(0, 3, { type: "money" }),
    person(0, 3, { ruleId: "blacklist" }),
    person(0, 3, { counselMask: true }),
    person(0, 3, { provenance: "writingPropagation" }),
    person(0, 3, { reason: "keep_rule_conflict" }),
    person(0, 3, { sourceSpans: [{ start: 0, end: 3, type: "date" }] }),
    person(0, 3, { frame: { offset: 0, length: 3, part: 0 } }),
  ]) {
    const { session: s } = review("甲乙丙", [span]);
    const views = s.spansView();
    assert.equal(adjustmentWindow(s.text, views[0]!, views), undefined);
    assert.throws(() => s.adjust(0, 1, 3), /review_adjust_invalid/);
    assert.equal(s.snapshot().canUndo, false);
  }
  const { session: s } = review("甲乙丙", [person(0, 3), person(2, 3)]);
  assert.throws(() => s.adjust(0, 0, 2), /review_adjust_invalid/);
});

test("new range may not split a supplementary character or silently acquire a whitelist entry", () => {
  const { session: s } = review("致𠮷安，𠮷安", [person(0, 4), person(5, 8)]);
  assert.throws(() => s.adjust(0, 2, 4), /review_adjust_invalid/);
  s.exempt(1);
  assert.throws(() => s.adjust(0, 1, 4), /review_adjust_invalid/);
  assert.throws(() => s.adjust(1, 5, 7), /review_adjust_invalid/);
  s.unexempt(1);
  s.adjust(0, 1, 4);
  assert.equal(s.snapshot().groups.length, 1);
  assert.equal(s.spansView()[0]!.code, s.spansView()[1]!.code);
});

test("local server rejects absent approval, stale or missing revision and locator overlap", async () => {
  const { session } = review("甲乙丙丁", [person(1, 4)]);
  const engine = createEngine({ ner: false, mode: "alias" });
  const server = await startReviewServer({
    session,
    engine,
    nonContent: [{ start: 0, end: 1 }],
    outPath: "unused.txt",
  });
  try {
    const revisionId = session.archiveRevision();
    const post = (args: object) =>
      fetch(server.url + "/api/decision", {
        method: "POST",
        headers: { origin: server.url, "x-lca-review": "1", "content-type": "application/json" },
        body: JSON.stringify({ op: "adjust", index: 0, start: 2, end: 4, ...args }),
      });
    for (const args of [{ revisionId }, { accepted: true }, { revisionId, accepted: true, start: 0 }]) {
      const res = await post(args);
      assert.equal(res.status, 422);
      assert.deepEqual(await res.json(), { error: "review_adjust_invalid" });
    }
    assert.equal(session.archiveRevision(), revisionId);
    const accepted = await post({ revisionId, accepted: true });
    assert.equal(accepted.status, 200);
    const stale = await post({ revisionId, accepted: true, end: 3 });
    assert.equal(stale.status, 409);
    assert.equal(session.archiveRevision(), revisionId + 1);
    assert.equal(session.spansView()[0]!.end, 4);
  } finally {
    server.close();
    await server.closed;
    await engine.dispose();
  }
});

test("corrected left edges separate opposing parties in the table, confirmation and signed output", async () => {
  const text = "原告周宁，被告周宁。";
  const { session: s, ledger } = review(text, [person(1, 4), person(6, 9)]);
  s.adjust(0, 2, 4);
  s.adjust(1, 7, 9);
  const [a, b] = s.spansView();
  assert.deepEqual([a!.role, b!.role], ["原告", "被告"]);
  assert.notEqual(a!.code, b!.code);
  assert.deepEqual(s.snapshot().codeTable.filter(r => r.inDocument).map(r => [r.firstOffset,r.inDocument]), [[2,1],[7,1]]);
  s.confirmGroup("周宁", "原告");
  assert.deepEqual(s.pendingConfirmationFrames().map(f => f.index), [1]);
  s.confirmGroup("周宁", "被告");
  s.assertReviewComplete();
  const plan = s.buildPlan();
  const engine = createEngine({ mode: "alias", ledger, ner: false });
  try {
    const result = await engine.scrubText(text, { plan });
    assert.equal(result.text, "原告" + a!.code + "，被告" + b!.code + "。");
    const fields = signedTextFields(text, result.text, plan, ledger);
    assert.equal(fields.length, 2);
    assert.equal(restoreFields(result.text, [fields[0]!]).text, "原告周宁，被告" + b!.code + "。");
    assert.equal(restoreFields(result.text, fields).text, text);
  } finally {
    await engine.dispose();
  }
  s.undo();
  assert.equal(s.spansView()[1]!.role, null);
  s.redo();
  assert.equal(s.spansView()[1]!.code, b!.code);
  s.annotate(0, "fullMask");
  assert.equal(s.snapshot().codeTable.filter(r => r.inDocument).length, 1);
});

test("the live code table counts logical names before export, excluding unused proposals", () => {
  const { session: s } = review("周\n宁，周\n宁", [0,4].flatMap(base => [
    person(base, base+1, { frame: { offset: 0, length: 3, part: 0 } }),
    person(base+2, base+3, { frame: { offset: 2, length: 3, part: 1 } }),
  ]));
  const rows = () => s.snapshot().codeTable.filter(r => r.inDocument).map(r => [r.firstOffset,r.inDocument]);
  assert.deepEqual(rows(), [[0,2]]);
  s.annotate(1, "fullMask");
  assert.deepEqual(rows(), [[4,1]]);
  s.annotate(2, "fullMask");
  assert.deepEqual(rows(), []);
  s.undo();
  assert.deepEqual(rows(), [[4,1]]);
});
