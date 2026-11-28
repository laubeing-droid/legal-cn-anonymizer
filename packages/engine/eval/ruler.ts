// v42 measurement ruler — TypeScript port of the legacy evaluation harness
// (the old repo's eval/evaluate_release.py, ticket 7b: "评测管线 TS 化").
//
// This module is the scoring half of the ruler; the detector adapters live in
// detectors.ts. Everything here mirrors the frozen Python harness semantics
// exactly, so a run over the same frozen dataset with the same detector stack
// must produce identical detection-derived numbers (对拍 acceptance):
//   - gold spans = every occurrence of every gold surface whose entity
//     category is in the scored scope (occurrence counting, duplicates kept);
//   - a gold occurrence is hit when ANY predicted span overlaps it
//     (span-overlap, category-agnostic — the frozen口径);
//   - false-positive masking counts predicted chars on non-sensitive
//     positions; classify-only detections are excluded from predictions
//     (their ruler category is null, mirroring detection_category -> None);
//   - denominators <= 0 yield null (unmeasured), never a fabricated zero;
//   - latency p50 = median, p95 = Python statistics.quantiles exclusive
//     n=20 cut 19 (index 18), warmup docs excluded from timing;
//   - values rounded the Python way (round-half-even at the 4th/1st decimal).
//
// Dataset handling: the frozen benchmark is defined by the committed LF byte
// form. Checkout EOL conversion (autocrlf) is corrected for in memory and
// verified fail-closed against the pinned revision in the config fixture —
// content drift is a hard error, EOL-only differences are not.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type as osType, release as osRelease, arch as osArch, cpus } from "node:os";

// Recall is scored over the categories a de-identifier is expected to remove.
export const SCORED = ["person", "org", "location", "project", "contact", "id"] as const;
export type ScoredCategory = (typeof SCORED)[number];

export interface RulerDoc {
  id: number;
  lang?: string;
  text: string;
  entities: Array<{ surface: string; category: string }>;
}

export interface PredSpan {
  category: ScoredCategory;
  start: number;
  end: number;
}

export interface RulerRecall {
  hitCount: number;
  groundTruthCount: number;
  value: number | null;
}

export interface RulerMiss {
  doc: number;
  category: string;
  surface: string;
}

export interface RulerScore {
  perCat: Map<ScoredCategory, { hit: number; total: number }>;
  maskedSensitiveChars: number;
  maskedNonsensitiveChars: number;
  nonsensitiveChars: number;
  misses: RulerMiss[];
}

// --- hashing / dataset -------------------------------------------------------

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface LoadedDataset {
  docs: RulerDoc[];
  /** sha256 of the normalized (committed LF) byte form — the report revision. */
  revision: string;
  /** sha256 of the working-tree bytes as read (records the EOL artifact). */
  rawWorkingTreeSha256: string;
}

/** Load the frozen dataset: normalize CRLF->LF, verify the pinned revision
 *  fail-closed, parse the JSONL docs. */
