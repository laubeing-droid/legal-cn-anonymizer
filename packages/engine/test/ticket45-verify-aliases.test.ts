// Ticket 45 targeted checks. Synthetic material only — never real case data.
// The independent privacy rescan refused three legal renderings:
//  1. a single-character ledger writing (a leftover frame piece) recurred
//     inside unrelated words, so one common character failed the gate;
//  2. a rule matched the label prefix inside a generated code
//     (<保险公司A> matches org.insurance);
//  3. a rule value ran across the line breaks of a legacy .doc ("\r" is not
//     in the value class's stop set), past the alias that replaced it.
// The native writers' own leftover counter (ticket 38) shares floor 1.
// Run: node --test test/ticket45-verify-aliases.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { CodeLedger, createEngine, scanSurfaceResiduals } from "../src/index.ts";
import { countSurfaceResiduals } from "../src/writeback/text.ts";

test("45-4 · the native writers' leftover counter applies the same single-character floor", () => {
  // a one-character frame piece (a name broken by a line break) recurs inside unrelated words
  const single = [{ start: 0, end: 1, replacement: "<当事人A>", keep: false }];
  assert.equal(countSurfaceResiduals("王与李签订合同。", single, "<当事人A>与李签订合同。王在后。").hits, 0);
  // control: a two-character writing left elsewhere in the input still counts, with its input offsets
  const writing = [{ start: 0, end: 2, replacement: "<当事人B>", keep: false }];
  const leftover = countSurfaceResiduals("林川签订合同。林川收货。", writing, "<当事人B>签订合同。林川收货。");
  assert.equal(leftover.hits, 1);
  assert.deepEqual(leftover.ranges, [{ start: 7, end: 9 }]);
  // control: a kept homograph is not a leftover (ticket 38 semantics unchanged)
  const kept = [{ start: 0, end: 2, replacement: "<当事人C>", keep: false }, { start: 7, end: 9, replacement: "林川", keep: true }];
  assert.equal(countSurfaceResiduals("林川签订合同，林川收货。", kept, "<当事人C>签订合同，林川收货。").hits, 0);
});

test("45-1 · a single-character ledger writing is not a surface residual; a real uncovered writing still is", () => {
  const ledger = new CodeLedger("t45-1");
  const single = ledger.allocateFor({ surface: "王", splitTag: null }, "当事人", "合成45.txt").code;
  const writing = ledger.allocateFor({ surface: "林川", splitTag: null }, "当事人", "合成45.txt").code;
  // 王 recurs inside unrelated words — never a leftover of the one-character frame
  const clean = scanSurfaceResiduals(`${single}与李签订合同。姓氏王常见。`, ledger);
  assert.equal(clean.ledgerSurfaceResidual, 0);
  assert.equal(clean.ruleResidual, 0);
  // control: the two-character writing left uncovered in the output still fires
  const leftover = scanSurfaceResiduals(`${single}收货，${writing}未到，林川在途。`, ledger);
  assert.equal(leftover.ledgerSurfaceResidual, 1);
  assert.deepEqual(leftover.ledgerSurfaceResidualSpans, [{ start: 18, end: 20 }]);
});

test("45-2 · a rule hit inside a generated code is the code's label; the same text outside a code, or inside a renamed display, still fires", () => {
  const ledger = new CodeLedger("t45-2");
  const code = ledger.allocateFor({ surface: "平安保险公司", splitTag: null }, "保险公司", "合成45.txt").code;
  assert.equal(code, "<保险公司A>");
  assert.equal(scanSurfaceResiduals(`${code}承保。`, ledger).ruleResidual, 0);
  // control: rule-shaped text that is not inside a generated code
  assert.ok(scanSurfaceResiduals(`平安保险公司承保。`, ledger).ruleResidual >= 1);
  // control: an author-chosen display keeps the whole-alias rule only
  ledger.rename(code, "<平安保险公司>");
  assert.ok(scanSurfaceResiduals(`<平安保险公司>承保。`, ledger).ruleResidual >= 1);
});

test("45-3 · a legacy .doc line break ends a rule value in the rescan, as a newline does", async () => {
  for (const sep of ["\r", "\x0b"] as const) {
    const text = `法定代表人：林川${sep}被保险人：李禾${sep}职务：赵一`;
    const ledger = new CodeLedger("t45-3");
    const engine = createEngine({ mode: "alias", ledger, ner: false, file: "合成45.doc" });
    try {
      const result = await engine.scrubText(text);
      assert.equal(result.receipt.verify.gates.privacy, "pass", `line break ${JSON.stringify(sep)}`);
      assert.equal(result.receipt.verify.residuals.ruleResidual, 0);
      for (const name of ["林川", "李禾", "赵一"]) assert.ok(!result.text.includes(name), "no piece is left behind");
      assert.ok(result.text.includes(sep), "the line breaks survive");
    } finally {
      await engine.dispose();
    }
  }
});
