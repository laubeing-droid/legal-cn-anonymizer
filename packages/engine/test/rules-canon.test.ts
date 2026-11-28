// Merged-canon tests (ticket 2): canon contract, switch default matrix,
// fixed-lookbehind guard, checksum validators, fixture suite, field-universe
// MECE audit. Synthetic material only.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assertFixedLookbehind,
  idCardChecksumValid,
  ipv4Valid,
  loadCanon,
  luhnValid,
  usccChecksumValid,
} from "../src/index.ts";
import { runRules, scanCanon } from "../src/rules/engine.ts";
import { auditFieldUniverse } from "../tools/audit-field-universe.ts";
import { runFixtureSuite } from "../tools/fixture-suite.ts";

const canon = loadCanon();

test("canon: loads the merged canon with the full taxonomy", () => {
  assert.equal(canon.schema, "rules-canon-v1");
  assert.equal(canon.profileId, "cn-legal-rules-v1");
  assert.ok(canon.rules.length >= 80, `rules: ${canon.rules.length}`);
  assert.ok(canon.categories.size >= 80, `categories: ${canon.categories.size}`);
  assert.equal(canon.universe.length, 56, "56 field-universe rows");
  assert.equal(canon.lexicons.length, 2);
  // every rule references a known category
  for (const rule of canon.rules) {
    assert.ok(canon.categories.has(rule.category), `unknown category ${rule.category}`);
  }
});

test("canon: switch default matrix copied from the tested default face", () => {
  // reference face verbatim
  assert.ok(canon.matrix.referenceOn.includes("身份证号"));
  assert.ok(canon.matrix.referenceOn.includes("司法案号"));
  assert.ok(canon.matrix.referenceOff.includes("社交账号"));
  assert.ok(canon.matrix.referenceOff.includes("不动产证号"));
  // face categories inherit; non-face categories carry documented fallbacks
  for (const c of canon.categories.values()) {
    assert.ok(
      ["face_on", "face_off", "face_absent_on", "face_absent_off"].includes(c.defaultSource),
      `bad default_source ${c.defaultSource} on ${c.key}`,
    );
  }
  // spot checks: face_on / face_off inheritance
  assert.equal(canon.categories.get("id_card")!.enabled, true);
  assert.equal(canon.categories.get("phone")!.enabled, true);
  assert.equal(canon.categories.get("uscc")!.enabled, true);
  assert.equal(canon.categories.get("case_no")!.enabled, true);
  assert.equal(canon.categories.get("weixin")!.enabled, false);
  assert.equal(canon.categories.get("social_handle")!.enabled, false);
  assert.equal(canon.categories.get("real_estate_cert")!.enabled, false);
  assert.equal(canon.categories.get("ip_v4")!.enabled, false);
  assert.equal(canon.categories.get("money")!.enabled, false);
  assert.equal(canon.categories.get("date")!.enabled, false);
});

test("canon: visual/files layer entries carry no text rules", () => {
  for (const key of ["seal", "face_detect", "qr_code", "filename_redact", "comment_removal"]) {
    const c = canon.categories.get(key)!;
    assert.ok(c.layer === "visual" || c.layer === "files" || c.layer === "feature");
    assert.ok(!canon.rules.some((r) => r.category === key), `${key} must have no text rules`);
  }
});

test("canon: variable-length lookbehind is rejected, fixed lookbehind passes", () => {
  assert.throws(() => assertFixedLookbehind("(?<=a|bc)x", "t1"), /unequal lengths/);
  assert.throws(() => assertFixedLookbehind("(?<=a+)x", "t2"), /variable-length/);
  assert.throws(() => assertFixedLookbehind("(?<!ab*)x", "t3"), /variable-length/);
  assert.doesNotThrow(() => assertFixedLookbehind("(?<=ab|cd)x", "t4"));
  assert.doesNotThrow(() => assertFixedLookbehind("(?<!\\d)123(?<!\\d)x", "t5"));
});

