// Table header semantics (aggregated ledger row B6 + A13): the header-row
// hit mechanism — the zero-trust vendor's spreadsheetHeaderSearchRows idea,
// translated to our canon categories. A column whose header cell names a
// field class (身份证号 / 手机号 / 银行卡号 ...) is a deterministic context
// signal: data cells in that column are scanned with that category's canon
// regexes, with the checksum/context guards relaxed (the header IS the
// context — station-3 tier 1, a deterministic dictionary hit on the column;
// hesitation still masks first, so a structurally-shaped junk value under a
// matching header is masked anyway and the receipt says so via headerHit).
//
// The keyword table is data, not code: adding a column semantic is a table
// row. Categories with no rule regex (name — names are NER/grammar-only per
// the field universe) are recorded in the semantic map and reported
// (structural: false) but get no structural scan; the per-cell engine run
// (rules + NER) is their detector.
//
// Disabled canon categories are never force-enabled by a header (the switch
// matrix stays authoritative); the receipt reports applied: false so the gap
// is visible, not silent.

import type { Action, Mode } from "../modes.ts";
import { actionFor } from "../modes.ts";
import { scanCategoryStructural } from "../rules/engine.ts";
import { loadCanon, type Canon } from "../rules/canon.ts";
import type { CodeLedger, SurfaceKey } from "../ledger/ledger.ts";
import { renderMask } from "./text.ts";
import { roleTagFor } from "../engine.ts";

// Column header keyword -> canon category. Longest keyword wins when a
// header contains several (身份证号 contains 身份证 — same category; QQ号
// contains 号 — different, so length order matters).
export const HEADER_FIELD_KEYWORDS: readonly { keyword: string; category: string }[] = [
  { keyword: "统一社会信用代码", category: "uscc" },
  { keyword: "身份证号", category: "id_card" },
  { keyword: "电子邮件", category: "email" },
  { keyword: "联系方式", category: "phone" },
  { keyword: "身份证", category: "id_card" },
  { keyword: "证件号", category: "id_card" },
  { keyword: "护照号", category: "passport" },
  { keyword: "银行卡", category: "bank_card" },
  { keyword: "银行账号", category: "bank_account" },
  { keyword: "手机号", category: "phone" },
  { keyword: "手机", category: "phone" },
  { keyword: "电话", category: "phone" },
  { keyword: "邮箱", category: "email" },
  { keyword: "email", category: "email" },
  { keyword: "住址", category: "address_label" },
  { keyword: "地址", category: "address_label" },
  { keyword: "卡号", category: "bank_card" },
  { keyword: "账号", category: "bank_account" },
  { keyword: "信用代码", category: "uscc" },
  { keyword: "车牌", category: "plate" },
  { keyword: "单位", category: "org_suffix" },
  { keyword: "公司", category: "org_suffix" },
  { keyword: "机构", category: "org_suffix" },
  { keyword: "姓名", category: "name" },
  { keyword: "名字", category: "name" },
];

export interface HeaderCategoryHit {
  category: string;
  keyword: string;
}

/** Match a header cell text against the keyword table (contains-match,
 *  ASCII case-insensitive, longest keyword wins). Null = not a semantic
 *  header. */
export function matchHeaderCategory(headerText: string): HeaderCategoryHit | null {
  const lowered = headerText.toLowerCase();
  let best: HeaderCategoryHit | null = null;
  for (const entry of HEADER_FIELD_KEYWORDS) {
    if (!lowered.includes(entry.keyword.toLowerCase())) continue;
    if (best === null || entry.keyword.length > best.keyword.length) {
      best = { category: entry.category, keyword: entry.keyword };
    }
  }
  return best;
}

/** Semantic map for one header cell: structural scan availability resolved
 *  against the canon (missing/disabled category -> applied false, no scan). */
export function headerColumnSemantics(
  headerText: string,
  canon: Canon,
): { hit: HeaderCategoryHit; structural: boolean; applied: boolean } | null {
  const hit = matchHeaderCategory(headerText);
  if (hit === null) return null;
  const category = canon.categories.get(hit.category);
  const applied = category !== undefined && category.enabled;
  // Structural scan needs rule regexes for the category; name has none
  // (NER-only per the field universe).
  const hasRules = canon.rules.some((rule) => rule.category === hit.category);
  return {
    hit,
    structural: applied && hasRules,
    applied,
  };
}

/** Structural spans of `category` inside a data-cell text (raw cell-local
 *  offsets). Empty when the category carries no structural scan. */
export function structuralSpansForCell(
  canon: Canon,
  category: string,
  cellText: string,
): { start: number; end: number; ruleId: string }[] {
  const spans = scanCategoryStructural(cellText, canon, category);
  return spans.map((span) => ({
    start: span.start,
    end: span.end,
    ruleId: span.ruleId,
  }));
}

export interface RenderedHeaderHit {
  start: number;
  end: number;
  type: string;
  action: Action;
  replacement?: string;
  code?: string;
}

/** Render one header-driven structural hit with the engine's mode and
 *  ledger: mask-track categories render a pure mask; replace-track
 *  categories allocate a code (role words inside the cell still split
 *  homonyms). Keep-track categories never reach the keyword table. */
export function renderHeaderHitSpan(params: {
  canon: Canon;
  mode: Mode;
  ledger: CodeLedger;
  cellText: string;
  start: number;
  end: number;
  category: string;
  file?: string;
}): RenderedHeaderHit | null {
  const category = params.canon.categories.get(params.category);
  if (category === undefined) return null;
  if (category.track === "keep") return null;
  const surface = params.cellText.slice(params.start, params.end);
  if (surface.length === 0) return null;
  const action = actionFor(params.mode, category.track);
  if (action === "code") {
    const role = roleTagFor(params.canon, params.cellText, params.start);
    const key: SurfaceKey = { surface, splitTag: role };
    const prefix = role ?? category.label;
    const alloc = params.ledger.allocateFor(key, prefix, params.file ?? "");
    return {
      start: params.start,
      end: params.end,
      type: params.category,
      action,
      code: alloc.code,
    };
  }
  return {
    start: params.start,
    end: params.end,
    type: params.category,
    action,
    replacement: renderMask(action, params.category, surface),
  };
}

/** Merge engine spans (priority chain output — they win overlaps) with
 *  header structural hits (they fill only the gaps). Generic over the span
 *  shape; both inputs must each be sorted. */
export function mergeEngineFirst<T extends { start: number; end: number }>(
  engineSpans: readonly T[],
  extraSpans: readonly T[],
): T[] {
  const engineRanges = engineSpans.map((s) => ({ start: s.start, end: s.end }));
  const kept = extraSpans.filter(
    (span) =>
      !engineRanges.some((r) => span.start < r.end && r.start < span.end),
  );
  return [...engineSpans, ...kept].sort(
    (a, b) => a.start - b.start || b.end - b.start - (a.end - a.start),
  );
}

// Receipt view of one semantic column (labels and header text are structural
// metadata, never an original surface).
export interface TableHeaderColumnReceipt {
  /** Sheet name (xlsx) or 1-based table id label (docx tables). */
  locator: string;
  /** Column letter (xlsx) or 1-based column index string (docx tables). */
  column: string;
  /** 1-based header row index. */
  row: number;
  /** The matched keyword (not the full header text — headers are labels,
   *  but keep the receipt minimal anyway). */
  keyword: string;
  category: string;
  /** false = engine-only category (name: no rule regex, per-cell engine run
   *  is the detector). */
  structural: boolean;
  /** false = canon switch matrix has this category off; the header never
   *  force-enables it. */
  applied: boolean;
}