export function loadDataset(path: string, pinnedRevision?: string): LoadedDataset {
  const raw = readFileSync(path);
  const rawSha = sha256Hex(raw);
  // Normalize checkout EOL conversion back to the committed LF byte form.
  // Safe by construction: JSONL line terminators only; CR inside JSON string
  // values would be escaped as \r (two bytes), never a bare 0x0D here.
  const normalized = Buffer.from(raw.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
  const revision = sha256Hex(normalized);
  if (pinnedRevision !== undefined && revision !== pinnedRevision) {
    throw new Error(
      `dataset revision drift: pinned ${pinnedRevision}, got ${revision} (${path})`,
    );
  }
  const docs = normalized
    .toString("utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as RulerDoc);
  return { docs, revision, rawWorkingTreeSha256: rawSha };
}

// --- frozen-ruler scoring primitives ----------------------------------------

/** Every occurrence of `surface` in `text` (overlapping occurrences included,
 *  like the Python str.find loop). Text is BMP-only, so offsets are identical
 *  to Python's code-point offsets. */
export function allOccurrences(text: string, surface: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let i = text.indexOf(surface);
  while (i >= 0) {
    spans.push([i, i + surface.length]);
    i = text.indexOf(surface, i + 1);
  }
  return spans;
}

/** Python round(): round-half-even at `ndigits` decimals. JS toFixed rounds
 *  half-up and diverges on exact .5 boundaries (e.g. 0.03125). */
export function roundPy(x: number, ndigits = 4): number {
  const factor = 10 ** ndigits;
  const scaled = x * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  let rounded: number;
  if (diff > 0.5) rounded = floor + 1;
  else if (diff < 0.5) rounded = floor;
  else rounded = floor % 2 === 0 ? floor : floor + 1;
  return rounded / factor;
}

/** Denominator <= 0 -> null (unmeasured), never a fabricated zero. */
export function ratioOf(hit: number, total: number): RulerRecall | null {
  if (total <= 0) return null;
  return { hitCount: hit, groundTruthCount: total, value: roundPy(hit / total, 4) };
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Python statistics.quantiles(data, n=n, method="exclusive") cut points.
 *  cutIndex is 0-based into the n-1 cuts. Exact integer-math port:
 *    m = ld + 1; j = i*m // n clamped to 1..ld-1; delta = i*m - j*n;
 *    value = (data[j-1]*(n-delta) + data[j]*delta) / n
 *  (verified against CPython 3.12: [1..22] n=20 cut 19 -> 21.85). */
export function quantileExclusive(
  data: readonly number[],
  n: number,
  cutIndex: number,
): number | null {
  if (data.length < 2) return null;
  const sorted = [...data].sort((a, b) => a - b);
  const ld = sorted.length;
  const m = ld + 1;
  const i = cutIndex + 1;
  let j = Math.floor((i * m) / n);
  if (j < 1) j = 1;
  if (j > ld - 1) j = ld - 1;
  const delta = i * m - j * n;
  return (sorted[j - 1]! * (n - delta) + sorted[j]! * delta) / n;
}

/** One document scored exactly like the frozen ruler's score_doc. `predSpans`
 *  must already be filtered to the scored scope (classify-only detections
 *  excluded by their null ruler category). */
export function scoreDoc(
  doc: RulerDoc,
  predSpans: readonly PredSpan[],
  scope: readonly ScoredCategory[],
): RulerScore {
  const text = doc.text;
  // Gold occurrences grouped by category, grouped in first-appearance order,
  // occurrences in entity order (dict/setdefault insertion order parity).
  const gold = new Map<ScoredCategory, Array<[number, number]>>();
  for (const ent of doc.entities) {
    const cat = ent.category;
    if ((SCORED as readonly string[]).includes(cat) && scope.includes(cat as ScoredCategory)) {
      const list = gold.get(cat as ScoredCategory) ?? [];
      list.push(...allOccurrences(text, ent.surface));
      gold.set(cat as ScoredCategory, list);
    }
  }

  const perCat = new Map<ScoredCategory, { hit: number; total: number }>();
  const sensitive = new Set<number>();
  const misses: RulerMiss[] = [];
  for (const [cat, spans] of gold) {
    let hit = 0;
    for (const [a, b] of spans) {
      for (let i = a; i < b; i += 1) sensitive.add(i);
      // Category-agnostic overlap: any in-scope predicted span protects the
      // gold occurrence (the frozen口径).
      if (predSpans.some((p) => p.start < b && a < p.end)) hit += 1;
      else misses.push({ doc: doc.id, category: cat, surface: text.slice(a, b) });
    }
    perCat.set(cat, { hit, total: spans.length });
  }

  let maskedSensitiveChars = 0;
  let maskedNonsensitiveChars = 0;
  for (const p of predSpans) {
    for (let i = p.start; i < p.end; i += 1) {
      if (sensitive.has(i)) maskedSensitiveChars += 1;
      else maskedNonsensitiveChars += 1;
    }
  }
  const nonsensitiveChars = Math.max(text.length - sensitive.size, 0);
  return { perCat, maskedSensitiveChars, maskedNonsensitiveChars, nonsensitiveChars, misses };
}

// --- benchmark loop ----------------------------------------------------------

export interface DetectionStack {
  /** Resolved in-scope predicted spans for one document. */
  detect(text: string): Promise<PredSpan[]>;
  /** Mirror of the Python report's detector_stack entries. */
  stackDescriptor(): Array<{ mechanism: string; modelId: string; modelVersion: string }>;
  dispose(): Promise<void>;
}

export interface BenchmarkNumbers {
  perCat: Map<ScoredCategory, { hit: number; total: number }>;
  maskedSensitiveChars: number;
  maskedNonsensitiveChars: number;
  nonsensitiveChars: number;
  misses: RulerMiss[];
  latenciesMs: number[];
  warmupDocs: number;
}

/** Warm up on the first `warmupDocs` docs (untimed, like the frozen ruler),
 *  then detect + score every doc, timing the post-warmup ones. */
export async function runBenchmark(
  docs: readonly RulerDoc[],
  stack: DetectionStack,
  scope: readonly ScoredCategory[],
  warmupDocs = 5,
): Promise<BenchmarkNumbers> {
  for (const doc of docs.slice(0, warmupDocs)) {
    await stack.detect(doc.text);
  }
  const perCat = new Map<ScoredCategory, { hit: number; total: number }>();
  let maskedSensitiveChars = 0;
  let maskedNonsensitiveChars = 0;
  let nonsensitiveChars = 0;
  const misses: RulerMiss[] = [];
  const latenciesMs: number[] = [];
  for (let i = 0; i < docs.length; i += 1) {
    const doc = docs[i]!;
    const t0 = performance.now();
    const preds = await stack.detect(doc.text);
    if (i >= warmupDocs) latenciesMs.push(performance.now() - t0);
    const r = scoreDoc(doc, preds, scope);
    for (const [cat, m] of r.perCat) {
      const agg = perCat.get(cat) ?? { hit: 0, total: 0 };
      agg.hit += m.hit;
      agg.total += m.total;
      perCat.set(cat, agg);
    }
    maskedNonsensitiveChars += r.maskedNonsensitiveChars;
    maskedSensitiveChars += r.maskedSensitiveChars;
    nonsensitiveChars += r.nonsensitiveChars;
    misses.push(...r.misses);
  }
  return { perCat, maskedSensitiveChars, maskedNonsensitiveChars, nonsensitiveChars, misses, latenciesMs, warmupDocs };
}

// --- report assembly ---------------------------------------------------------

export interface RulerMachineInfo {
  system: string;
  machine: string;
  node: string;
  cpuCount: number;
}

export function machineInfo(): RulerMachineInfo {
  return {
    system: `${osType()} ${osRelease()}`,
    machine: osArch(),
    node: process.version,
    cpuCount: cpus().length,
  };
}

export function peakRssMb(): number | null {
  const maxRssKb = process.resourceUsage().maxRSS;
  if (!Number.isFinite(maxRssKb) || maxRssKb <= 0) return null;
  return roundPy(maxRssKb / 1024, 1);
}

export interface RulerReportOptions {
  status: string;
  releaseProfileId: string;
  profileVersion: string;
  detectors: readonly string[];
  stack: DetectionStack;
  benchmarkId: string;
  revision: string;
  sampleCount: number;
  scope: readonly ScoredCategory[];
  numbers: BenchmarkNumbers;
  thresholds?: Record<string, number> | null;
  modelAssetsAvailable: boolean;
  extra?: Record<string, unknown>;
}

export function latencyStats(numbers: BenchmarkNumbers): {
  p50: number | null;
  p95: number | null;
  warmupDocs: number;
  measuredDocs: number;
} {
  const lat = numbers.latenciesMs;
  const p50 = lat.length > 0 ? roundPy(median(lat)!, 1) : null;
  const p95 =
    lat.length >= 2
      ? roundPy(quantileExclusive(lat, 20, 18)!, 1)
      : lat.length === 1
        ? roundPy(lat[0]!, 1)
        : null;
  return { p50, p95, warmupDocs: numbers.warmupDocs, measuredDocs: lat.length };
}

export function computeGates(
  numbers: BenchmarkNumbers,
  thresholds: Record<string, number> | null | undefined,
): Record<string, boolean> {
  if (!thresholds) return {};
  const totalHit = [...numbers.perCat.values()].reduce((s, m) => s + m.hit, 0);
  const totalGold = [...numbers.perCat.values()].reduce((s, m) => s + m.total, 0);
  const overall = ratioOf(totalHit, totalGold);
  const person = numbers.perCat.get("person");
  const personRecall = person ? ratioOf(person.hit, person.total) : null;
  const fpr =
    numbers.nonsensitiveChars > 0
      ? {
          maskedNonSensitiveCharCount: numbers.maskedNonsensitiveChars,
          nonSensitiveCharCount: numbers.nonsensitiveChars,
          value: roundPy(numbers.maskedNonsensitiveChars / numbers.nonsensitiveChars, 4),
        }
      : null;
  return {
    "overallRecall>=90%": overall !== null && overall.value >= (thresholds.overallRecall ?? 0.9),
    "personRecall>=90%": personRecall !== null && personRecall.value >= (thresholds.personRecall ?? 0.9),
    "falsePositiveRate<=5%": fpr !== null && fpr.value <= (thresholds.falsePositiveRate ?? 0.05),
  };
}

/** Report object shaped like the Python ruler's report (additive "ruler"
 *  marker plus any stack extras; nothing removed). */
export function buildReport(options: RulerReportOptions): Record<string, unknown> {
  const { numbers } = options;
  const totalHit = [...numbers.perCat.values()].reduce((s, m) => s + m.hit, 0);
  const totalGold = [...numbers.perCat.values()].reduce((s, m) => s + m.total, 0);
  const overall = ratioOf(totalHit, totalGold);
  const personAgg = numbers.perCat.get("person");
  const person = personAgg ? ratioOf(personAgg.hit, personAgg.total) : null;
  const fpr =
    numbers.nonsensitiveChars > 0
      ? {
          maskedNonSensitiveCharCount: numbers.maskedNonsensitiveChars,
          nonSensitiveCharCount: numbers.nonsensitiveChars,
          value: roundPy(numbers.maskedNonsensitiveChars / numbers.nonsensitiveChars, 4),
        }
      : null;
  // perCategory sorted alphabetically, like the Python ruler's sorted() dump.
  const perCategory: Record<string, { recall: RulerRecall }> = {};
  for (const cat of [...numbers.perCat.keys()].sort()) {
    const m = numbers.perCat.get(cat)!;
    const recall = ratioOf(m.hit, m.total);
    if (recall !== null) perCategory[cat] = { recall };
  }
  const benchmark = {
    id: options.benchmarkId,
    revision: options.revision,
    sampleCount: options.sampleCount,
    scoredScope: [...options.scope],
    overallRecall: overall,
    personRecall: person,
    falsePositiveRate: fpr,
    maskedSensitiveChars: numbers.maskedSensitiveChars,
    perCategory,
    latencyMsPerDoc: latencyStats(numbers),
    peakRssMb: peakRssMb(),
    evaluatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  return {
    status: options.status,
    ruler: "typescript-engine-eval-v1",
    release_profile_id: options.releaseProfileId,
    profile_version: options.profileVersion,
    detectors: [...options.detectors],
    detector_stack: options.stack.stackDescriptor(),
    modelAssetsAvailable: options.modelAssetsAvailable,
    claimScope: "specified_benchmark_only",
    benchmark,
    gates: computeGates(numbers, options.thresholds),
    misses: numbers.misses,
    machine: machineInfo(),
    ...(options.extra ?? {}),
  };
}

// --- structural comparison (key-order insensitive) ---------------------------

/** The detection-derived numbers a parity check must agree on. Latency,
 *  peak RSS and machine info are machine/run-dependent by nature and are
 *  deliberately not compared. */
export interface ScoredNumbers {
  revision: unknown;
  sampleCount: unknown;
  scoredScope: unknown;
  perCategory: unknown;
  overallRecall: unknown;
  personRecall: unknown;
  falsePositiveRate: unknown;
  maskedSensitiveChars: unknown;
  misses: unknown;
  gates: unknown;
}

export function scoredNumbers(report: Record<string, unknown>): ScoredNumbers {
  const benchmark = report.benchmark as Record<string, unknown>;
  return {
    revision: benchmark.revision,
    sampleCount: benchmark.sampleCount,
    scoredScope: benchmark.scoredScope,
    perCategory: benchmark.perCategory,
    overallRecall: benchmark.overallRecall,
    personRecall: benchmark.personRecall,
    falsePositiveRate: benchmark.falsePositiveRate,
    maskedSensitiveChars: benchmark.maskedSensitiveChars,
    misses: report.misses,
    gates: report.gates,
  };
}

export const SCORED_NUMBER_FIELDS: Array<keyof ScoredNumbers> = [
  "revision",
  "sampleCount",
  "scoredScope",
  "perCategory",
  "overallRecall",
  "personRecall",
  "falsePositiveRate",
  "maskedSensitiveChars",
  "misses",
  "gates",
];

export function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((x, i) => deepEqualJson(x, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as object).sort();
    const kb = Object.keys(b as object).sort();
    if (ka.length !== kb.length || !ka.every((k, i) => k === kb[i])) return false;
    return ka.every((k) =>
      deepEqualJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    );
  }
  return false;
}
