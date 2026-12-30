// Field-universe MECE audit (ticket 2 completeness acceptance): cross-checks
// the merged canon's universe ledger against the field-universe v1 rows,
// both directions, plus rule-layer coverage, suspension reasons and
// tier/status alignment. Deterministic parsing of the markdown table rows;
// no LLM steps.
//
// Output shape is consumed by tools/canon-gate.ts (single-command gate).

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { perceptionPresent, type Canon } from "../src/rules/canon.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const fieldUniverseMdPath = resolve(
  here,
  "..",
  "..",
  "..",
  "..",
  "20261126_字段宇宙-v1.md",
);

function normalizeField(raw: string): string {
  return raw.replace(/\*/g, "").trim();
}

interface MdRow {
  group: number;
  field: string;
  tier: string;
  layer: string;
}

/** Parse the 9-group field universe markdown into rows. */
export function parseFieldUniverse(mdPath: string): MdRow[] {
  const lines = readFileSync(mdPath, "utf8").split("\n");
  const rows: MdRow[] = [];
  let group = 0;
  for (const line of lines) {
    const gm = line.match(/^## (\d+)\./);
    if (gm) {
      group = Number(gm[1]);
      continue;
    }
    if (/^## /.test(line)) group = 0;
    if (group === 0 || !line.startsWith("|")) continue;
    if (/^\|[-\s|:]+\|/.test(line)) continue;
    const cells = line.split("|").map((c) => c.trim());
    // leading and trailing splits produce empty first/last cells
    const inner = cells.slice(1, -1).filter((c) => c.length > 0);
    if (inner.length < 4) continue;
    if (inner[0] === "字段") continue; // header row
    rows.push({
      group,
      field: normalizeField(inner[0]),
      tier: normalizeField(inner[inner.length - 1]),
      layer: normalizeField(inner[2]),
    });
  }
  return rows;
}

function tierOf(tier: string): "core" | "extended" | "suspended" | "visual" {
  if (tier.startsWith("挂起")) return "suspended";
  if (tier.startsWith("V2")) return "visual";
  if (tier.startsWith("核心")) return "core";
  return "extended";
}

/** md tier -> the provenance value the switch matrix must carry for it. */
const TIER_PROVENANCE: Record<ReturnType<typeof tierOf>, string> = {
  core: "universe-tier:核心",
  extended: "universe-tier:扩展",
  suspended: "universe-tier:挂起",
  visual: "universe-tier:V2",
};

/** Provenance value -> the switch tier it encodes (inverse of TIER_PROVENANCE). */
function tierFromProvenance(provenance: string): ReturnType<typeof tierOf> | null {
  for (const [tier, value] of Object.entries(TIER_PROVENANCE)) {
    if (value === provenance) return tier as ReturnType<typeof tierOf>;
  }
  return null;
}

/** Split a universe row into sub-field count (informational expansion). */
function expandedCount(field: string): number {
  const cleaned = field.replace(/（[^）]*）/g, "");
  const parts = cleaned.split(/[、/]/).map((p) => p.trim()).filter((p) => p.length > 0);
  return Math.max(parts.length, 1);
}

export interface SwitchMatrixAudit {
  categoryCount: number;
  matrixCoveredFields: string[];
  /** md rows bucketed outside the switch matrix, each with its layer. */
  delegatedRows: string[];
  lexiconRows: string[];
  suspendedRows: string[];
  /** md rows that fall into no bucket (zero-missing check). */
  unbudgetedRows: string[];
  /** Categories whose provenance does not match the md tier of their
   *  universe rows (zero-dangling / provenance consistency). */
  provenanceMismatches: Array<{
    category: string;
    provenance: string;
    universeRowTiers: string[];
  }>;
  /** Categories violating the tier -> default mapping (ticket F2 rule). */
  defaultViolations: Array<{
    category: string;
    provenance: string;
    enabled: boolean;
    perception?: string;
    expected: string;
  }>;
  /** Categories that are neither universe-grounded nor skeleton-flagged, or
   *  skeleton-flagged with a provenance other than 扩展. */
  danglingCategories: string[];
  pass: boolean;
}

export interface UniverseAuditResult {
  mdPath: string;
  mdRowCount: number;
  mdGroupCount: number;
  expandedSubfieldCount: number;
  yamlFieldCount: number;
  missingInYaml: string[];
  extraInYaml: string[];
  statusCounts: { rule: number; delegated: number; suspended: number };
  uncoveredRuleFields: string[];
  coreWithoutCoverage: string[];
  suspendedWithoutReason: string[];
  tierStatusMismatches: Array<{ field: string; mdTier: string; yamlStatus: string }>;
  switchMatrix: SwitchMatrixAudit;
  pass: boolean;
}

export function auditFieldUniverse(canon: Canon, mdPath = fieldUniverseMdPath): UniverseAuditResult {
  const mdRows = parseFieldUniverse(mdPath);
  const mdFields = mdRows.map((r) => r.field);
  const yamlFields = canon.universe.map((u) => u.field);
  const yamlSet = new Set(yamlFields);

  const missingInYaml = mdFields.filter((f) => !yamlSet.has(f));
  const mdSet = new Set(mdFields);
  const extraInYaml = yamlFields.filter((f) => !mdSet.has(f));

  // rule-layer coverage: categories carrying the field (with >=1 rule) or lexicons
  const fieldCovered = (field: string): boolean => {
    const byCategory = [...canon.categories.values()].some(
      (c) => c.universe.includes(field) && canon.rules.some((r) => r.category === c.key),
    );
    const byLexicon = canon.lexicons.some((l) => l.universe.includes(field));
    return byCategory || byLexicon;
  };

  const statusCounts = { rule: 0, delegated: 0, suspended: 0 };
  const uncoveredRuleFields: string[] = [];
  const suspendedWithoutReason: string[] = [];
  const tierStatusMismatches: UniverseAuditResult["tierStatusMismatches"] = [];

  for (const entry of canon.universe) {
    statusCounts[entry.status] += 1;
    if (entry.status === "rule" && !fieldCovered(entry.field)) {
      uncoveredRuleFields.push(entry.field);
    }
    if (entry.status === "suspended" && !entry.reason) {
      suspendedWithoutReason.push(entry.field);
    }
    const md = mdRows.find((r) => r.field === entry.field);
    if (md) {
      const t = tierOf(md.tier);
      const expected = t === "suspended" ? "suspended" : t === "visual" ? "delegated" : null;
      if (expected && entry.status !== expected) {
        // core/extended rule-layer rows must be rule or delegated (with layer)
        if (!(entry.status === "rule" || (entry.status === "delegated" && entry.layer))) {
          tierStatusMismatches.push({ field: entry.field, mdTier: md.tier, yamlStatus: entry.status });
        } else if (expected === "suspended" || expected === "delegated") {
          tierStatusMismatches.push({ field: entry.field, mdTier: md.tier, yamlStatus: entry.status });
        }
      }
      // core rows whose implementation column mentions rules/structure labels
      // must be covered at the rule layer
      if (t === "core" && /规则|结构标签|正则|词表/.test(md.layer) && entry.status !== "rule") {
        tierStatusMismatches.push({ field: entry.field, mdTier: md.tier, yamlStatus: entry.status });
      }
    }
  }

  const coreWithoutCoverage: string[] = [];
  for (const row of mdRows) {
    if (tierOf(row.tier) !== "core") continue;
    const entry = canon.universe.find((u) => u.field === row.field);
    if (!entry) continue;
    const covered =
      entry.status === "rule" ? fieldCovered(row.field) : entry.status === "delegated";
    if (!covered) coreWithoutCoverage.push(row.field);
  }

  // --- switch-matrix MECE (ticket F2 core acceptance) ------------------------
  // Every md row must land in exactly one bucket:
  //   matrix   — >=1 switch-matrix category carries the row (provenance must
  //              equal the row tier; default follows the tier mapping; V2
  //              rows must equal the live perception presence);
  //   lexicon  — always-on data table (no switch exists);
  //   delegated— non-matrix implementation layer (ner/grammar/files);
  //   suspended— no category by tier rule (reason already checked above).
  // Zero dangling on the other side: every category is either
  // universe-grounded (provenance = md tier of its rows) or skeleton-flagged
  // with the 扩展 provenance.
  const matrixCoveredFields: string[] = [];
  const delegatedRows: string[] = [];
  const lexiconRows: string[] = [];
  const suspendedRows: string[] = [];
  const unbudgetedRows: string[] = [];
  const provenanceMismatches: SwitchMatrixAudit["provenanceMismatches"] = [];
  const defaultViolations: SwitchMatrixAudit["defaultViolations"] = [];
  const danglingCategories: string[] = [];

  for (const row of mdRows) {
    const tier = tierOf(row.tier);
    const entry = canon.universe.find((u) => u.field === row.field);
    const categoriesForRow = [...canon.categories.values()].filter((c) =>
      c.universe.includes(row.field),
    );
    const lexiconForRow = canon.lexicons.some((l) => l.universe.includes(row.field));
    if (categoriesForRow.length > 0) {
      matrixCoveredFields.push(row.field);
      for (const c of categoriesForRow) {
        if (c.provenance !== TIER_PROVENANCE[tier]) {
          const rowTiers = c.universe.map((f) => {
            const md = mdRows.find((r) => r.field === f);
            return md ? md.tier : "(unknown)";
          });
          provenanceMismatches.push({
            category: c.key,
            provenance: c.provenance,
            universeRowTiers: rowTiers,
          });
        }
        if (c.perception !== undefined) {
          if (tier !== "visual") {
            defaultViolations.push({
              category: c.key,
              provenance: c.provenance,
              enabled: c.enabled,
              perception: c.perception,
              expected: "perception slot only on universe-tier:V2 rows",
            });
          } else if (c.enabled !== perceptionPresent(c.perception)) {
            defaultViolations.push({
              category: c.key,
              provenance: c.provenance,
              enabled: c.enabled,
              perception: c.perception,
              expected: `enabled == presence(${c.perception}) = ${perceptionPresent(c.perception)}`,
            });
          }
        } else {
          const provenanceTier = tierFromProvenance(c.provenance);
          const expectedOn = provenanceTier === "core" || provenanceTier === "extended";
          if (c.enabled !== expectedOn) {
            defaultViolations.push({
              category: c.key,
              provenance: c.provenance,
              enabled: c.enabled,
              expected: expectedOn ? "enabled: true (核心/扩展 -> on)" : "enabled: false (挂起 -> off)",
            });
          }
        }
      }
    } else if (lexiconForRow) {
      lexiconRows.push(row.field);
    } else if (entry?.status === "delegated") {
      delegatedRows.push(row.field);
    } else if (entry?.status === "suspended") {
      suspendedRows.push(row.field);
    } else {
      unbudgetedRows.push(row.field);
    }
  }

  for (const c of canon.categories.values()) {
    if (c.skeleton) {
      if (c.provenance !== TIER_PROVENANCE.extended || c.universe.length > 0) {
        danglingCategories.push(c.key);
      }
      continue;
    }
    if (c.universe.length === 0) {
      danglingCategories.push(c.key); // ungrounded and unflagged
      continue;
    }
    const grounded = c.universe.every((f) => {
      const md = mdRows.find((r) => r.field === f);
      return md !== undefined && TIER_PROVENANCE[tierOf(md.tier)] === c.provenance;
    });
    if (!grounded) danglingCategories.push(c.key);
  }

  const switchMatrix: SwitchMatrixAudit = {
    categoryCount: canon.categories.size,
    matrixCoveredFields,
    delegatedRows,
    lexiconRows,
    suspendedRows,
    unbudgetedRows,
    provenanceMismatches,
    defaultViolations,
    danglingCategories,
    pass:
      unbudgetedRows.length === 0 &&
      provenanceMismatches.length === 0 &&
      defaultViolations.length === 0 &&
      danglingCategories.length === 0,
  };

  const pass =
    missingInYaml.length === 0 &&
    extraInYaml.length === 0 &&
    uncoveredRuleFields.length === 0 &&
    coreWithoutCoverage.length === 0 &&
    suspendedWithoutReason.length === 0 &&
    tierStatusMismatches.length === 0 &&
    switchMatrix.pass;

  return {
    mdPath,
    mdRowCount: mdRows.length,
    mdGroupCount: new Set(mdRows.map((r) => r.group)).size,
    expandedSubfieldCount: mdRows.reduce((sum, r) => sum + expandedCount(r.field), 0),
    yamlFieldCount: yamlFields.length,
    missingInYaml,
    extraInYaml,
    statusCounts,
    uncoveredRuleFields,
    coreWithoutCoverage,
    suspendedWithoutReason,
    tierStatusMismatches,
    switchMatrix,
    pass,
  };
}
