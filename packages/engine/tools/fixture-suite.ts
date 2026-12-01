// Synthetic fixture suite for the merged rules canon (ticket 2 acceptance:
// "fixtures all pass"). All materials are invented synthetic strings.
//
// Positives: one synthetic sample per rule id with the exact expected match,
// scanned with the capability canon (enableAll) so every pattern is verified
// regardless of its default switch. Negative fixtures assert false-positive
// guards (forbidden categories must produce zero spans).
//
// The suite is consumed by node --test (test/rules-canon.test.ts) and by the
// single-command gate (tools/canon-gate.ts).

import { loadCanon } from "../src/rules/canon.ts";
import { scanCanon } from "../src/rules/engine.ts";

export interface FixturePositive {
  ruleId: string;
  text: string;
  expect: string; // exact expected matched value
}
export interface FixtureNegative {
  text: string;
  forbid: string[]; // categories that must produce zero spans ("*" = no spans at all)
  note?: string;
}

// Checksum-valid synthetic values are constructed here (never real data).
const ID_VALID = "110105199003074210"; // checksum '0' per GB 11643
const USCC_VALID = "91330106MA2ABC1236"; // check char '6' per GB 32100-2015

export const POSITIVES: FixturePositive[] = [
  // identity
  { ruleId: "id.card.18", text: `证件号码${ID_VALID}`, expect: ID_VALID },
  { ruleId: "passport.guide", text: "护照号E12345678", expect: "E12345678" },
  { ruleId: "permit.hm", text: "持港澳通行证W12345678入境", expect: "W12345678" },
  { ruleId: "cert.lawyer", text: "执业证号11101202111234567", expect: "11101202111234567" },
  { ruleId: "cert.officer", text: "持军官证0123456入院", expect: "0123456" },
  { ruleId: "cert.generic", text: "证照编号A123456789", expect: "A123456789" },
  // attributes
  { ruleId: "gender.word", text: "性别：男", expect: "男" },
  { ruleId: "age.guide", text: "当事人年龄：34", expect: "34" },
  { ruleId: "ethnicity.list", text: "被告系回族，住本市", expect: "回族" },
  { ruleId: "nationality.guide", text: "国籍：加拿大", expect: "加拿大" },
  { ruleId: "birth.date", text: "出生日期1990年3月7日", expect: "1990年3月7日" },
  // address / postal
  { ruleId: "addr.label.colon", text: "住所地：上海市浦东新区世纪大道100号", expect: "上海市浦东新区世纪大道100号" },
  { ruleId: "addr.label.zai", text: "户籍在河北省石家庄市桥西区", expect: "河北省石家庄市桥西区" },
  { ruleId: "postal.code", text: "邮编：100089", expect: "100089" },
  // organizations
  { ruleId: "org.suffix.cn", text: "北京星河信息技术有限公司", expect: "北京星河信息技术有限公司" },
  { ruleId: "org.suffix.en", text: "contractor Acme Engineering Ltd. signed", expect: "Acme Engineering Ltd." },
  { ruleId: "org.court", text: "北京市海淀区人民法院受理", expect: "人民法院" },
  { ruleId: "org.procuratorate", text: "向人民检察院控告", expect: "人民检察院" },
  { ruleId: "org.police", text: "海淀派出所受理", expect: "派出所" },
  { ruleId: "org.public_authority", text: "区人民政府发布公告", expect: "人民政府" },
  { ruleId: "org.notary", text: "在公证处办理", expect: "公证处" },
  { ruleId: "org.arbitration", text: "提交仲裁委员会裁决", expect: "仲裁委员会" },
  { ruleId: "org.appraisal", text: "司法鉴定中心出具意见", expect: "司法鉴定中心" },
  { ruleId: "org.law_firm", text: "委托京华律师事务所代理", expect: "律师事务所" },
  { ruleId: "org.accounting", text: "聘请中正会计师事务所审计", expect: "会计师事务所" },
  { ruleId: "org.insurance", text: "太平洋保险公司到场", expect: "太平洋保险公司" },
  { ruleId: "org.securities", text: "国泰证券公司承销", expect: "国泰证券公司" },
  { ruleId: "org.bank", text: "工商银行出具回单", expect: "工商银行" },
  { ruleId: "org.medical", text: "市第一人民医院收治", expect: "市第一人民医院" },
  { ruleId: "org.school", text: "清华大学出具证明", expect: "清华大学" },
  { ruleId: "uscc.18", text: `统一社会信用代码${USCC_VALID}`, expect: USCC_VALID },
  { ruleId: "org.rep.label", text: "法定代表人：陈国栋", expect: "陈国栋" },
  // judicial
  { ruleId: "case.no.cn", text: "（2026）海民初1024号判决书", expect: "（2026）海民初1024号" },
  { ruleId: "doc.no.cn", text: "京发改〔2024〕56号文件", expect: "京发改〔2024〕56号" },
  { ruleId: "date.cn", text: "2024年3月15日开庭", expect: "2024年3月15日" },
  { ruleId: "date.en", text: "hearing on March 15, 2024", expect: "March 15, 2024" },
  { ruleId: "court.actor.label", text: "审判长：沈雪", expect: "沈雪" },
  // contact
  { ruleId: "phone.mobile", text: "电话13812345678", expect: "13812345678" },
  { ruleId: "phone.landline", text: "座机010-12345678", expect: "010-12345678" },
  { ruleId: "phone.hotline", text: "热线400-123-4567", expect: "400-123-4567" },
  { ruleId: "phone.intl", text: "电话+1 650 555 0142", expect: "+1 650 555 0142" },
  { ruleId: "fax.no", text: "传真+85312345678", expect: "+85312345678" },
  { ruleId: "email.basic", text: "邮箱zhang.wei@example.com.cn", expect: "zhang.wei@example.com.cn" },
  { ruleId: "url.http", text: "官网https://yuntu.example/docs可查", expect: "https://yuntu.example/docs" },
  { ruleId: "weixin.guide", text: "微信号是 chenjing_vc，", expect: "chenjing_vc" },
  { ruleId: "qq.guide", text: "QQ号 12345678", expect: "12345678" },
  { ruleId: "social.handle", text: "关注 @deep-founder 帐号", expect: "@deep-founder" },
  // finance
  { ruleId: "bank.account", text: "对公账号110010023456789", expect: "110010023456789" },
  { ruleId: "bank.card", text: "银行卡号4111111111111111", expect: "4111111111111111" },
  { ruleId: "payment.account", text: "支付宝账号zhang_wei88，", expect: "zhang_wei88" },
  { ruleId: "invoice.no", text: "发票号码044032100111", expect: "044032100111" },
  { ruleId: "policy.no", text: "保单号PZ2024SH000123", expect: "PZ2024SH000123" },
  { ruleId: "stock.code", text: "股票代码600519", expect: "600519" },
  { ruleId: "money.arabic", text: "人民币1,200,000.00元", expect: "人民币1,200,000.00元" },
  { ruleId: "money.chinese", text: "合计十二万元整", expect: "十二万元整" },
  { ruleId: "money.en", text: "paid USD 1,200.50", expect: "USD 1,200.50" },
  { ruleId: "rate.guide", text: "年利率6.5%计算", expect: "年利率6.5%" },
  { ruleId: "contract.no", text: "合同编号HT-2024-001", expect: "HT-2024-001" },
  { ruleId: "reg.no", text: "工商注册号110000012345678", expect: "110000012345678" },
  { ruleId: "standard.gb", text: "按GB/T 12345-2020执行", expect: "GB/T 12345-2020" },
  // vehicles
  { ruleId: "plate.cn", text: "车牌为京A·88888的车", expect: "京A·88888" },
  { ruleId: "vin.17", text: "车架号LFV2A21J8E4123456", expect: "LFV2A21J8E4123456" },
  { ruleId: "engine.no", text: "发动机号4G15T11234", expect: "4G15T11234" },
  // real estate family
  { ruleId: "real.estate.cert", text: "不动产权证号沪（2024）不动产权第0123456号", expect: "不动产权证号沪（2024）不动产权第0123456号" },
  { ruleId: "real.estate.unit", text: "不动产单元号110101000001GB00123", expect: "110101000001GB00123" },
  { ruleId: "land.parcel", text: "宗地号110108001GB00001", expect: "110108001GB00001" },
  { ruleId: "land.cert", text: "土地证第12345678号", expect: "土地证第12345678号" },
  { ruleId: "planning.permit", text: "建设工程规划许可证建字第2024-012号", expect: "建设工程规划许可证建字第2024-012号" },
  { ruleId: "construction.permit", text: "施工许可证第1101082024001号", expect: "施工许可证第1101082024001号" },
  // intellectual property
  { ruleId: "patent.no", text: "专利号ZL202410123456.7", expect: "ZL202410123456.7" },
  { ruleId: "copyright.no", text: "著作权登记号2024SR0123456", expect: "2024SR0123456" },
  { ruleId: "trademark.no", text: "商标注册号第12345678号", expect: "12345678" },
  // network
  { ruleId: "ip.v4", text: "IP192.168.1.100", expect: "192.168.1.100" },
  { ruleId: "ip.v6", text: "地址2001:0db8:85a3:0000:0000:8a2e:0370:7334", expect: "2001:0db8:85a3:0000:0000:8a2e:0370:7334" },
  { ruleId: "mac.addr", text: "MAC地址00:1A:2B:3C:4D:5E", expect: "00:1A:2B:3C:4D:5E" },
  // sensitive
  { ruleId: "medical.record", text: "病历号MR202400123", expect: "MR202400123" },
  // overseas extras
  { ruleId: "ssn.us", text: "SSN 123-45-6789", expect: "123-45-6789" },
  { ruleId: "hk.id", text: "香港身份证 A123456(7)", expect: "A123456(7)" },
  { ruleId: "case.no.uk", text: "[2024] EWHC 2536 (Admin) 判例", expect: "[2024] EWHC 2536" },
  { ruleId: "case.no.us", text: "456 F.3d 812", expect: "456 F.3d 812" },
  { ruleId: "us.routing", text: "routing number 021000021", expect: "021000021" },
  { ruleId: "po.box", text: "P.O. Box 12345", expect: "P.O. Box 12345" },
  { ruleId: "driver.license", text: "driver license D1234567", expect: "D1234567" },
  { ruleId: "jp.account", text: "口座番号1234567", expect: "1234567" },
  { ruleId: "express.no", text: "快递单号SF1234567890123", expect: "SF1234567890123" },
  { ruleId: "employee.no", text: "工号EMP-4471", expect: "EMP-4471" },
  { ruleId: "generic.no", text: "流水号202403150001", expect: "202403150001" },
];

