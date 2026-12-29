// A paired field label is evidence about these two physical cells only.
// Never concatenate arbitrary neighbours or propagate the inference through
// the representative-text cache. Keep each proposal independently editable.
import type { DetectedSpan } from "../engine.ts";

interface Fragment { heading: string; text: string; start: number }
interface Field { start: number; end: number }

const header = /^((?:[\p{Script=Han}]{0,8}(?:单位|公司|企业|机构|组织|履约方|合同方|签约方|交易方|甲方|乙方))(?:名称|全称))[（(](上|下|前|后|上半|下半|前半|后半|1|2|一|二)[）)]$/u;
const nextPart = new Map([["上","下"],["前","后"],["上半","下半"],["前半","后半"],["1","2"],["一","二"]]);
const fieldLabel = /(?:名称|全称|姓名|联系人|签收人|负责人|经办人|代理人|金额|日期|电话|地址|编号|单位|列次|备注|第[一二三四五六七八九十]列)(?:[（(][^）)]{1,8}[）)])?$/u;
const terminal = /(?:有限责任公司|股份有限公司|有限公司|合伙企业|个人独资企业)$/u;
const nonName = /公司|企业|联系人|签收人|负责人|代理人|姓名|金额|日期|收款人|付款人|代表人|[〇零一二三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]+[年月日号元圆圓角分]|^[〇零一二三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億整]+$/u;

function position(f: Fragment) {
  // Formula caches and non-cell stories are never field labels or values.
  const m = /^\n\n【工作表 (\d+)!([A-Z]+)(\d+)】\n$/.exec(f.heading);
  if (!m) return;
  let col = 0;
  for (const c of m[2]!) col = col * 26 + c.charCodeAt(0) - 64;
  return { sheet: m[1]!, row: Number(m[3]), col };
}

export function splitOrganizationFields(fragments: readonly Fragment[]): Field[] {
  const labels = new Map<string, { sheet: string; row: number; col: number; stem: string; part: string }>();
  const key = (sheet: string, row: number, col: number) => sheet + "/" + row + "/" + col;
  for (const f of fragments) {
    if (f.text.length > 36 || !/[）)]/u.test(f.text)) continue;
    const m = header.exec(f.text.replace(/[ \t　]/gu, ""));
    const p = m && position(f);
    if (m && p) labels.set(key(p.sheet,p.row,p.col), {...p, stem:m[1]!, part:m[2]!});
  }
  if (!labels.size) return [];
  const columns = new Set(Array.from(labels.values(),p => key(p.sheet,0,p.col)));
  const values = new Map<string, Fragment>();
  for (const f of fragments) {
    const p = position(f);
    if (p && columns.has(key(p.sheet,0,p.col))) values.set(key(p.sheet,p.row,p.col), f);
  }
  const fields: Field[] = [];
  for (const {sheet,row,col,stem,part} of labels.values()) {
    const other = labels.get(key(sheet,row,col+1));
    if (!other || other.stem !== stem || other.part !== nextPart.get(part)) continue;
    // Walk consecutive data rows. A missing cell (including an excluded
    // formula cache) or a new column label terminates this header's scope.
    for (let r = row + 1; ; r++) {
      const left = values.get(key(sheet,r,col));
      const right = values.get(key(sheet,r,col+1));
      if (!left?.text.trim() || !right?.text.trim()
          || [left,right].some(f => fieldLabel.test(f.text.replace(/[ \t　]/gu,"")))) break;
      if (!/^[\p{Script=Han}]{2,24}$/u.test(left.text)
          || !/^[\p{Script=Han}]{1,28}$/u.test(right.text)) continue;
      const combined = left.text + right.text;
      const suffix = terminal.exec(combined);
      if (!suffix || suffix.index < 2 || nonName.test(left.text)
          || nonName.test(combined.slice(0,suffix.index))) continue;
      for (const f of [left,right]) fields.push({start:f.start, end:f.start + f.text.length});
    }
  }
  return fields.sort((a,b) => a.start - b.start);
}

// Explicit cross-cell terms, local detections and protected facts retain
// their original ranges and precedence. Only suggest uncovered characters.
export function includeSplitOrganizations(spans: DetectedSpan[], fields: readonly Field[]): DetectedSpan[] {
  if (!fields.length) return spans;
  const additional: DetectedSpan[] = [];
  const add = (start: number, end: number) => additional.push({
    start, end, type:"org_suffix", track:"replace", provenance:"ruleOverride",
    ruleId:"org.splitCell", reviewRequired:true, role:null, codeLabel:"跨格机构片段",
  });
  let i = 0;
  for (const field of fields) {
    while (i < spans.length && spans[i]!.end <= field.start) i++;
    let cursor = field.start;
    for (let j = i; j < spans.length && spans[j]!.start < field.end; j++) {
      const existing = spans[j]!;
      if (existing.start > cursor) add(cursor,existing.start);
      cursor = Math.max(cursor,existing.end);
    }
    if (cursor < field.end) add(cursor,field.end);
  }
  return spans.concat(additional).sort((a,b) => a.start - b.start);
}
