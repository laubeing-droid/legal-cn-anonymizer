// Ticket 39: generated aliases are not new label values. Synthetic material only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createEngine } from "../src/engine.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import { scanSurfaceResiduals } from "../src/verify/verify.ts";

const PERSON = "沈星河";
const PHONE = "13812345678";

test("39-1 representative and address aliases pass the independent rescan without changing facts", async () => {
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    for (const body of [
      `法定代表人：${PERSON}，联系地址：海州市星桥路18号。`,
      `海州市人民法院，法定代表人：${PERSON}。`,
      `海州市星桥医院，法定代表人：${PERSON}。`,
    ]) {
      const result = await engine.scrubText(`${body}金额1200元，合同签订于2024年3月15日。`);
      assert.equal(result.receipt.verify.status, "pass");
      assert.equal(result.receipt.verify.residuals.ruleResidual, 0);
      assert.equal(result.receipt.verify.residuals.ledgerSurfaceResidual, 0);
      assert.equal(result.receipt.verify.gates.integrity, "pass");
      assert.equal(result.receipt.verify.gates.utility, "pass");
      assert.ok(!result.text.includes(PERSON));
      assert.ok(result.text.includes("1200元"));
      assert.ok(result.text.includes("2024年3月15日"));
    }
  } finally {
    await engine.dispose();
  }
});

test("39-2 only a complete ledger-known alias is exempt, not an unknown or extended token", () => {
  const ledger = new CodeLedger();
  const { code } = ledger.allocateFor({ surface: PERSON, splitTag: null }, "法定代表人");
  assert.equal(scanSurfaceResiduals(`法定代表人：${code}。`, ledger).ruleResidual, 0);
  assert.ok(scanSurfaceResiduals("法定代表人：<未知代号A>。", ledger).ruleResidual > 0);
  assert.ok(scanSurfaceResiduals(`法定代表人：${code}另有姓名。`, ledger).ruleResidual > 0);
});

test("39-3 identifiers inside a renamed alias or used as a bare display remain residuals", () => {
  const ledger = new CodeLedger();
  const { code } = ledger.allocateFor({ surface: PERSON, splitTag: null }, "法定代表人");
  ledger.rename(code, `<别名${PHONE}>`);
  assert.ok(scanSurfaceResiduals(`法定代表人：<别名${PHONE}>。`, ledger).ruleResidual > 0);
  ledger.rename(code, PHONE);
  assert.ok(scanSurfaceResiduals(`法定代表人：${PHONE}。`, ledger).ruleResidual > 0);
});

test("39-4 adjacent raw identifiers and original ledger writings still fail", () => {
  const ledger = new CodeLedger();
  const { code } = ledger.allocateFor({ surface: PERSON, splitTag: null }, "法定代表人");
  const result = scanSurfaceResiduals(`法定代表人：${code}，电话${PHONE}，另见${PERSON}。`, ledger);
  assert.ok(result.ruleResidual > 0);
  assert.ok(result.ledgerSurfaceResidual > 0);
});

test("39-5 known historical safe aliases remain recognized after a rename", () => {
  const ledger = new CodeLedger();
  const { code } = ledger.allocateFor({ surface: PERSON, splitTag: null }, "法定代表人");
  ledger.rename(code, "<代表甲>");
  ledger.rename(code, "<代表乙>");
  for (const alias of [code, "<代表甲>", "<代表乙>"]) {
    assert.equal(scanSurfaceResiduals(`法定代表人：${alias}。`, ledger).ruleResidual, 0);
  }
});
