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

import type { Track } from "../modes.ts";
import {
  idCardChecksumValid,
  ipv4Valid,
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
  /** Ticket F3: set only on checksum-mismatch candidates ("id_checksum_mismatch")
   *  — the named low-confidence keep-track review candidate. */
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
  return span.reason === CHECKSUM_CANDIDATE_REASON;
}

/** Longest-non-overlapping dedupe where confirmed spans win overlaps;
 *  checksum candidates (F3, low confidence) only fill the gaps — a candidate
 *  never suppresses a confirmed hit, and two candidates still dedupe to the
 *  longest. Returned list is sorted by start. */
export function dedupeConfirmedFirst<T extends { start: number; end: number }>(
  spans: readonly T[],
  isCandidate: (s: T) => boolean,
): T[] {
  const confirmed = dedupeLongest(spans.filter((s) => !isCandidate(s)));
  const candidates = dedupeLongest(spans.filter(isCandidate)).filter(
    (c) => !confirmed.some((h) => c.start < h.end && h.start < c.end),
  );
  return [...confirmed, ...candidates].sort((a, b) => a.start - b.start);
}

export interface ScanCanonOptions {
  /** Ticket F3: emit a GB11643 checksum failure as a named keep-track
   *  candidate (id_checksum_mismatch) instead of silently rejecting it.
   *  Other checksum families (GB 32100 / Luhn / IPv4) keep the silent
   *  reject — the ruling is scoped to 身份证校验位. */
  checksumCandidates?: boolean;
  /** Existing NER PER candidates: evidence for an unlabelled person/clause boundary. */
  personSpans?: readonly { start: number; end: number }[];
}

/** Scan with an explicitly loaded canon (test/audit entry). */
export function scanCanon(
  text: string,
  canon: Canon,
  options?: ScanCanonOptions,
): RuleSpan[] {
  const hits: RuleSpan[] = [];
  for (const rule of canon.rules) {
    if (!canon.categories.get(rule.category)?.enabled) continue;
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(text); m !== null; m = rule.re.exec(text)) {
      const fullStart = m.index;
      const fullEnd = m.index + m[0].length;
      let start = fullStart;
      let end = fullEnd;
      if (rule.group > 0 && m[rule.group] !== undefined) {
        const value = m[rule.group] as string;
        const offset = m[0].indexOf(value);
        if (offset >= 0 && value.length > 0) {
          start = fullStart + offset;
          end = start + value.length;
        }
      }
      if (rule.id === "org.suffix.cn") {
        // Role/clause prefixes belong to the person/context, not the company.
        const value = text.slice(start, end);
        const boundary = /(?:(?:被申请人|申请人|被上诉人|上诉人|原告|被告|第三人)[\u4e00-\u9fa5]{2,4}(?:被|与|及)|(?:被申请人|申请人|被上诉人|上诉人|原告|被告|第三人))/.exec(value);
        if (boundary && value.length - boundary.index - boundary[0].length >= 6) {
          start += boundary.index + boundary[0].length;
        } else {
          const person = options?.personSpans?.find(span => span.start >= start && span.end < end && /[被与及]/.test(text[span.end]) && end - span.end - 1 >= 6);
          if (person) start = person.end + 1;
        }
      }
      if (end > start) {
        let checksumFailed = false;
        if (rule.checksum && !CHECKSUMS[rule.checksum]!(text.slice(start, end))) {
          checksumFailed = true;
        }
        let guardsPass = true;
        if (guardsPass && rule.contextRe) {
          const lo = Math.max(0, start - rule.contextWindow);
          const hi = Math.min(text.length, end + rule.contextWindow);
          if (!rule.contextRe.test(text.slice(lo, hi))) guardsPass = false;
        }
        if (guardsPass && rule.rejectRe && rule.rejectRe.test(m[0])) guardsPass = false;
        if (guardsPass) {
          const category = canon.categories.get(rule.category)!;
          if (checksumFailed) {
            // Ticket F3: GB11643 checksum mismatch on a pattern-passing,
            // guard-passing match = named candidate (keep track, human
            // review); guards still veto — only the checksum itself may
            // demote a match to a candidate, nothing else.
            if (options?.checksumCandidates === true && rule.checksum === "id_card") {
              hits.push({
                start,
                end,
                type: rule.category,
                track: "keep", // 不遮不改写原文，交人审
                provenance: "rule",
                ruleId: rule.id,
                codeLabel: category.label,
                reason: CHECKSUM_CANDIDATE_REASON,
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
  return dedupeConfirmedFirst(hits, isChecksumCandidate);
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
  for (const rule of canon.rules) {
    if (rule.category !== category) continue;
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(text); m !== null; m = rule.re.exec(text)) {
      const fullStart = m.index;
      const fullEnd = m.index + m[0].length;
      let start = fullStart;
      let end = fullEnd;
      if (rule.group > 0 && m[rule.group] !== undefined) {
        const value = m[rule.group] as string;
        const offset = m[0].indexOf(value);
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
