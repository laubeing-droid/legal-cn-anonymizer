// Rules runtime of the main + ner-worker layout. Ticket 2 replaced the
// skeleton stub with the merged-canon YAML: scan(text) -> deterministic
// spans, sorted by start, deduped to the longest non-overlapping match.
//
// The canon (rules/cn-canon-v1.yaml) carries the merged three-source
// taxonomy, the switch default matrix and the field-universe MECE ledger;
// loading/compilation/checksums live in canon.ts. Synthetic test material
// only, never real cases.
//
// Ticket F3 (owner ruling on ledger row A3): a GB11643 checksum FAILURE on an
// id-shaped match is no longer a silent rejection. Opt-in per scan
// ({checksumCandidates: true}), the suspect string is emitted as a named
// low-confidence candidate span (reason "id_checksum_mismatch", keep track —
// the surface stays untouched and the human decides in the review loop).
// Default scans stay confirmed-only, so the delivery-check rescan, the
// fixture suite and the header preconditions keep their exact pre-F3 power.

import { companyClauseStart, organizationReferences } from "./organizations.ts";
import { namedProjects } from "./projects.ts";
import { contextualCandidates, opposingPartyNames, partyRecords } from "./context.ts";
import type { Track } from "../modes.ts";
import {
  idCardChecksumValid,
  ipv4Valid,
  ipv6Valid,
  birthDateValid,
  loadCanon,
  luhnValid,
  usccChecksumValid,
  type Canon,
  type CanonLoadOptions,
} from "./canon.ts";

export interface RuleSpan {
  start: number;
  end: number;
  type: string; // field-class key, e.g. "phone"
  track: Track; // default track for the field class
  provenance: "rule";
  ruleId: string;
  codeLabel: string; // label used to build alias codes, e.g. "电话号码"
  /** Reason for an ambiguous rule match. The track still determines the proposed action. */
  reason?: string;
}

export interface RuleEngine {
  scan(text: string): RuleSpan[];
}

const CHECKSUMS: Record<string, (v: string) => boolean> = {
  id_card: idCardChecksumValid,
  uscc: usccChecksumValid,
  luhn: luhnValid,
  ipv4: ipv4Valid,
  ipv6: ipv6Valid,
  birth_date: birthDateValid,
};

// Keep the longest span per position; later overlapping hits are dropped so
// downstream replacement always sees a sorted, disjoint span list.
export function dedupeLongest<T extends { start: number; end: number }>(
  spans: readonly T[],
): T[] {
  const sorted = [...spans].sort(
    (a, b) => a.start - b.start || b.end - b.start - (a.end - a.start),
  );
  const out: T[] = [];
  let lastEnd = -1;
  for (const span of sorted) {
    if (span.start >= lastEnd) {
      out.push(span);
      lastEnd = span.end;
    }
  }
  return out;
}

// Ticket F3: the named low-confidence candidate for a GB11643 checksum
// mismatch (owner ruling: 不删，转人工复核候选 — never silently rejected,
// never masked by default; the review loop decides).
export const CHECKSUM_CANDIDATE_REASON = "id_checksum_mismatch";

export function isChecksumCandidate(span: { reason?: string }): boolean {
  return span.reason === CHECKSUM_CANDIDATE_REASON || span.reason === "birth_date_invalid_calendar";
}

/** Longest-non-overlapping dedupe where confirmed spans win overlaps;
 *  checksum candidates (F3, low confidence) only fill the gaps — a candidate
 *  never suppresses a confirmed hit, and two candidates still dedupe to the
 *  longest. Returned list is sorted by start. */
export function dedupeConfirmedFirst<T extends { start: number; end: number; reason?: string; type?: string }>(
  spans: readonly T[],
  isCandidate: (s: T) => boolean,
): T[] {
  // A generic legal-date keep match must not suppress an explicitly invalid birthday review.
  const invalidBirthdays = spans.filter((s) => s.reason === "birth_date_invalid_calendar");
  const confirmed = dedupeLongest(spans.filter((s) => !isCandidate(s) && !(
    s.type === "date" && invalidBirthdays.some(c => c.start < s.end && s.start < c.end)
  )));
  const candidates = dedupeLongest(spans.filter(isCandidate)).filter(
    (c) => !confirmed.some((h) => c.start < h.end && h.start < c.end),
  );
  return [...confirmed, ...candidates].sort((a, b) => a.start - b.start);
}