test("canon: checksum validators (GB 11643 / GB 32100 / Luhn / IPv4)", () => {
  assert.equal(idCardChecksumValid("110105199003074210"), true);
  assert.equal(idCardChecksumValid("110105199003074216"), false);
  assert.equal(idCardChecksumValid("1101051990030742"), false);
  assert.equal(usccChecksumValid("91330106MA2ABC1236"), true);
  assert.equal(usccChecksumValid("91330106MA2ABC123X"), false);
  assert.equal(luhnValid("4111111111111111"), true);
  assert.equal(luhnValid("4111111111111112"), false);
  assert.equal(ipv4Valid("192.168.1.100"), true);
  assert.equal(ipv4Valid("999.1.1.1"), false);
});

test("canon: switch matrix disable override and enableAll", () => {
  const forced = loadCanon({ enable: ["weixin"], disable: ["phone"] });
  assert.equal(forced.categories.get("weixin")!.enabled, true);
  assert.equal(forced.categories.get("phone")!.enabled, false);
  const all = loadCanon({ enableAll: true });
  assert.equal(all.categories.get("ip_v4")!.enabled, true);
});

test("engine: canon scan respects tracks and produces honest receipts", () => {
  const text = "银行卡号4111111111111111，案号（2024）京01民初5678号。";
  const spans = runRules(text);
  const card = spans.find((s) => s.type === "bank_card")!;
  assert.equal(text.slice(card.start, card.end), "4111111111111111");
  assert.equal(card.track, "mask");
  assert.equal(card.ruleId, "bank.card");
  const caseSpan = spans.find((s) => s.type === "case_no")!;
  assert.equal(caseSpan.track, "keep");
  // disabled category (weixin) never fires
  const wx = runRules("微信号是 chenjing_vc");
  assert.equal(wx.length, 0, "weixin is default-off per face matrix");
});

test("engine: scanCanon with enableAll fires guide-word social rule", () => {
  const all = loadCanon({ enableAll: true });
  const spans = scanCanon("微信号是 chenjing_vc", all);
  const wx = spans.find((s) => s.type === "weixin")!;
  assert.equal("chenjing_vc", "chenjing_vc");
  const surface = "微信号是 chenjing_vc".slice(wx.start, wx.end);
  assert.equal(surface, "chenjing_vc");
});

test("fixtures: all positives pass and negatives hold the FP guard", () => {
  const result = runFixtureSuite();
  assert.deepEqual(
    result.positiveFailures.map((f) => f.ruleId),
    [],
    `positive failures: ${result.positiveFailures.map((f) => f.ruleId).join(", ")}`,
  );
  assert.deepEqual(
    result.negativeViolations,
    [],
    `negative violations: ${JSON.stringify(result.negativeViolations)}`,
  );
  assert.ok(result.fpRate <= 0.01, `fpRate ${result.fpRate}`);
  assert.equal(result.coreRecall.value, 1, "CORE fixture recall must be 100%");
  assert.equal(result.defaultMatrix.total, result.positiveChecks);
});

test("universe: MECE audit passes against the field-universe rows", () => {
  const audit = auditFieldUniverse(canon);
  assert.deepEqual(audit.missingInYaml, [], "fields missing from the canon");
  assert.deepEqual(audit.extraInYaml, [], "canon fields not in the md");
  assert.deepEqual(audit.uncoveredRuleFields, []);
  assert.deepEqual(audit.coreWithoutCoverage, []);
  assert.deepEqual(audit.suspendedWithoutReason, []);
  assert.deepEqual(audit.tierStatusMismatches, []);
  assert.equal(audit.mdGroupCount, 9);
  assert.equal(audit.mdRowCount, 56);
  assert.equal(audit.statusCounts.suspended, 5, "five suspended rows per universe tiers");
  assert.equal(audit.pass, true);
});
