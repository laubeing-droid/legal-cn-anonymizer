// Rules-engine hook point (the rules runtime of the main + ner-worker
// layout). The production ruleset — merged canon YAML plus the default
// switch matrix — is ticket 2; this module only fixes the seam the pipeline
// consumes: scan(text) -> deterministic spans, sorted by start, deduped to
// the longest non-overlapping match.
//
// The stub ruleset below is synthetic and exists only so the skeleton runs
// end to end (CLI smoke) before ticket 2 lands. All patterns are generic
// deterministic regexes; synthetic test material only, never real cases.

import type { Track } from "../modes.ts";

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

interface StubRule {
  ruleId: string;
  type: string;
  track: Track;
  codeLabel: string;
  pattern: RegExp;
}

// Stub ruleset — replaced wholesale by the merged YAML canon (ticket 2).
const STUB_RULES: readonly StubRule[] = [
  {
    ruleId: "stub.phone",
    type: "phone",
    track: "mask",
    codeLabel: "电话号码",
    pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  },
  {
    ruleId: "stub.id_card",
    type: "id_card",
    track: "mask",
    codeLabel: "身份证号",
    pattern:
      /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g,
  },
  // Case numbers stay on the leave track (owner call: keep by default).
  {
    ruleId: "stub.case_no",
    type: "case_no",
    track: "keep",
    codeLabel: "案号",
    pattern: /（\d{4}）[\u4e00-\u9fa5]{1,10}\d{1,5}号/g,
  },
];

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

export function runRules(text: string): RuleSpan[] {
  const hits: RuleSpan[] = [];
  for (const rule of STUB_RULES) {
    rule.pattern.lastIndex = 0;
    for (let m = rule.pattern.exec(text); m !== null; m = rule.pattern.exec(text)) {
      hits.push({
        start: m.index,
        end: m.index + m[0].length,
        type: rule.type,
        track: rule.track,
        provenance: "rule",
        ruleId: rule.ruleId,
        codeLabel: rule.codeLabel,
      });
      if (m[0].length === 0) rule.pattern.lastIndex += 1; // zero-width guard
    }
  }
  return dedupeLongest(hits);
}
