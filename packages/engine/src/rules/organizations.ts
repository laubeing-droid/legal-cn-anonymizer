// Document-local proposals. Names are inferred from grammatical relationships
// and the document itself, never from a vendor list or a different matter.
import type { DetectedSpan } from "../engine.ts";
import type { Canon } from "./canon.ts";
import type { RuleSpan, ScanCanonOptions } from "./engine.ts";

// A model can drop the first character of a name, and a name can itself
// start with a verb. Only narrow when clause and model boundaries agree.
export function companyClauseStart(text: string, start: number, end: number, proposed?: number) {
  if (proposed === undefined || proposed <= start || end - proposed < 6) return start;
  const prefix = text.slice(start, proposed);
  const before = text.slice(Math.max(0, start - 12), start);
  const after = text.slice(end, end + 10);
  // A complete principal, a delegation verb and a payment by the agent.
  // The model must agree exactly. Never drop a verb-like name prefix alone.
  if (prefix === "委托" && /有限(?:责任)?公司$/.test(before) &&
      /^代(?:付|收|偿|缴|垫|为支付)/.test(after)) return proposed;
  if ((prefix === "元由" && /\d[ \t　]*$/.test(before) ||
       prefix === "由" && /\d[ \t　]*元$/.test(before)) &&
      /^代(?:收|付|偿|缴|垫)/.test(after)) return proposed;
  if (prefix === "核对" && /(?:^|[，,。；;])$/.test(before) &&
      /^的?(?:原始凭证|付款凭证|收款凭证|发票|回单)/.test(after)) return proposed;
  // Agency changes who ultimately paid or received the money. Require
  // the payment context AND a separate organization proposal. Even when
  // NER only saw a suffix, never trim any more than the agency marker.
  if (/^(?:系|乃|是)代/.test(prefix) && /元(?:整)?[，,；;]$/.test(before) &&
      /^(?:收取|代收|收款|支付|付款|垫付|偿还|缴纳|转交)/.test(after)) return start + 2;
  // Keep the linking verb in an employment clause. The same character
  // can begin a party's registered name when no job title follows.
  if (/^[为系是]$/.test(prefix) && /(?:原告|被告|申请人|上诉人|第三人)$/.test(before) &&
      /^的?(?:职员|职工|员工)/.test(after)) return proposed;
  if (/^(?:此人|其|本人|该员工|该人员)?(?:受雇于|就职于|任职于|供职于)$/.test(prefix)) return proposed;
  if (/^(?:(?:经营|营业|合作|租赁|合同)?期间)?(?:租用|购置|购入|采购|使用|保管)的[\p{Script=Han}]{1,10}(?:属|归属|属于|归属于)$/u.test(prefix)) return proposed;
  if (prefix === "对" && /^(?:要求|主张|提出|提交|申请|出具)/.test(after)) return proposed;
  if (prefix === "曾在" && /^(?:工作|任职|负责|就职|担任|从事)/.test(after)) return proposed;
  // The model can propose only the tail of the recipient. Remove the
  // deadline clause but keep every character of the company in scope.
  if (prefix.startsWith("日前向") && /\d{1,2}月\d{1,2}$/.test(before) &&
      /^(?:支付|移交|提交|交付|返还)/.test(after)) return start + 3;
  if (/^(?:双方|各方)一致(?:同意|约定|决定)由$/.test(prefix)) return proposed;
  if (prefix === "向" && /(?:有限公司|有限责任公司)$/.test(before) &&
      /^(?:支付|移交|提交|交付|返还|赔偿|清偿)/.test(after)) return proposed;
  if (prefix === "委托" && /(?:原告|被告|申请人|委托人|[甲乙丙丁]方)$/.test(before) &&
      /^(?:代为|办理|负责|代理)/.test(after)) return proposed;
  // The rule can absorb a whole introductory phrase before a named entity.
  // Keep the role and the operative verb only at a corroborated ORG start.
  if (prefix === "用人单位" && /(?:^|[，,。；;：:])$/.test(before) &&
      /^的?(?:人事|经理|主管|员工|职工|负责人|法定代表人|劳动合同)/.test(after)) return proposed;
  if (/^(?:原件|副本|原始凭证|合同原件|发票原件)由$/.test(prefix) &&
      /(?:^|[，,。；;])$/.test(before) && /^的?(?:财务|人事|经办人|工作人员|保管|保存|持有|提供)/.test(after)) return proposed;
  if (/^(?:我方|本所|现)?就[\p{Script=Han}]{1,12}事宜向(?:承租人|出租人|买受人|出卖人|债务人|债权人)?$/u.test(prefix) &&
      /(?:^|[，,。；;]|本所|我方|现)$/.test(before) && /^(?:发函|致函|送达|发出)/.test(after)) return proposed;
  if (/^(?:被执行人|申请执行人|执行申请人|托运人|承运人|收货人|发货人|出租人|承租人|买受人|出卖人)$/.test(prefix)) return proposed;
  if (/^请(?:冻结|扣留|查封)应?付给$/.test(prefix) && after.startsWith("的")) return proposed;
  if (/^(?:经|后经)$/.test(prefix) && /^(?:与|回复|审核|确认|转交|同意|批准|核实)/.test(after)) return proposed;
  if (/^由$/.test(prefix) && /^(?:出具|提供|于\d|负责|签署)/.test(after)) return proposed;
  if (/^日前向$/.test(prefix) && /\d$/.test(before) && /^(?:支付|移交|提交|交付|返还)/.test(after)) return proposed;
  if (/^(?:接受|受)$/.test(prefix) && /^的?(?:委托|委任|指派)/.test(after)) return proposed;
  if (/^(?:处理|解决|负责处理)?与$/.test(prefix) && /^(?:之间|的争议|签订|签署)/.test(after)) return proposed;
  if (/^(?:买入|卖出|购入|持有|认购)$/.test(prefix) && /^(?:的)?(?:股票|债券|股份|股权)/.test(after)) return proposed;
  if ((/^日(?:通过|从|向|由)$/.test(prefix) && /\d$/.test(before) ||
      /^(?:通过|从|向|由)$/.test(prefix) && /\d日$/.test(before)) &&
      /^(?:获赔|收到|取得|支付|收取|借入|汇入|买入|卖出|购入|出具|签发)/.test(after)) return proposed;
  if (!before || /[\s，。；：:）)]$/.test(before)) {
    if (/^(?:我在|本人在|我司|本公司|我方|(?:楼上|楼下|相邻|隔壁)商户)$/.test(prefix)) return proposed;
  }
  if (/^(?:致|敬致)$/.test(prefix) && (!before || /\n$/.test(before)) &&
      /^(?:[\p{Script=Han}]{1,5}部)?[：:]/u.test(after)) return proposed;
  return start;
}

