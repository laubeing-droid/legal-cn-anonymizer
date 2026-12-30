import type { GateResult } from "./verify.ts";
// Utility multisets (our own old-repo mechanism, ported): mechanical extraction
// of money amounts and legal event dates, stripping commas and matched whitespace.
const MONEY_RE =
  /(?:(?:[+−－＋-]|(?:(?<!\p{Script=Han})|(?<=(?:金额|余额)\s*[:：为是]?\s*))[负正])\s*)?(?:(?:(?:人民币|￥|¥|RMB)\s*(?:[+−－＋负正-]\s*)?)?(?:[0-9][0-9,，]*(?:\.[0-9]+)?\s*(?:万|亿)?元(?:整)?|[零〇一二三四五六七八九十百千万亿点壹贰叁肆伍陆柒捌玖拾佰仟]+(?:万元整|亿元整|元整|万元|亿元|元))|(?:USD|EUR|GBP|JPY|CNY)\s?(?:[+−－＋负正-]\s*)?[0-9][0-9,]*(?:\.[0-9]{1,2})?|[$€£]\s?(?:[+−－＋负正-]\s*)?[0-9][0-9,]*(?:\.[0-9]{1,2})?)/gu;
const DATE_VALUE = String.raw`[0-9]{4}\s*年\s*[0-9]{1,2}\s*月\s*[0-9]{1,2}\s*日?|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+[0-9]{1,2}(?:st|nd|rd|th)?,?\s+[0-9]{4}`;
const DATE_RE = new RegExp(DATE_VALUE, "g");
const BIRTH_DATE_RE = new RegExp(String.raw`(?:出生日期|出生年月日|出生年月|出生时间|出生于|出生|生于|生日)\s*[:：为是]?\s*(?:${DATE_VALUE})|(?:${DATE_VALUE})\s*出生`, "g");

function canonNumber(surface: string): string {
  return surface.replace(/[,，\s]/g, "");
}

function multiset(text: string, re: RegExp): string[] {
  return [...text.matchAll(re)].map((m) => canonNumber(m[0])).sort();
}

// Legal-event-date extraction. A date string counts as a birth date (and
// stays out of the legal multiset) when a label regex matches around it OR
// when the receipt itself declares the range as a birth_date disposition —
// ticket 29: a bare-written birth date the human adjudicated out of a keep
// conflict is not a legal event date, and masking it must not read as a
// utility failure (R13). The declaration is the archived human decision, so
// the exclusion is receipted, never silent.
function legalDates(text: string, declaredBirthRanges: readonly { start: number; end: number }[] = []): string[] {
  const identityRanges = [
    ...[...text.matchAll(BIRTH_DATE_RE)].map(match => ({ start: match.index!, end: match.index! + match[0].length })),
    ...declaredBirthRanges,
  ];
  return [...text.matchAll(DATE_RE)].filter(match => !identityRanges.some(range => match.index! >= range.start && match.index! + match[0].length <= range.end)).map(match => canonNumber(match[0])).sort();
}

function multisetDifference(input: string[], output: string[]): number {
  const counts = new Map<string, number>();
  for (const item of input) counts.set(item, (counts.get(item) ?? 0) + 1);
  for (const item of output) counts.set(item, (counts.get(item) ?? 0) - 1);
  let missing = 0, added = 0;
  for (const value of counts.values()) { missing += Math.max(0, value); added += Math.max(0, -value); }
  // Both directions must be empty for conservation; a substitution counts once.
  return Math.max(missing, added);
}

/** Final-text fact conservation only; no privacy scan, model call or cached verdict.
 *  declaredBirthDateRanges (ticket 29): input-text offsets the receipt declares
 *  as birth-date dispositions — excluded from the input legal-date multiset. */
export function verifyUtilityConservation(inputText: string, outputText: string, declaredBirthDateRanges: readonly { start: number; end: number }[] = []): {
  utility: GateResult; moneyInvariantFailures: number; legalDateInvariantFailures: number;
} {
  const moneyInvariantFailures = multisetDifference(multiset(inputText, MONEY_RE), multiset(outputText, MONEY_RE));
  const legalDateInvariantFailures = multisetDifference(legalDates(inputText, declaredBirthDateRanges), legalDates(outputText));
  return { utility: moneyInvariantFailures === 0 && legalDateInvariantFailures === 0 ? "pass" : "fail", moneyInvariantFailures, legalDateInvariantFailures };
}
