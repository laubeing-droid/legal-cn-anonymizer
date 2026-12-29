// High-specificity cues for names and addresses that are easily missed by
// the Chinese BIO model. Bound every value at the field/clause boundary.
// These are rule proposals for review, never evidence of calibrated NER.
import type { Canon } from "./canon.ts";
import type { RuleSpan } from "./engine.ts";

const person = String.raw`(?:(?:[A-Z]\.){1,4}|[A-Z][a-zA-Z'’-]{1,30})(?:[ \t]+(?:[A-Z]\.|[A-Z][a-zA-Z'’-]{1,30})){1,3}`;
const proper = String.raw`[A-Z][a-zA-Z'’-]{1,30}(?:[ \t]+[A-Z][a-zA-Z'’-]{1,30}){0,4}`;
const cues: readonly [string, string, RegExp][] = [
  // Mail display name and address are separate fields.
  ["name", "person.mailbox", new RegExp(String.raw`(?:^|[\s,;、，；：:“”"「（(])(${person})[”"」]?[ \t]*[<＜][^@\s<>＜＞]+@[^@\s<>＜＞]+[>＞]`, "dgu")],
  // A complete mobile number may be sent in chat without a field label.
  // Only a single line of three groups counts. Tabs separate table cells.
  ["phone", "phone.grouped", /(?<![\d０-９A-Za-z])([1１][3-9３-９][\d０-９][\p{Zs}\u200b-]{1,3}[\d０-９]{4}[\p{Zs}\u200b-]{1,3}[\d０-９]{4})(?![\d０-９A-Za-z])/dgu],
  // Continue four-digit groups only within a labelled field.
  ["bank_account", "bank.grouped", /[账帐][\p{Zs}]{0,3}号(?:码)?[\p{Zs}:：为是]*([\d０-９]{4}(?:(?:[\p{Zs}\u200b-]{1,3}|\r?\n[\p{Zs}]{0,4})[\d０-９]{4}){1,7}(?:(?:[\p{Zs}\u200b-]{1,3}|\r?\n[\p{Zs}]{0,4})[\d０-９]{1,3})?)(?=$|[，。；、,;）)\r\n\t]|[\p{Zs}]+(?![\p{Zs}\d０-９元万亿年月日]))/dgu],
  // A place qualifier may interrupt the company name. An addressee or
  // party field gives a left boundary, so we need not guess from prose.
  ["org_suffix", "org.qualified", /(?:(?:^|[\r\n])[　 ]*(?:(?:原告|被告|甲方|乙方)[：:　 ]*)?|(?:致|甲方|乙方|原告|被告|收件人|收款户名|付款户名|单位名称)[：:　 ]+)([\p{Script=Han}A-Za-z]{2,18}(?:（[\p{Script=Han}]{2,8}）|\([\p{Script=Han}]{2,8}\))[\p{Script=Han}]{0,10}(?:有限公司|有限责任公司))(?=[：:，,。；;\s]|$)/dgu],
  // Require an explicit contract reference with both letters and digits.
  ["contract_no", "contract.label", /(?:合同|协议)[　 ]*[（(][　 ]*(?:编号|号码?|合同号|协议号)[：:　 ]*([A-Za-z](?=[A-Za-z0-9/_-]{0,28}\d)[A-Za-z0-9/_-]{2,28}[0-9A-Za-z])(?=[　 ]*[）)])/dgu],
  ["contract_no", "contract.clause", /(?:合同|协议)[　 ]*([A-Za-z](?=[A-Za-z0-9/_-]{0,28}\d)[A-Za-z0-9/_-]{2,28}[0-9A-Za-z])(?=[　 ]*项下)/dgu],
  // A labelled business reference may follow 为/是. A free-standing 编号
  // also occurs in court references and is deliberately not enough here.
  ["generic_no", "business.reference", /(?:对[账帐]单|结算单|收货单|送货单|退货单|出库单|入库单|工单|订单|交易单|报修单)(?:编号|号码|号)[ \t　]*(?:为|是|[:：])?[ \t　]*((?=[A-Za-z0-9_-]{0,31}[0-9])[A-Za-z0-9][A-Za-z0-9_-]{4,30}[A-Za-z0-9])(?=[，。；、,;）)\s]|$)/dgu],
  // Explicit contract fields and hand-off verbs. Keep the role, case
  // narrative and following financial/date facts outside the candidate.
  ["name", "person.signature", /(?:签名|署名|签字|落款|姓名)(?:均|都)?(?:为|是|写作|[:：])[ \t]*[“「"]([\p{Script=Han}]{2,4})[”」"]/dgu],
  ["name", "person.compound", /(?:原告|被告|申请人|上诉人|姓名|证人|联系人|收件人|收款人|签收人)[ \t:：]*((?:欧阳|上官|司马|皇甫|尉迟|慕容|诸葛|澹台|司徒|令狐|公孙|宇文|夏侯|西门|南宫|闻人)[\p{Script=Han}]{1,2}?)(?=[，。；、,;（(\s]|与|于|出庭|签署|主张|提交|支付|收取|确认|诉称|辩称|$)/dgu],
  ["name", "person.transliterated", /(?:申请人|被告|原告|证人|代理人|代表|姓名|联系人|来自[\p{Script=Han}]{2,8}的)[ \t:：]*([\p{Script=Han}]{2,6}(?:[·•][\p{Script=Han}]{2,7}){1,3})(?=[，。；、,;（(）)\s]|$)/dgu],
  ["address_label", "location.origin", /来自([\p{Script=Han}]{2,8})(?=的[\p{Script=Han}]{2,6}[·•][\p{Script=Han}]{2,7})/dgu],
  ["org_suffix", "org.short", /(?:创办了?|创立了?|供职于|转账给|开票给|改成给|抬头(?:写|为|改为)|收款单位[：:]|受托单位[：:])[ \t]*([\p{Script=Han}]{2,6}?[ \t　\r\n]{0,3}(?:智能|印务|实业|物流|科技|制药|化工|建材|设备|资本|传媒|置业|机械|电子|贸易|证券|集团))(?=[，。；、,;（(）)\s]|的(?:函|邮件|通知|合同|发票)|$)/dgu],
  // A nickname with a personal hand-off cue, not an arbitrary two-character noun.
  ["name", "person.informal", /(?:从|向|交给|联系|经由|委托)([老小阿][\p{Script=Han}])(?=手中|手里|本人|处领取|处取得|签收|转交)/dgu],
  // Distinguish both components of a site (district + facility). The word
  // 的 is a connector, not part of either name.
  ["address_label", "location.area", /(?:位于|坐落于|在)([\p{Script=Han}]{2,8})(?=的(?:一家|一间|一所|[\p{Script=Han}]{2,8}(?:园区|大厦|商场|广场|工业园|商业街|开发区|酒店)))/dgu],
  ["address_label", "location.building", /(?:位于|坐落于|在)[\p{Script=Han}]{2,8}的([\p{Script=Han}]{2,8}?(?:园区|大厦|商场|广场|工业园|商业街|开发区|酒店))/dgu],
  ["address_label", "location.route", /(?:常驻|往返于|常跑|长居|迁居至|迁往|定居于)([\p{Script=Han}]{2,6})(?=[，。；、,;）)\s]|$)/dgu],
  ["name", "person.field", /(?:姓名|收件人|收款人|联系人|签收人|经办人|申请人|被申请人|债权人|债务人|担保人|原告|被告)[ \t]*[:：][ \t]*([\p{Script=Han}]{2,4})(?=[，。；、,;（(\s]|$)/dgu],
  ["name", "person.alias", /(?:曾用名|又名|化名|别名|笔名|网名|昵称|人称)[ \t]*[:：]?[ \t]*([\p{Script=Han}]{2,6})(?=[，。；、,;）)\s]|$)/dgu],
  ["name", "person.bilingual", /(?:^|[（(，。；、,;：:\s]|原告|被告|证人|代理人)([A-Z][a-z'’-]{1,25}[ \t]+[\p{Script=Han}]{1,2})(?=[，。；、,;（(）)\s]|$)/dgu],
  ["name", "person.honorific", new RegExp(String.raw`(?:\b(?:Mr|Ms|Mrs|Dr|Prof)\.?[ \t]+|(?:Name|Applicant|Respondent|Claimant|Witness|Contact|Signed by|Prepared by)[ \t]*:[ \t]*)(${person})(?=[.,;:\s)]|$)`, "dgu")],
  ["name", "person.latin", new RegExp(String.raw`(?:^|[。!?;\n][ \t]*|\b(?:from|by|to|with|against|between|and)[ \t]+)(${person})(?=[ \t]+(?:is|was|has|had|signed|filed|agreed|alleged|paid|received|stated|works|leads|claims|requested|submitted|sent|reported|referenced|v\.)\b|,[ \t]+(?:an?|the)[ \t]+)`, "dgu")],
  ["org_suffix", "org.latin", new RegExp(String.raw`(?:\b(?:employed by|works for|works at|representing|at|on behalf of|officer of|director of|partner of|employee of|counsel for|CEO of|CFO of|CTO of)[ \t]+|(?:Employer|Company|Organisation|Organization|Entity):[ \t]*)(${proper})(?=[.,;:)]|[ \t]+(?:in|and|as|for|since|from|to|on|at|with)\b|$)`, "dgu")],
  ["address_label", "location.latin", new RegExp(String.raw`(?:\b(?:in|near|based in|located at|resident of|domiciled in)[ \t]+|(?:Address|City|State|Country):[ \t]*)(${proper})(?=[.;:)]|,|[ \t]+(?:and|on|at|since|from|with)\b|$)`, "dgu")],
  ["address_label", "location.region", new RegExp(String.raw`\bin[ \t]+(?:${proper}),[ \t]+(${proper})(?=[.;)]|$)`, "dgu")],
  ["address_label", "location.place", /(?:居住于|常住于?|常驻|迁至|户籍地为|籍贯[:：]|坐落于|位于|居所地为|住所地为|营业地在|办公地在|住于|公司在)[ \t]*([\p{Script=Han}]{2,16}(?:省|市|县|区|新区|镇|村|街道|园区))(?=[，。；、,;（(\s]|$)/dgu],
  ["address_label", "location.district", /(?:迁入|迁往|迁至|现住|居住于|位于|坐落于|在)([\p{Script=Han}]{2,10}(?:市|县|区|路|街道|大厦|广场|酒店))(?=的|附近|范围内|境内|[，。；、,;（(）)\s]|$)/dgu],
  ["address_label", "location.site", new RegExp(String.raw`\b(?:at|in|near|to|from)[ \t]+(?:the[ \t]+)?(${proper})(?=[ \t]+(?:campus|branch|office|station|district|area|district court|courthouse|airport)\b)`, "dgu")],
  ["address_label", "location.jurisdiction", /(?:[（(]|位于|坐落于|地处|属于|落在)([\p{Script=Han}]{2,10}(?:区|镇|县|省|市|街道|园))(?=辖区|行政区域|范围内|境内)/dgu],
  ["address_label", "location.field", /(?:户籍地|送达地|收件地址|联系地址|居所|标的物所在地|不动产所在地|通讯地址|常住地|家庭住址|工作地点)[ \t]*[:：][ \t]*([\p{Script=Han}A-Za-z0-9０-９-]{3,60})(?=[，。；、,;（(\s]|$)/dgu],
];

export function contextualCandidates(text: string, canon: Canon): RuleSpan[] {
  const hits: RuleSpan[] = [];
  for (const [type, id, re] of cues) {
    const category = canon.categories.get(type);
    if (type !== "name" && !category?.enabled) continue;
    for (const match of text.matchAll(re)) {
      const [start, end] = match.indices![1]!;
      const value = text.slice(start, end);
      if (id === "business.reference" && (/^\d{4}[-_]\d{1,2}[-_]\d{1,2}$/.test(value))) continue;
      if (id === "phone.grouped") {
        const left = text.slice(Math.max(0, start - 20), start);
        const right = text.slice(end, end + 16);
        if (/(?:金额|价款|人民币|总计|合计|案号|编号|[¥￥])[\p{Zs}：:为]*$/u.test(left) ||
            /^[\p{Zs}]*(?:[元万亿圆]|[.．-][\d０-９])/u.test(right)) continue;
        if (!/(?:号码?|联系方式|电话|手机)[\p{Zs}\t:：为是]*$/u.test(left) &&
            (/[\d０-９-][\p{Zs}]*$/u.test(left) || /^[\p{Zs}]+[\d０-９]/u.test(right))) continue;
      }
      if (id === "bank.grouped") {
        const digits = value.replace(/[^\d０-９]/gu, "").length;
        if (digits < 9 || digits > 32 || value.indexOf("\n") !== value.lastIndexOf("\n")) continue;
      }
      if (id === "org.short" && /^(?:人工|智能|信息|电子|办公|机械|相关|二手|其他|合同|采购|买卖|普通|原告|被告|公司|上述|该公司|境内|境外|对外|国际|通用|医疗|专用)/.test(value)) continue;
      if (id === "person.informal" && /^(?:老人|老师|老公|老婆|小孩|小区|小姐|阿姨)$/.test(value)) continue;
      if (type === "name" && /(?:公司|银行|律师|代理人|法院|不详|未知|待定|无姓名|负责人|当事人|某单位|自然人|有限公司|其他|签字|盖章|见附件|本人|同上|未填写|申请人|被告|原告|\b(?:Court|Law|Agreement|Contract|Company|Office|New|Order|Notice|United|Plaintiff|Defendant|Section|The|This|Party|Parties|Government|Judgment|State|Date)\b)/.test(value)) continue;
      if (type === "address_label" && /(?:同上|不详|未知|待定|另附|见附件|金额|日期|本辖区|本行政区|行政区域|保护区|责任区|经营|销售|管理|所在|管辖|本人|名下|户籍|合同|约定|双方|原告|被告|案件|单位|公司|一年|二年|个月|每天|近日|手续|业务|运输|工作|外地|这里|当地|异地|城区|市区|境内|境外|国内|国外|现场|家中|\b(?:Court|Law|Article|Section|January|February|March|April|May|June|July|August|September|October|November|December)\b)/.test(value)) continue;
      hits.push({
        start, end, type, track: category?.track ?? "replace",
        provenance: "rule", ruleId: "context." + id, codeLabel: category?.label ?? "姓名",
      });
    }
  }
  return hits;
}

// Distinct adverse parties can have identical names. A repeated, explicitly
// role-labelled writing with two independent clause boundaries is a grammar
// signal even without NER. A common prefix, a bare repetition or two mentions
// of the same role are insufficient. Ordinary role attribution in the engine
// still chooses the splitTag and every such proposal requires review.
const OPPOSING_ROLE_PAIRS = [
  ["原告", "被告"], ["原审原告", "原审被告"], ["上诉人", "被上诉人"],
  ["申请人", "被申请人"], ["申请执行人", "被执行人"],
] as const;
const ROLES = OPPOSING_ROLE_PAIRS.flat().sort((a, b) => b.length - a.length).join("|");
const PARTY = new RegExp(
  String.raw`(${ROLES})[ \t:：]*([\p{Script=Han}]{2,4}?)(?=[ \t，。；、,;（(）)\r\n]|[与及和诉](?:${ROLES})|系同名|同名|主张|诉称|请求|诉请|辩称|答辩|到庭|出庭|提交|签订|签署|支付|偿还|履行|承担|申请|委托|$)`,
  "dgu",
);

export function opposingPartyNames(text: string): RuleSpan[] {
  const occurrences = new Map<string, Map<string, RuleSpan[]>>();
  for (const match of text.matchAll(PARTY)) {
    const role = match[1]!, name = match[2]!;
    if (/(?:公司|银行|律师|代理|委托|法院|单位|当事|双方|法定|本人|诉讼|原告|被告|申请人|上诉人|不详|未知|同上|均未|未能|没有|应当|未按|已经|要求|均已|共同|分别|拒绝|按期|及时|自愿|同意|依法|出庭|到庭|起诉|应诉|主张|提起|答辩|申请|陈述|称述|签字|签名|缺席|举证|质证|反诉|违约|撤诉|上诉|败诉|胜诉|代理人|委托人|住所|户籍|姓名|支付|履行|承担|请求|诉称|提交)/.test(name)) continue;
    const [start, end] = match.indices![2]!;
    const roles = occurrences.get(name) ?? new Map<string, RuleSpan[]>();
    const spans = roles.get(role) ?? [];
    spans.push({ start, end, type: "name", track: "replace", codeLabel: "姓名",
      provenance: "rule", ruleId: "context.person.opposing-roles" });
    roles.set(role, spans);
    occurrences.set(name, roles);
  }
  const hits: RuleSpan[] = [];
  for (const roles of occurrences.values()) {
    for (const [a, b] of OPPOSING_ROLE_PAIRS) {
      if (!roles.has(a) || !roles.has(b)) continue;
      for (const hit of roles.get(a)!) hits.push(hit);
      for (const hit of roles.get(b)!) hits.push(hit);
    }
  }
  return hits;
}

// A compact party record has three independently checked fields:
// a procedural role, a whole PER boundary, and a labelled, validated
// identifier in the next field. Neither the name model alone nor an
// unverified phone/ID-like number qualifies. The identity binding is a
// proposal for human review and is not model confidence.
const PARTY_RECORD = new RegExp(
  String.raw`(?:${ROLES})[ \t:：]*([\p{Script=Han}]{2,4})[，,；;][ \t]*(联系电话|手机号码?|电话|电子邮箱|邮箱|身份证号码?|公民身份号码)[ \t:：]*`,
  "dgu",
);

export function partyRecords(
  text: string,
  people: readonly {start: number; end: number; reviewRequired?: boolean}[],
  fields: readonly RuleSpan[],
): RuleSpan[] {
  if (!people.length || !fields.length) return [];
  const identified = new Map<number, number>();
  for (const p of people) if (!p.reviewRequired) identified.set(p.start, p.end);
  const values = new Map<number, string>();
  for (const hit of fields) {
    if (!hit.reason && /^(?:phone|landline|email|id_card)$/.test(hit.type)) values.set(hit.start, hit.type);
  }
  const hits: RuleSpan[] = [];
  for (const m of text.matchAll(PARTY_RECORD)) {
    const [start, end] = m.indices![1]!;
    if (identified.get(start) !== end) continue;
    const type = values.get(m.index + m[0].length);
    const label = m[2]!;
    const matches = label.includes("邮箱") ? type === "email"
      : label.includes("身份") ? type === "id_card" : type === "phone" || type === "landline";
    if (matches) hits.push({
      start, end, type: "name", track: "replace", codeLabel: "姓名",
      provenance: "rule", ruleId: "context.person.party-record",
    });
  }
  return hits;
}