const DECLARATION =
  /^[ \t]*[（(][ \t]*(?:以下简称为?|下称|简称为?|英文简称|hereinafter(?: referred to as)?)[ \t:：]*[“"「‘']?([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9&.-]{1,19})[”"」’']?[ \t]*[)）]/diu;
// Require a full token in a clause, rather than replacing two characters
// inside another party, a place or an ordinary expression.
const REFERENCE =
  /(?:^|[\s。，、,;；：:）)]|原告|被告|申请人|由|与|向|致|付给)([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9&-]{1,21}?)(?=应当|应向|应于|于\d|签订|签署|出具|履行|支付|付款|收取|提交|确认|主张|承担|的|与|[。，、,;；：:\s]|$)/dgu;
const AFFILIATIONS = [
  /(?:对接人|联系人|经办人|联络人|签收人)[ \t]*(?:是|为|[:：])[ \t]*([\p{Script=Han}]{2,8})的[ \t]*$/du,
  /(?:见了|会见了?|约见了?|拜访了?|联系[了过]?|对接了?|采访了?|致函)([\p{Script=Han}]{2,8})的(?:[\p{Script=Han}]{2,4})?(?:负责人|主管|总经理|董事长|法定代表人|总监|总裁|董事|合伙人)[ \t:：]*$/du,
];
// Legal roles and public institutions stay verbatim. Department endings
// alone are weak evidence and only veto the indirect affiliation heuristic.
const GENERIC =
  /(?:[甲乙丙丁]方|[甲乙丙丁某该本我贵]公司|当事人|原告|被告|第三人|申请人|代理人|律师|法院|检察院|仲裁委)|^(?:公司|集团|企业|一方|对方|双方|本方|我方|供应商|交易方|承包人|委托人|卖方|买方|客户|收款人|付款人|本院|[零〇一二三四五六七八九十百千万元年月日]+|party|seller|buyer|company)$/iu;
const COMMON_UNIT =
  /(?:项目|合同|协议|法务|负责人|同事|领导|部门|工作组|办公室|董事会|团队|小组|单位|总部|[部处组室厅局所]$)/u;

export function organizationReferences(
  text: string,
  canon: Canon,
  hits: readonly RuleSpan[],
  people: ScanCanonOptions["personSpans"],
): RuleSpan[] {
  if (!hits.length && !people?.length && !text.includes(" on ")) return [];
  const category = canon.categories.get("org_suffix");
  if (!category?.enabled || category.track === "keep") return [];
  const candidates: RuleSpan[] = [];
  const add = (start: number, end: number, kind: string) => {
    candidates.push({
      start,
      end,
      type: "org_suffix",
      track: category.track,
      codeLabel: category.label,
      provenance: "rule",
      ruleId: "context.org." + kind,
    });
  };
  const local = new Set<string>();
  for (const full of hits) {
    if (full.ruleId !== "org.suffix.cn" && full.ruleId !== "org.suffix.en") continue;
    const declaration = DECLARATION.exec(text.slice(full.end, full.end + 90));
    if (declaration && !GENERIC.test(declaration[1]!)) {
      const [a, b] = declaration.indices![1]!;
      add(full.end + a, full.end + b, "contract");
      local.add(declaration[1]!);
    }
    if (full.ruleId === "org.suffix.cn") {
      const stem = text.slice(full.start, full.end).replace(/(?:股份有限公司|有限责任公司|有限公司)$/u, "");
      if (stem.length < 2 || GENERIC.test(stem)) continue;
      // A two-character brand on its own may be an ordinary word. Require
      // an explicit declaration or 公司. Do not strip geography or industry.
      local.add(stem + "公司");
      if (stem.length >= 3) local.add(stem);
    }
  }
  if (local.size)
    for (const match of text.matchAll(REFERENCE)) {
      if (!local.has(match[1]!)) continue;
      const [a, b] = match.indices![1]!;
      add(a, b, "contract");
    }

  // The named employee must already have a complete PER boundary. Keep the
  // employee, role, department and company as separate reviewable fields.
  for (const person of people ?? []) {
    if (person.reviewRequired) continue;
    const base = Math.max(0, person.start - 44),
      prefix = text.slice(base, person.start);
    for (const pattern of AFFILIATIONS) {
      const match = pattern.exec(prefix);
      if (!match || GENERIC.test(match[1]!) || COMMON_UNIT.test(match[1]!)) continue;
      const [a, b] = match.indices![1]!;
      add(base + a, base + b, "affiliation");
    }
  }

  // The venue acronym must have an exchange/listing relation. "floor"
  // alone may be any storey, so also require a financial occupation.
  for (const match of text.matchAll(/\b(?:(?:listed|traded|quoted) on (?:the )?|on the )([A-Z]{2,8})\b/dg)) {
    const [a, b] = match.indices![1]!;
    if (match[0].startsWith("on the ")) {
      if (!/^ (?:trading )?floor\b/i.test(text.slice(b, b + 16))) continue;
      const clause = text
        .slice(Math.max(0, a - 110), a)
        .split(/[.!?;\r\n]/)
        .at(-1)!;
      if (!/\b(?:trader|broker|quant|dealer|market maker)\b/i.test(clause)) continue;
      if (/^(?:[A-Z]+TH|FIRST|SECOND|THIRD|TOP|MAIN|UPPER|GROUND|LOWER|SHOP|VIP)$/u.test(match[1]!)) continue;
    }
    add(a, b, "exchange");
  }
  return candidates;
}

// Layout variants have distinct reversible keys. Only link the printed
// labels for an unambiguous Chinese corporate name, never across distinct roles.
export function companyBase(surface: string): string | undefined {
  if (surface.length > 80 || !/[ \t　\n\r]/.test(surface)) return;
  const base = surface.replace(/[ \t　\n\r]/g, "");
  if (/^[\p{Script=Han}]{2,50}有限(?:责任)?公司$/u.test(base) &&
      !base.slice(0,-2).includes("公司")) return base;
}

// A complete name inside ONE physical cell can be split by the priority
// sweep where a suffix rule and a whole-cell NER proposal overlap. Rejoin
// just those pieces, before propagation or creation of physical frames.
export function joinCellCompanies(text: string, spans: DetectedSpan[],
  regions: readonly {start:number; end:number}[]): DetectedSpan[] {
  if (!spans.length) return spans;
  let i = 0;
  const result: DetectedSpan[] = [];
  for (const region of regions) {
    while (i < spans.length && spans[i]!.start < region.start) result.push(spans[i++]!);
    const first = spans[i];
    if (first?.start !== region.start || first.end >= region.end || first.type !== "org_suffix" ||
        first.track !== "replace" || !first.sourceSpans?.some(source =>
          source.start === region.start && source.end === region.end && source.type === "org_suffix")) continue;
    const value = text.slice(region.start, region.end);
    if (!companyBase(value)) continue;
    let j = i + 1, end = first.end;
    while (j < spans.length && end < region.end) {
      const next = spans[j]!;
      if (next.type !== first.type || next.role !== first.role || next.track !== first.track ||
          next.start < end || next.end > region.end || /[^ \t\n\r　]/.test(text.slice(end, next.start))) break;
      end = next.end;
      j++;
    }
    if (end !== region.end) continue;
    result.push({...first, end, reviewRequired:true,
      sourceSpans:spans.slice(i,j).flatMap(s => s.sourceSpans ?? [])});
    i = j;
  }
  return result.concat(spans.slice(i));
}