export const NEGATIVES: FixtureNegative[] = [
  { text: "订单号202403150000123457", forbid: ["id_card"], note: "18 digits, checksum invalid" },
  { text: "流水号87654321098", forbid: ["phone"], note: "11 digits not starting 1[3-9]" },
  { text: "平安银行流水清单", forbid: ["org_bank"], note: "银行 followed by 流水" },
  { text: "审判长沈雪主持庭审", forbid: ["court_actor"], note: "no colon after the label" },
  { text: "110199003078888111", forbid: ["id_card"], note: "month 90 invalid" },
  { text: "京A1234是临时牌样", forbid: ["plate"], note: "only 4 trailing chars" },
  { text: "访问https://", forbid: ["url"], note: "no chars after scheme" },
  { text: "密码5a289aa01a68672724在库中", forbid: ["vin"], note: "lowercase hash" },
  { text: "130、131、132均为号段前缀", forbid: ["phone"], note: "prefixes are not complete numbers" },
  { text: "（2024）年版目录", forbid: ["case_no"], note: "no 号 tail after bracket content" },
  { text: "1.2.3.4.5五段地址", forbid: ["ip_v4"], note: "trailing dot blocks" },
  { text: "999.1.1.1测试", forbid: ["ip_v4"], note: "octet range check" },
  { text: "地址变更公告", forbid: ["address_label"], note: "no colon / 在-form" },
  { text: "对公账户服务费200元", forbid: ["bank_account", "bank_card"], note: "no digit run" },
  { text: "护照办理流程指引", forbid: ["passport"], note: "guide without a value" },
  { text: "统一社会信用代码91330106MA2ABC123X", forbid: ["uscc"], note: "checksum char wrong" },
  { text: "银行卡号4111111111111112", forbid: ["bank_card"], note: "luhn fails" },
  { text: "这是第十一位手机号码说明", forbid: ["phone"], note: "no digit run" },
  { text: "地址簿管理功能", forbid: ["address_label"], note: "no colon / 在-form" },
  { text: "工号说明文档", forbid: ["employee_no"], note: "guide without a value" },
  { text: "无敏感内容的普通句子", forbid: ["*"], note: "clean text: zero spans" },
  { text: "编号规则说明", forbid: ["generic_no"], note: "guide without a value" },
  { text: "电话+1 234", forbid: ["phone_intl"], note: "too few digit groups" },
  { text: "02-7946-012", forbid: ["phone_intl", "landline"], note: "truncated number" },
  { text: "963258741", forbid: ["phone", "id_card"], note: "bare digit run, no guide" },
  { text: "住在虎丘塔附近", forbid: [], note: "住在-form is an intended address hit; sanity control" },
];

