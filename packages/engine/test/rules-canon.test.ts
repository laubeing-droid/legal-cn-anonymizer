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

test("canon: switch default matrix mapped per field-universe tier (ticket F2)", () => {
  // retired reference face kept verbatim as the provenance record
  assert.ok(canon.matrix.referenceOn.includes("身份证号"));
  assert.ok(canon.matrix.referenceOn.includes("司法案号"));
  assert.ok(canon.matrix.referenceOff.includes("社交账号"));
  assert.ok(canon.matrix.referenceOff.includes("不动产证号"));
  assert.match(canon.matrix.principle, /universe-tier/);
  // every category carries a universe-tier provenance + consistent skeleton flag
  for (const c of canon.categories.values()) {
    assert.ok(
      [
        "universe-tier:核心",
        "universe-tier:扩展",
        "universe-tier:挂起",
        "universe-tier:V2",
      ].includes(c.provenance),
      `bad provenance ${c.provenance} on ${c.key}`,
    );
    assert.equal(c.skeleton, c.universe.length === 0, `skeleton flag drift on ${c.key}`);
    if (c.skeleton) {
      assert.equal(c.provenance, "universe-tier:扩展", `skeleton ${c.key} must map to 扩展`);
    }
  }
  // tier -> default mapping: 核心/扩展 on; V2 = perception presence
  assert.equal(canon.categories.get("id_card")!.enabled, true);
  assert.equal(canon.categories.get("phone")!.enabled, true);
  assert.equal(canon.categories.get("uscc")!.enabled, true);
  assert.equal(canon.categories.get("case_no")!.enabled, true);
  // categories the reference face kept off are recovered by the tier mapping
  assert.equal(canon.categories.get("passport")!.enabled, true);
  assert.equal(canon.categories.get("weixin")!.enabled, true);
  assert.equal(canon.categories.get("qq")!.enabled, true);
  assert.equal(canon.categories.get("social_handle")!.enabled, true);
  assert.equal(canon.categories.get("real_estate_cert")!.enabled, true);
  assert.equal(canon.categories.get("ip_v4")!.enabled, true);
  assert.equal(canon.categories.get("birth_date")!.enabled, true);
  assert.equal(canon.categories.get("gender")!.enabled, true);
  // keep-track facts classify by default too (money/date stay untouched)
  assert.equal(canon.categories.get("money")!.enabled, true);
  assert.equal(canon.categories.get("date")!.enabled, true);
  assert.equal(canon.categories.get("money")!.track, "keep");
  assert.equal(canon.categories.get("date")!.track, "keep");
  // V2 visual classes follow the perception presence (in the repo master all
  // perception assets except fingerprint exist)
  assert.equal(canon.categories.get("seal")!.provenance, "universe-tier:V2");
  assert.equal(canon.categories.get("seal")!.perception, "seal");
  assert.equal(canon.categories.get("face_detect")!.perception, "face");
  assert.equal(canon.categories.get("qr_code")!.perception, "barcode");
  assert.equal(canon.categories.get("fingerprint")!.perception, "fingerprint");
  assert.equal(canon.categories.get("fingerprint")!.enabled, false, "no fingerprint component");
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
  // weixin is default-on since ticket F2 (微信号/QQ 号 is a core universe row)
  const wx = runRules("微信号是 chenjing_vc");
  const wxSpan = wx.find((s) => s.type === "weixin")!;
  assert.equal("微信号是 chenjing_vc".slice(wxSpan.start, wxSpan.end), "chenjing_vc");
  // and an explicit disable still wins over the tier default
  const off = runRules("微信号是 chenjing_vc", { disable: ["weixin"] });
  assert.equal(off.find((s) => s.type === "weixin"), undefined);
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

test("universe: switch-matrix MECE — every row bucketed, every category grounded (ticket F2)", () => {
  const audit = auditFieldUniverse(canon);
  const m = audit.switchMatrix;
  // zero missing: all 56 rows land in exactly one bucket
  assert.deepEqual(m.unbudgetedRows, [], "rows bucketed into nothing");
  assert.equal(
    m.matrixCoveredFields.length + m.delegatedRows.length + m.lexiconRows.length + m.suspendedRows.length,
    audit.mdRowCount,
    "matrix + delegated + lexicon + suspended must cover all rows exactly once",
  );
  // zero dangling: provenance matches row tier, tier -> default holds,
  // every category is universe-grounded or skeleton-flagged
  assert.deepEqual(m.provenanceMismatches, [], "provenance must equal the row tier");
  assert.deepEqual(m.defaultViolations, [], "tier -> default mapping violations");
  assert.deepEqual(m.danglingCategories, [], "ungrounded categories");
  assert.equal(m.pass, true);
  // buckets as ledgered: 引导词 rides the lexicons, the five suspended rows
  // carry no category, the rest of the delegated rows name their layer
  assert.deepEqual(m.lexiconRows, ["引导词（原告/被告/乙方…角色词）"]);
  assert.equal(m.suspendedRows.length, 5);
  for (const field of m.delegatedRows) {
    const entry = canon.universe.find((u) => u.field === field)!;
    assert.equal(entry.status, "delegated");
    assert.ok(entry.layer, `delegated row ${field} must name its layer`);
  }
});