export interface ScanCanonOptions {
  /** Priority-chain producer needs every real signal before interval arbitration. Default keeps legacy dedupe. */
  retainOverlaps?: boolean;
  /** Emit GB11643 checksum failures or impossible birthday calendar values as named review candidates.
   *  Other checksum families retain their existing confirmed-only behavior. */
  checksumCandidates?: boolean;
  /** Existing NER PER candidates: evidence for an unlabelled person/clause boundary. */
  personSpans?: readonly { start: number; end: number; reviewRequired?: boolean }[];
  /** Real ORG boundaries allow a KEEP institutional suffix to identify its full name. */
  organizationSpans?: readonly { start: number; end: number }[];
}

/** Scan with an explicitly loaded canon (test/audit entry). */
export function scanCanon(
  text: string,
  canon: Canon,
  options?: ScanCanonOptions,
): RuleSpan[] {
  const hits: RuleSpan[] = [];
  const starts = new Map<number, number>();
  for (const org of options?.organizationSpans ?? []) {
    starts.set(org.end, Math.min(starts.get(org.end) ?? org.start, org.start));
  }
  // Fullwidth digits map one UTF16 unit to one unit; original text/offsets stay intact.
  const scanText = text.replace(/[０-９]/g, digit => String.fromCharCode(digit.charCodeAt(0) - 0xff10 + 0x30));
  for (const rule of canon.rules) {
    if (!canon.categories.get(rule.category)?.enabled) continue;
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(scanText); m !== null; m = rule.re.exec(scanText)) {
      const fullStart = m.index;
      const fullEnd = m.index + m[0].length;
      let start = fullStart;
      let end = fullEnd;
      if (rule.group > 0 && m[rule.group] !== undefined) {
        const value = m[rule.group] as string;
        const offset = m.indices?.[rule.group] ? m.indices[rule.group]![0] - fullStart : m[0].indexOf(value);
        if (offset >= 0 && value.length > 0) {
          start = fullStart + offset;
          end = start + value.length;
        }
      }
      // The optional currency prefix also allows leading whitespace. In a
      // workbook the newline immediately before the first digit belongs to
      // the locator, not the amount. Retaining it forced full-workbook NER
      // fallback and made a reviewed amount impossible to write back.
      if (rule.id === "money.arabic") {
        while (start < end && /\s/u.test(scanText[start]!)) start++;
      }
      // A generic industry label by itself is a role. Named insurers,
      // express mandates and independent model evidence stay active.
      if (rule.id === "org.insurance" && text.slice(start, end) === "保险公司") continue;
      if (rule.id === "org.suffix.cn") {
        // A separately recognized law firm is dispositioned by its own
        // rule. Keep the company matcher out of the prior firm's text.
        const company = starts.get(end);
        if (company && company > start + 5) {
          const mandate = /律师事务所(接受|受)$/.exec(text.slice(start, company));
          if (mandate && starts.has(company - mandate[1]!.length) &&
              /^(?:[（(](?:下称|简称|以下简称)[^()（）\r\n]{1,24}[)）])?的?委托/.test(text.slice(end,end+40))) start = company;
        }
        // A greedy suffix match can swallow both parties. Require separate
        // NER evidence and two complete company forms before splitting.
        const second = starts.get(end);
        if (second && second > start + 6 && end - second >= 6 &&
            /有限(?:责任)?公司[与及和或向]$/.test(text.slice(start, second)) &&
            starts.has(second - 1) && starts.get(second - 1)! >= start) {
          end = second - 1;
          rule.re.lastIndex = second;
        }
        // Role/clause prefixes belong to the person/context, not the company.
        const role = /^(?:[甲乙丙丁]方(?:可(?:另行?)?委托)?)/.exec(text.slice(start,end));
        if (role && end-start-role[0].length >= 6 &&
            (start === 0 || /[\s，。：；、]$/.test(text[start-1]!) || text.slice(start-2,start)==="公司") &&
            (starts.get(end)??0) >= start+role[0].length) start+=role[0].length;
        const value = text.slice(start, end);
        const brokerage = value.startsWith("经") && /^(?:居间|介绍|撮合|调解|见证|担保|代理)/.test(text.slice(end));
        const boundary = /(?:^(?:(?:双方|各方)?(?:同意|约定|决定|委托|指定)由)|^(?:[据由与及和向或]|根据)?(?:发包人|承包人|分包人|建设单位|施工单位)(?:为|系|是)?|^(?:栏|处)?(?:加盖了?|盖有|盖上|盖具)|(?:签约方|收款方|付款方|收款单位|付款单位|委托人|受托人|债权人|债务人|[甲乙丙丁]方)[为系是]|(?:被申请人|申请人|被上诉人|上诉人|原告|被告|第三人)[\u4e00-\u9fa5]{2,4}(?:被|与|及)|(?:被申请人|申请人|被上诉人|上诉人|原告|被告|第三人))/.exec(value);
        if (brokerage && value.length >= 7) {
          start++;
        } else if (boundary && value.length - boundary.index - boundary[0].length >= 6) {
          start += boundary.index + boundary[0].length;
        } else {
          const person = options?.personSpans?.find(span => span.start >= start && span.end < end && /[被与及]/.test(text[span.end]) && end - span.end - 1 >= 6);
          if (person) start = person.end + 1;
        }
      }
      if (rule.id === "org.suffix.cn" || rule.id === "org.insurance" || rule.id === "org.securities") {
        start = companyClauseStart(scanText, start, end, starts.get(end));
        // A named branch belongs to its full registered name. Require the
        // model to agree on both ends, never attach an unrelated next firm.
        const branch = /^[\p{Script=Han}]{0,8}(?:分公司|支公司)/u.exec(scanText.slice(end, end + 11));
        if (branch && starts.get(end + branch[0].length) === start) end += branch[0].length;
      }
      if (["org.court", "org.procuratorate", "org.police", "org.public_authority", "org.law_firm", "org.arbitration"].includes(rule.id)) {
        const org = options?.organizationSpans?.find(span => span.start <= start && span.end === end);
        if (org) {
          const prefix = text.slice(org.start, start);
          if (/^[\p{Script=Han}A-Za-z·（）()\s]{0,40}$/u.test(prefix) && !/(?:原告|被告|申请人|代理人|有限公司|股份公司|[与及，。；：:\n])/.test(prefix)) start = org.start;
        }
      }
      // A blank role often survives OCR after masking. A new labelled
      // field is not the person's name. Do not classify it as private,
      // or let the judicial KEEP suppress the next identifier. Restart
      // at that label so two successive roles can still be recognized.
      if ((rule.id === "org.rep.label" || rule.id === "court.actor.label") &&
          /^(?:手机(?:号码?)?|电话(?:号码?)?|联系电话|联系方式|邮箱|电子邮箱|身份证(?:件)?(?:号码?)?|地址|住址|户籍地址|送达地址|开户行|银行账号|银行卡号|统一社会信用代码|(?:验收|签署|付款|开庭|签订|交付|生效)?日期|(?:合同|支付|应付|付款|结算)?金额|(?:待付|应付)?尾款|法定代表人|负责人|经营者|代表人|清算组负责人|审判长|审判员|书记员|代理律师|律师)[ \t　]*[:：]/u.test(scanText.slice(start, end))) {
        rule.re.lastIndex = start;
        continue;
      }
      if (rule.id === "court.actor.label") {
        const person = options?.personSpans?.find(span => span.start === start && span.end <= end);
        if (person) end = person.end;
        // In transcripts this is a speaker label. The utterance can
        // include names, even when they are inside Chinese quotation marks.
        else if (/[“”「」‘’"？?！!]|^(?:请|现在|下面|双方|本庭|证人).{4}/.test(text.slice(start, end))) {
          end = start;
        }
      }
      if (rule.id === "addr.label.colon" || rule.id === "addr.label.zai") {
        if (!/[^\s\u200b]/.test(scanText.slice(start, end))) end = start;
        const nextField = /[,;]\s*(?:[\u4e00-\u9fa5]{0,6}日期|[\u4e00-\u9fa5]{0,6}金额)\s*(?:[:：为是]|(?=\d|人民币|￥|¥))/.exec(scanText.slice(start, end));
        if (nextField) end = start + nextField.index;
      }
      if (rule.id === "org.rep.label" || rule.id === "court.actor.label") {
        const nextField = /[,;]\s*[\u4e00-\u9fa5A-Za-z]{1,12}\s*[:：]/.exec(scanText.slice(start, end));
        if (nextField) end = start + nextField.index;
      }
      if (end > start) {
        let checksumFailed = false;
        const checksumValue = rule.id === "bank.card.folded.guide" ? scanText.slice(start, end).replace(/[\s\u200b\ufeff]/g, "") : scanText.slice(start, end);
        if (rule.checksum && !CHECKSUMS[rule.checksum]!(checksumValue)) {
          checksumFailed = true;
        }
        let guardsPass = true;
        if (guardsPass && rule.contextRe) {
          const lo = Math.max(0, start - rule.contextWindow);
          const hi = Math.min(text.length, end + rule.contextWindow);
          if (!rule.contextRe.test(scanText.slice(lo, hi))) guardsPass = false;
        }
        if (guardsPass && rule.rejectRe && rule.rejectRe.test(m[0])) guardsPass = false;
        if (guardsPass) {
          const category = canon.categories.get(rule.category)!;
          if (checksumFailed) {
            // Invalid identifier checksum / impossible birthday remains a review candidate.
            if (options?.checksumCandidates === true && (rule.checksum === "id_card" || rule.checksum === "birth_date")) {
              hits.push({
                start,
                end,
                type: rule.category,
                track: "keep", // 不遮不改写原文，交人审
                provenance: "rule",
                ruleId: rule.id,
                codeLabel: category.label,
                reason: rule.checksum === "id_card" ? CHECKSUM_CANDIDATE_REASON : "birth_date_invalid_calendar",
              });
            }
          } else {
            hits.push({
              start,
              end,
              type: rule.category,
              track: category.track,
              provenance: "rule",
              ruleId: rule.id,
              codeLabel: category.label,
            });
          }
        }
      }
      if (m[0].length === 0) rule.re.lastIndex += 1; // zero-width guard
    }
  }
  // A role label protects the actor's name, not a following independently detected identifier.
  for (const actor of hits.filter(hit => hit.ruleId === "court.actor.label")) {
    const identifier = hits.filter(hit => (hit.track === "mask" || hit.reason !== undefined) && hit.start > actor.start && hit.start < actor.end).sort((a, b) => a.start - b.start)[0];
    if (identifier) actor.end = identifier.start;
  }
  // Trim only a proven monetary/date clause, never an assumed two/three-character name.
  for (const hit of hits.filter(hit => hit.ruleId === "org.rep.label")) {
    const boundary = hits.filter(keep => keep.track === "keep" && keep.start > hit.start && keep.start < hit.end && (
      keep.type === "money" && /(?:欠款|金额|支付|赔偿)\s*$/.test(scanText.slice(hit.start, keep.start)) ||
      keep.type === "date" && /(?:于|在|日期[:：]?)\s*$/.test(scanText.slice(hit.start, keep.start))
    )).sort((a, b) => a.start - b.start)[0];
    if (boundary) hit.end = boundary.start;
  }
  // Labels without colons and suffix-style lawyer declarations use real PER boundaries.
  let priorJudgeEnd = -1;
  for (const person of options?.personSpans ?? []) {
    const prefix = text.slice(Math.max(0, person.start - 30), person.start);
    // A signature line may put two panel members under one printed title.
    // Require distinct PER hits, a same-line separator and an end of line.
    const panelMember = priorJudgeEnd >= 0 && priorJudgeEnd < person.start && person.start - priorJudgeEnd <= 8 &&
      /^[ \t　、]+$/.test(text.slice(priorJudgeEnd, person.start)) &&
      /^[ \t　]*(?:\r?\n|$)/.test(text.slice(person.end));
    priorJudgeEnd = /(?:审判员|人民陪审员)[ \t　:：]*$/.test(prefix) ? person.end : -1;
    const judicial = /(?:审判长|审判员|代理审判员|助理审判员|人民陪审员|书记员|检察员|公诉人|承办检察员|承办法官|主审法官|执行法官|执行员|律师)\s*[:：]?\s*$/.test(prefix);
    const lawyer = /(?:委托诉讼代理人|诉讼代理人|委托代理人)\s*[:：]?\s*$/.test(prefix) && /^[，,（(]\s*[^，。；\n]{0,50}律师(?:[，。；\s）)]|$)/.test(text.slice(person.end, person.end + 70));
    const category = canon.categories.get("court_actor");
    if ((judicial || lawyer || panelMember) && category?.enabled && category.track === "keep") hits.push({start:person.start,end:person.end,type:"court_actor",track:"keep",provenance:"rule",ruleId:"court.actor.ner-role",codeLabel:category.label});
  }
  for (const hit of organizationReferences(text, canon, hits, options?.personSpans)) hits.push(hit);
  for (const hit of namedProjects(text)) hits.push(hit);
  for (const hit of opposingPartyNames(text)) hits.push(hit);
  for (const hit of partyRecords(text, options?.personSpans ?? [], hits)) hits.push(hit);
  // OCR can drop a digit or read the leading region digit as zero.
  // Only propose a malformed number after an explicit identity label.
  // A normal GB11643 match (including a checksum dispute) keeps its own decision.
  const idCard = canon.categories.get("id_card");
  if (idCard?.enabled && options?.checksumCandidates && scanText.includes("身份")) {
    const seen = new Set(hits.filter(h => h.type === "id_card").map(h => h.start));
    const guide = /(?:身份证|公民身份)[ \t]*[，,、]?[ \t]*(?:证件)?(?:号码?|编号)?[ \t:：为是]{0,6}(?:\r?\n[ \t]{0,4})?/gu;
    for (const cue of scanText.matchAll(guide)) {
      const start = cue.index + cue[0].length;
      if (seen.has(start)) continue;
      const value = /^\d(?:[ \u200b\ufeff]{0,2}(?:\r?\n[ ]{0,4})?\d){13,16}[ \u200b\ufeff]{0,2}[\dXxＸｘ](?=$|[，。；、,;）)\r\n]|[ \t]+(?![ \t\d元万亿]))/u.exec(scanText.slice(start, start + 150))?.[0];
      if (!value) continue;
      hits.push({start, end: start + value.length, type: "id_card", track: idCard.track, provenance: "rule",
        ruleId: "context.id.document", codeLabel: idCard.label, reason: "id_format_uncertain"});
    }
  }
  // Nonstandard prefixes and broken rows in contact lists are review
  // proposals only. Do not join arbitrary digits across fields.
  const phone = canon.categories.get("phone");
  if (phone?.enabled) {
    const located = new Set(hits.filter(h => h.type === "phone").map(h => h.start));
    for (const m of scanText.matchAll(/(?:手机(?:号码?)?|联系电话|电话号码|联系方式|电话)[ \t:：为是]*|[｜|\t]/gu)) {
      const start = m.index + m[0].length;
      if (scanText[start] !== "1" || located.has(start)) continue;
      if (m[0].length === 1 && !/(?:联系方式|联系电话|手机号码?)/.test(scanText.slice(Math.max(0, start - 180), start))) continue;
      const number = /^1(?:[ \u200b-]{0,2}(?:\r?\n[ ]{0,4})?\d){10}(?=$|[\r\n｜|，。；、,;）)]|[ \t]+(?![ \t\d元万亿]))/u.exec(scanText.slice(start, start + 90))?.[0];
      if (!number || /^1[3-9]\d{9}$/.test(number) || (m[0].length === 1 && !/\s|-/.test(number))) continue;
      const end = start + number.length;
      hits.push({ start, end, type: "phone", track: phone.track, provenance: "rule",
        ruleId: "context.phone.contact", codeLabel: phone.label, reason: "contact_number_uncertain" });
    }
  }
  for (const cue of contextualCandidates(text, canon)) {
    // Do not relabel the model as a rule when it already covers this name.
    if (cue.type === "name" && options?.personSpans?.some(p => p.start <= cue.start && cue.end <= p.end)) continue;
    hits.push(cue);
  }
  return options?.retainOverlaps ? hits : dedupeConfirmedFirst(hits, isChecksumCandidate);
}