export interface FixtureResult {
  positiveChecks: number;
  positiveFailures: Array<{ ruleId: string; text: string; expect: string; got: string[] }>;
  negativeChecks: number;
  negativeViolations: Array<{ text: string; forbid: string[]; got: string[] }>;
  fpRate: number;
  // per-category positive pass map (CORE recall basis)
  categoryPass: Record<string, { total: number; pass: number }>;
  coreCategories: string[];
  coreRecall: { hit: number; total: number; value: number };
  // default-matrix (as-shipped) positive pass rate
  defaultMatrix: { hit: number; total: number; value: number; disabled: string[] };
}

export function runFixtureSuite(): FixtureResult {
  const capability = loadCanon({ enableAll: true });
  const shipped = loadCanon();
  const failures: FixtureResult["positiveFailures"] = [];

  const categoryPass: Record<string, { total: number; pass: number }> = {};
  const ruleCategory = new Map<string, string>();
  for (const rule of capability.rules) ruleCategory.set(rule.id, rule.category);

  for (const fixture of POSITIVES) {
    const spans = scanCanon(fixture.text, capability).filter(
      (s) => s.ruleId === fixture.ruleId,
    );
    const values = spans.map((s) => fixture.text.slice(s.start, s.end));
    const ok = values.includes(fixture.expect);
    if (!ok) {
      failures.push({ ruleId: fixture.ruleId, text: fixture.text, expect: fixture.expect, got: values });
    }
    const category = ruleCategory.get(fixture.ruleId)!;
    const rec = (categoryPass[category] ??= { total: 0, pass: 0 });
    rec.total += 1;
    if (ok) rec.pass += 1;
  }

  const violations: FixtureResult["negativeViolations"] = [];
  let negativeChecks = 0;
  for (const fixture of NEGATIVES) {
    const spans = scanCanon(fixture.text, capability);
    const got = spans.map((s) => `${s.type}:${fixture.text.slice(s.start, s.end)}`);
    if (fixture.forbid.includes("*")) {
      negativeChecks += 1;
      if (spans.length > 0) {
        violations.push({ text: fixture.text, forbid: fixture.forbid, got });
      }
    } else {
      for (const category of fixture.forbid) {
        negativeChecks += 1;
        const hit = spans.some((s) => s.type === category);
        if (hit) violations.push({ text: fixture.text, forbid: fixture.forbid, got });
      }
    }
  }

  // CORE recall over categories that carry core-tier rules (capability canon).
  const coreCategories = [...capability.categories.values()]
    .filter((c) => c.tier === "core" && capability.rules.some((r) => r.category === c.key))
    .map((c) => c.key);
  let coreHit = 0;
  for (const category of coreCategories) {
    const rec = categoryPass[category];
    if (rec && rec.pass === rec.total && rec.total > 0) coreHit += 1;
  }

  // Default-matrix (as-shipped) positive pass rate + disabled core classes.
  let shippedHit = 0;
  const disabled: string[] = [];
  for (const fixture of POSITIVES) {
    const category = ruleCategory.get(fixture.ruleId)!;
    if (!shipped.categories.get(category)?.enabled) {
      disabled.push(category);
      continue;
    }
    const spans = scanCanon(fixture.text, shipped).filter((s) => s.ruleId === fixture.ruleId);
    const ok = spans
      .map((s) => fixture.text.slice(s.start, s.end))
      .includes(fixture.expect);
    if (ok) shippedHit += 1;
  }

  return {
    positiveChecks: POSITIVES.length,
    positiveFailures: failures,
    negativeChecks,
    negativeViolations: violations,
    fpRate: negativeChecks > 0 ? violations.length / negativeChecks : 0,
    categoryPass,
    coreCategories,
    coreRecall: {
      hit: coreHit,
      total: coreCategories.length,
      value: coreCategories.length > 0 ? coreHit / coreCategories.length : 1,
    },
    defaultMatrix: {
      hit: shippedHit,
      total: POSITIVES.length,
      value: Number((shippedHit / POSITIVES.length).toFixed(4)),
      disabled: [...new Set(disabled)],
    },
  };
}
