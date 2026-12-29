import { test } from "node:test";
import assert from "node:assert/strict";
import { loadCanon } from "../src/rules/canon.ts";
import { scanCanon } from "../src/rules/engine.ts";
import { arbitratePrioritySpans, ruleSignal } from "../src/priority.ts";

const canon = loadCanon();
function fields(text: string) {
  const hits = scanCanon(text, canon, { retainOverlaps: true });
  return arbitratePrioritySpans(hits.map(h => ({
    ...h, signal: ruleSignal(h), provenance: "ruleOverride" as const,
  })), true).filter(h => h.track !== "keep");
}

test("pasted contacts: the mailbox display name is independent of the email and preceding role", () => {
  const display = "Zula Qimaret";
  const mailbox = "test-contact@example.invalid";
  const text = "副本发给“" + display + " <" + mailbox + ">”。";
  const hits = fields(text);
  assert.ok(hits.some(h => h.type === "name" && text.slice(h.start,h.end) === display));
  assert.ok(hits.some(h => h.type === "email" && text.slice(h.start,h.end) === mailbox));
  assert.ok(!fields("服务条款：Party Agreement <legal@example.invalid>").some(h => h.type === "name"));
});

test("grouped contacts and accounts stay in their own fields across narrow spaces and CRLF", () => {
  for (const [label, value, kind] of [
    ["短信通知号码　", "１３８\u202f００００\u202f００００", "phone"],
    ["接收号码：", "137\u202f0000\u202f0000", "phone"],
    ["账　号：", "4567 0000 0000\r\n1234 567", "bank_account"],
    ["银行账号 ", "0000 1111 2222 3333", "bank_account"],
  ] as const) {
    const text = label + value + "\n2026年4月1日支付 4000 元。";
    const hits = fields(text);
    assert.ok(hits.some(h => h.type === kind && h.start === label.length && h.end === label.length + value.length));
    assert.ok(!hits.some(h => h.end > label.length + value.length));
  }
  for (const text of ["附件：2345 6789 0000", "账号：2345 6789\n2026年8月", "账号：2345 6789\n9000 元",
    "联系号码：139 0000 0000元", "账号：0000 1111\t2222 3333"]) {
    assert.ok(!fields(text).some(h => h.type === "bank_account" || h.type === "phone"));
  }
});

test("a standalone number in a message stays distinct from amounts and adjoining fields", () => {
  for (const number of ["137 0000 0000", "１３７　００００　００００", "137\u200b0000\u200b0000"]) {
    const text = "还是" + number + "。另付 520 元。";
    const matches = fields(text).filter(h => h.type === "phone");
    assert.deepEqual(matches.map(m => text.slice(m.start, m.end)), [number]);
  }
  assert.ok(fields("改拨137 0000 0000，2026年生效").some(h => h.type === "phone"));
  for (const text of ["总计 137 0000 0000", "案号：137 0000 0000", "预付137 0000 0000.50元",
    "编号 137 0000 0000", "137\t0000\t0000", "137 0000\n0000", "137 0000 0000 万元",
    "137 0000 0000 4567", "A137 0000 0000Z"]) {
    assert.ok(!fields(text).some(h => h.type === "phone"));
  }
});