/** Default entry: scan with the memoized default-matrix canon. */
export function runRules(
  text: string,
  options?: CanonLoadOptions,
  scanOptions?: ScanCanonOptions,
): RuleSpan[] {
  const canon = loadCanon(options);
  return scanCanon(text, canon, scanOptions);
}

// Ticket 10 header semantics (ledger B6/A13): a semantic column's header IS
// the context, so the per-category structural scan runs the category's rule
// regexes WITHOUT the checksum/context/reject guards — a header-named column
// masks structurally-shaped values anyway (station-3 tier 1 deterministic
// hit; mask-first on hesitation). The caller decides category enablement.
export function scanCategoryStructural(
  text: string,
  canon: Canon,
  category: string,
): RuleSpan[] {
  const categoryMeta = canon.categories.get(category);
  const hits: RuleSpan[] = [];
  const scanText = text.replace(/[０-９]/g, digit => String.fromCharCode(digit.charCodeAt(0) - 0xff10 + 0x30));
  for (const rule of canon.rules) {
    if (rule.category !== category) continue;
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(scanText); m !== null; m = rule.re.exec(scanText)) {
      const fullStart = m.index;
      const fullEnd = m.index + m[0].length;
      let start = fullStart;
      let end = fullEnd;
      if (rule.group > 0 && m[rule.group] !== undefined) {
        const value = m[rule.group] as string;
        const offset = m.indices?.[rule.group] ? m.indices[rule.group]![0] - fullStart : m[0].indexOf(value);
        if (offset >= 0 && value.length > 0) {
          start = fullStart + offset;
          end = start + value.length;
        }
      }
      if (end > start) {
        hits.push({
          start,
          end,
          type: rule.category,
          track: categoryMeta?.track ?? "mask",
          provenance: "rule",
          ruleId: rule.id,
          codeLabel: categoryMeta?.label ?? category,
        });
      }
      if (m[0].length === 0) rule.re.lastIndex += 1; // zero-width guard
    }
  }
  return dedupeLongest(hits);
}
