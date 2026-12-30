// v42 ruler tests (ticket 7b: 评测管线 TS 化). The ruler port must reproduce
// the legacy Python harness exactly: the regression test re-runs the legacy
// cn-rules stack over the frozen dataset and requires the detection-derived
// numbers to equal the Python ruler's frozen reference report
// (eval/results/v42-parity-python.json) field by field. Synthetic dataset
// only; checksum reference values were pinned against live Python outputs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  allOccurrences,
  buildReport,
  deepEqualJson,
  loadDataset,
  median,
  quantileExclusive,
  ratioOf,
  roundPy,
  runBenchmark,
  SCORED,
  scoredNumbers,
  SCORED_NUMBER_FIELDS,
  sha256Hex,
  type ScoredCategory,
} from "../eval/ruler.ts";
import {
  createLegacyStack,
  detectionCategory,
  idCardChecksumValid,
  ipv4OctetsValid,
  legacyCnRulesDetect,
  luhnValid,
  resolveOverlaps,
  usccChecksumValid,
  type LegacyDetection,
} from "../eval/detectors.ts";

const here = dirname(fileURLToPath(import.meta.url));
const evalDir = resolve(here, "..", "eval");
const repoRoot = resolve(here, "..", "..", "..");
const datasetPath = resolve(repoRoot, "eval", "fixtures", "v42-synthetic.jsonl");
const PINNED_REVISION = "9916ed807f73aa068d501d7e049a9f486676281a4c5b45f19d3b8d7122748a55";
const pythonReportPath = resolve(evalDir, "results", "v42-parity-python.json");
const parityConfigPath = resolve(evalDir, "fixtures", "v42-cnrules-parity.json");

const dataset = loadDataset(datasetPath, PINNED_REVISION);

test("v42 ruler: frozen dataset verifies against the pinned committed revision", () => {
  assert.equal(dataset.docs.length, 27);
  assert.equal(dataset.revision, PINNED_REVISION);
});

test("v42 ruler: checksum ports match the pinned Python reference values", () => {
  // values pinned against live CPython 3.12 runs of the legacy checksums
  assert.equal(idCardChecksumValid("110101199003072113"), true);
  assert.equal(idCardChecksumValid("110101199003078888"), false);
  assert.equal(usccChecksumValid("91310000MA00000012"), true);
  assert.equal(usccChecksumValid("91310000MA0000001X"), false);
  assert.equal(luhnValid("4111111111111111"), true);
  assert.equal(luhnValid("4111111111111112"), false);
  assert.equal(ipv4OctetsValid("192.168.1.1"), true);
  assert.equal(ipv4OctetsValid("999.999.999.999"), false);
});

test("v42 ruler: Python-compatible rounding, median and exclusive quantiles", () => {
  assert.equal(roundPy(0.03125, 4), 0.0312); // round-half-even, unlike toFixed
  assert.equal(roundPy(9 / 98, 4), 0.0918);
  assert.equal(ratioOf(0, 0), null);
  assert.equal(ratioOf(9, 98)!.value, 0.0918);
  const sample = Array.from({ length: 22 }, (_, i) => i + 1);
  // CPython 3.12: statistics.quantiles(sample, n=20)[18] === 21.85
  assert.equal(quantileExclusive(sample, 20, 18), 21.85);
  assert.equal(median(sample), 11.5);
});

test("v42 ruler: overlap resolution keeps the longest span", () => {
  const dets: LegacyDetection[] = [
    { surface: "13800002222", entityType: "IDENTIFIER:phone", start: 10, end: 21, severity: "critical", ruleId: "cn.phone.mobile" },
    { surface: "800002222", entityType: "IDENTIFIER:phone", start: 13, end: 22, severity: "critical", ruleId: "cn.phone.landline" },
  ];
  const resolved = resolveOverlaps(dets);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]!.ruleId, "cn.phone.mobile");
});

test("v42 ruler: category mapping mirrors the frozen detection_category", () => {
  assert.equal(detectionCategory("PERSON"), "person");
  assert.equal(detectionCategory("LEGAL_PERSON"), "org");
  assert.equal(detectionCategory("LOCATION"), "location");
  assert.equal(detectionCategory("PROJECT"), "project");
  assert.equal(detectionCategory("IDENTIFIER:phone"), "contact");
  assert.equal(detectionCategory("IDENTIFIER:ip"), "id");
  assert.equal(detectionCategory("MONEY"), null);
  assert.equal(detectionCategory("LEGAL_DATE"), null);
  assert.equal(detectionCategory("OTHER_PROTECTED"), null);
});

test("v42 ruler: gold occurrences count duplicates like the frozen ruler", () => {
  // doc 11 lists 高飞 once but the name occurs twice in the text — the
  // frozen ruler counts two gold occurrences (one per occurrence)
  const doc = dataset.docs.find((d) => d.id === 11)!;
  const entries = doc.entities.filter((e) => e.surface === "高飞").length;
  assert.equal(entries, 1);
  const occurrences = allOccurrences(doc.text, "高飞");
  assert.equal(occurrences.length, 2);
});

test("v42 ruler对拍: TS cn-rules stack reproduces the Python ruler's numbers", async () => {
  const pythonReport = JSON.parse(readFileSync(pythonReportPath, "utf8")) as Record<string, unknown>;
  const config = JSON.parse(readFileSync(parityConfigPath, "utf8")) as {
    release_profile_id: string;
    profile_version: string;
    detectors: string[];
    benchmark_id?: string;
    thresholds?: Record<string, number> | null;
  };

  const stack = createLegacyStack();
  try {
    const numbers = await runBenchmark(dataset.docs, stack, SCORED as readonly ScoredCategory[]);
    const report = buildReport({
      status: "MEASURED",
      releaseProfileId: config.release_profile_id,
      profileVersion: config.profile_version,
      detectors: config.detectors,
      stack,
      benchmarkId: config.benchmark_id ?? "v42-synthetic",
      revision: dataset.revision,
      sampleCount: dataset.docs.length,
      scope: SCORED as readonly ScoredCategory[],
      numbers,
      thresholds: config.thresholds ?? null,
      modelAssetsAvailable: true,
    });
    const py = scoredNumbers(pythonReport);
    const ts = scoredNumbers(report);
    const mismatches = SCORED_NUMBER_FIELDS.filter((k) => !deepEqualJson(py[k], ts[k]));
    assert.deepEqual(
      mismatches,
      [],
      `对拍 mismatch on: ${mismatches.join(", ")} — TS numbers must equal the Python ruler's`,
    );
    // spot the headline numbers explicitly (readable failure output)
    const benchmark = report.benchmark as Record<string, unknown>;
    assert.deepEqual(benchmark.overallRecall, { hitCount: 9, groundTruthCount: 98, value: 0.0918 });
    assert.deepEqual(
      (benchmark.perCategory as Record<string, { recall: unknown }>).contact!.recall,
      { hitCount: 9, groundTruthCount: 15, value: 0.6 },
    );
    assert.equal((report.misses as unknown[]).length, 89);
  } finally {
    await stack.dispose();
  }
});

test("v42 ruler对拍: the committed Python reference report binds the pinned fixture", () => {
  const pythonReport = JSON.parse(readFileSync(pythonReportPath, "utf8")) as Record<string, unknown>;
  const benchmark = pythonReport.benchmark as Record<string, unknown>;
  assert.equal(benchmark.revision, PINNED_REVISION);
  assert.equal(pythonReport.status, "MEASURED");
  assert.equal((pythonReport.misses as unknown[]).length, 89);
  assert.equal(sha256Hex(readFileSync(pythonReportPath)).length, 64);
});
