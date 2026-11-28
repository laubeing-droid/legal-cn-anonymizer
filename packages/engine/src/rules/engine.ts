// Rules runtime of the main + ner-worker layout. Ticket 2 replaced the
// skeleton stub with the merged-canon YAML: scan(text) -> deterministic
// spans, sorted by start, deduped to the longest non-overlapping match.
//
// The canon (rules/cn-canon-v1.yaml) carries the merged three-source
// taxonomy, the switch default matrix and the field-universe MECE ledger;
// loading/compilation/checksums live in canon.ts. Synthetic test material
// only, never real cases.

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

/** Scan with an explicitly loaded canon (test/audit entry). */
export function scanCanon(text: string, canon: Canon): RuleSpan[] {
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
      if (end > start) {
        let ok = true;
        if (rule.checksum && !CHECKSUMS[rule.checksum]!(text.slice(start, end))) {
          ok = false;
        }
        if (ok && rule.contextRe) {
          const lo = Math.max(0, start - rule.contextWindow);
          const hi = Math.min(text.length, end + rule.contextWindow);
          if (!rule.contextRe.test(text.slice(lo, hi))) ok = false;
        }
        if (ok && rule.rejectRe && rule.rejectRe.test(m[0])) ok = false;
        if (ok) {
          const category = canon.categories.get(rule.category)!;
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
      if (m[0].length === 0) rule.re.lastIndex += 1; // zero-width guard
    }
  }
  return dedupeLongest(hits);
}

/** Default entry: scan with the memoized default-matrix canon. */
export function runRules(text: string, options?: CanonLoadOptions): RuleSpan[] {
  const canon = loadCanon(options);
  return scanCanon(text, canon);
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
