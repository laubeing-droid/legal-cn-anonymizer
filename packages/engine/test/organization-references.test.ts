import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCanon } from "../src/rules/canon.ts";
import { scanCanon } from "../src/rules/engine.ts";
import { createEngine } from "../src/engine.ts";
import { ruleSignal, arbitratePrioritySpans } from "../src/priority.ts";

const canon = loadCanon();
function rules(text: string, people: string[] = []) {
  const personSpans = people.map((name) => {
    const start = text.indexOf(name);
    assert.ok(start >= 0);
    return { start, end: start + name.length };
  });
  return scanCanon(text, canon, { personSpans, retainOverlaps: true });
}
const newOrgs = (text: string, people?: string[]) =>
  rules(text, people)
    .filter((h) => /^context\.org\.(?:contract|affiliation|exchange)$/.test(h.ruleId))
    .map((h) => text.slice(h.start, h.end));

test("contract names are bounded by actual corporate forms and declarations", async () => {
  const raw =
    "原告栖港仓储有限公司（以下简称“栖港”）与被告远辰能源有限责任公司签约。" +
    "栖港应向远辰能源支付618.70元，远辰能源公司于2026年8月7日确认。";
  assert.deepEqual(newOrgs(raw), ["栖港", "栖港", "远辰能源", "远辰能源公司"]);
  const bilingual = "签约方为天汇实业股份有限公司（英文简称 THG）。THG shall pay CNY 620.";
  assert.deepEqual(newOrgs(bilingual), ["THG", "THG"]);
  assert.deepEqual(newOrgs("泽科租赁有限公司（简称泽科）。泽科履行合同。"), ["泽科", "泽科"]);
  assert.equal(rules(bilingual).find((x) => x.ruleId === "org.suffix.cn")!.start, 4);
  const engine = createEngine({ ner: false });
  try {
    const out = await engine.scrubText(raw);
    assert.equal(out.receipt.verify.status, "pass");
    assert.ok(!/栖港|远辰/.test(out.text));
    assert.ok(out.text.includes("618.70元"));
    assert.ok(out.text.includes("2026年8月7日"));
    assert.equal(out.ledger.restore(out.text).text, raw);
  } finally {
    await engine.dispose();
  }
});

test("affiliations need a complete name anchor and an explicit business relationship", () => {
  const phrases = [
    ["对接人为洛知的梁晓。", "梁晓", "洛知"],
    ["联系了丰帆的财务主管钱晗。", "钱晗", "丰帆"],
    ["经办人是朗穗的谷清。", "谷清", "朗穗"],
    ["约见青柏的负责人孟安，商议履约。", "孟安", "青柏"],
  ];
  for (const [text, person, org] of phrases) {
    assert.deepEqual(newOrgs(text, [person]), [org]);
    assert.deepEqual(newOrgs(text), []);
    const suggestions = arbitratePrioritySpans(
      rules(text, [person]).map((hit) => ({
        ...hit,
        signal: ruleSignal(hit),
        provenance: "ruleOverride" as const,
      })),
      true,
    );
    const company = suggestions.find((x) => text.slice(x.start, x.end) === org);
    assert.ok(company?.reviewRequired && company.track === "replace");
  }
});

test("financial exchange references require a market context", () => {
  for (const [text, value] of [
    ["Shares were listed on the ZFQ last year.", "ZFQ"],
    ["The options trader on the XFE floor reviewed the trade.", "XFE"],
    ["The broker was on the JSX trading floor.", "JSX"],
  ])
    assert.deepEqual(newOrgs(text), [value]);
});

test("roles, ordinary departments, common language, event names and judicial institutions stay intact", () => {
  for (const text of [
    "以本合同（以下简称“本约”）为准。",
    "原告青墨实业有限公司（以下简称“甲方”）。甲方应当付款。",
    "佳恒贸易有限公司（下称“供应商”）应保留书面凭证。",
    "远星置业有限公司（以下简称本公司）。",
    "皓晨律师事务所（下称皓晨）出具律师函。",
    "新城人民法院（简称新城）书记员：陈乐。",
    "一路平安。平安有限公司作为签字方。祝你平安。",
    "星桥有限公司的子公司星桥梁工程参与施工。",
    "经办人是甲方的陈乐。",
    "对接人是采购部的陈乐。",
    "对接人是律师的陈乐。",
    "联系人是本公司的陈乐。",
    "联系了本项目的负责人陈乐。",
    "约见合同的经办人陈乐。",
    "联系对方的财务主管陈乐。",
    "说起旧城的陈乐。",
    "对接人是锦和的负责人。",
    "参加百花齐放峰会及会议展示。",
    "The broker worked on the FIRST floor.",
    "A hearing on the VIP floor was postponed.",
    "The clerk signed on the XFE floor.",
    "The carpenter installed a new trading floor.",
    "Shares were listed on the website.",
    "The annual disclosure omits the exchange name.",
  ])
    assert.deepEqual(newOrgs(text, text.includes("陈乐") ? ["陈乐"] : []), []);
});

test("preserve legal clauses only when the institution spans agree", () => {
  const firms = (s: string, names: string[]) => scanCanon(s, canon, {
    retainOverlaps: true,
    organizationSpans: names.map(name => {
      const start = s.indexOf(name);
      assert.ok(start >= 0);
      return { start, end: start + name.length };
    }),
  }).filter(x => x.ruleId === "org.suffix.cn").map(x => s.slice(x.start, x.end));
  const a = "嘉岛港务有限公司", b = "云池食品有限公司";
  assert.deepEqual(firms("对" + a + "提交的补充意见，予以采纳。", [a]), [a]);
  assert.deepEqual(firms("曾在" + a + "任职。", [a]), [a]);
  const firm = "星帆律师事务所";
  assert.deepEqual(firms(firm + "受" + a + "（下称“嘉岛”）委托。", [firm,a]), [a]);
  assert.deepEqual(firms(a + "与" + b + "签约。", [a, b]), [a, b]);
  assert.deepEqual(firms("双方一致同意由" + a + "向" + b + "支付货款。", [a,b]), [a,b]);
  assert.deepEqual(firms("原告委托" + a + "代为接收货物。", [a]), [a]);
  assert.deepEqual(firms("2026年8月12日前向" + a + "移交钥匙。", [a.slice(2)]), [a]);
  for (const s of ["接受" + a + "的委托", "我在" + a + "工作", "2026年2月9日向" + a + "支付960元", "买入" + a + "的股票"]) {
    assert.deepEqual(firms(s, [a]), [a]);
  }
  for (const p of ["通过", "致", "和", "向", "由", "受", "对", "曾在"]) {
    assert.deepEqual(firms(p + a + "运营。", [a]), [p + a]);
    assert.deepEqual(firms(p + a + "：", [p + a]), [p + a]);
  }
  assert.deepEqual(firms("致" + a + "财务部：", [a.slice(1)]), ["致" + a]);
  assert.deepEqual(firms("接受" + a + "的委托", []), ["接受" + a]);
});
