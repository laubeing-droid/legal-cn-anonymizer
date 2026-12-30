// Single-command acceptance gate for the merged rules canon (ticket 2).
// Runs, in one go:
//   1. field-universe MECE audit (tools/audit-field-universe.ts)
//   2. synthetic fixture suite (tools/fixture-suite.ts): CORE positive recall
//      must be 100% under the capability canon; negative false-positive rate
//      must be <= 1%
//   3. v42 contact/id scorer (tools/v42-contact-id.ts): both buckets strictly
//      above the frozen baseline (id=0/3, contact=9/15)
// Writes eval/field-universe-audit.json (AGY ticket-2 gate contract) and
// prints one JSON summary to stdout. Exit 0 iff every gate passes.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { auditFieldUniverse } from "./audit-field-universe.ts";
import { runFixtureSuite, type FixtureResult } from "./fixture-suite.ts";
import { runV42, type V42Result } from "./v42-contact-id.ts";
import { loadCanon } from "../src/rules/canon.ts";

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, "..", "eval", "field-universe-audit.json");

const NEGATIVE_FP_LIMIT = 0.01; // AGY ticket-2 gate: <= 1%

const universe = auditFieldUniverse(loadCanon());
const fixtures: FixtureResult = runFixtureSuite();
const v42: V42Result = runV42(false);

const gate = {
  tool: "canon-gate",
  profile_id: loadCanon().profileId,
  universe,
  fixtures: {
    positiveChecks: fixtures.positiveChecks,
    positiveFailures: fixtures.positiveFailures,
    negativeChecks: fixtures.negativeChecks,
    negativeViolations: fixtures.negativeViolations,
    fpRate: Number(fixtures.fpRate.toFixed(4)),
    coreRecall: fixtures.coreRecall,
    defaultMatrix: fixtures.defaultMatrix,
  },
  v42,
  gates: {
    universeMECE: universe.pass,
    switchMatrixTierMapping: universe.switchMatrix.pass,
    fixturePositives: fixtures.positiveFailures.length === 0,
    fixtureCoreRecall100: fixtures.coreRecall.value === 1,
    fixtureNegativeFpAtMost1Percent: fixtures.fpRate <= NEGATIVE_FP_LIMIT,
    v42ContactAboveBaseline: v42.contact.strictlyAboveBaseline,
    v42IdAboveBaseline: v42.id.strictlyAboveBaseline,
  },
  pass: false,
};
gate.pass = Object.values(gate.gates).every(Boolean);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(gate, null, 2) + "\n", "utf8");

console.log(JSON.stringify({
  pass: gate.pass,
  gates: gate.gates,
  universe: {
    mdRows: universe.mdRowCount,
    groups: universe.mdGroupCount,
    expandedSubfields: universe.expandedSubfieldCount,
    yamlFields: universe.yamlFieldCount,
    rule: universe.statusCounts.rule,
    delegated: universe.statusCounts.delegated,
    suspended: universe.statusCounts.suspended,
    switchMatrix: {
      categories: universe.switchMatrix.categoryCount,
      matrixCovered: universe.switchMatrix.matrixCoveredFields.length,
      delegated: universe.switchMatrix.delegatedRows.length,
      lexicon: universe.switchMatrix.lexiconRows.length,
      suspended: universe.switchMatrix.suspendedRows.length,
      unbudgeted: universe.switchMatrix.unbudgetedRows.length,
      provenanceMismatches: universe.switchMatrix.provenanceMismatches.length,
      defaultViolations: universe.switchMatrix.defaultViolations.length,
      dangling: universe.switchMatrix.danglingCategories.length,
    },
  },
  fixtures: {
    positives: `${fixtures.positiveChecks - fixtures.positiveFailures.length}/${fixtures.positiveChecks}`,
    negatives: `${fixtures.negativeChecks - fixtures.negativeViolations.length}/${fixtures.negativeChecks} (fpRate ${gate.fixtures.fpRate})`,
    coreRecall: `${fixtures.coreRecall.hit}/${fixtures.coreRecall.total}`,
    defaultMatrix: `${fixtures.defaultMatrix.hit}/${fixtures.defaultMatrix.total} (disabled ${fixtures.defaultMatrix.disabled.length})`,
  },
  v42: {
    contact: `${v42.contact.hitCount}/${v42.contact.groundTruthCount} (baseline ${v42.contact.baseline.hitCount}/${v42.contact.baseline.groundTruthCount})`,
    id: `${v42.id.hitCount}/${v42.id.groundTruthCount} (baseline ${v42.id.baseline.hitCount}/${v42.id.baseline.groundTruthCount})`,
    fpr: v42.falsePositiveRate.value,
  },
}, null, 2));

if (!gate.pass) process.exit(1);
