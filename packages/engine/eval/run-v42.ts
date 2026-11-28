// v42 ruler runner (ticket 7b). Runs one detector stack over the frozen
// synthetic benchmark with the frozen Python-ruler scoring semantics.
//
//   node eval/run-v42.ts --stack cnrules   # legacy cn-rules port (对拍口)
//   node eval/run-v42.ts --stack engine    # deployed TS engine stack (v42 baseline)
//
// Options:
//   --config <path>    ruler config fixture (default per stack)
//   --dataset <path>   frozen benchmark dataset (default: repo-root frozen fixture)
//   --output <path>    report JSON (default per stack)
//   --compare <path>   compare against the Python ruler's report (对拍); writes
//                      a parity record JSON and exits 1 on any mismatch
//   --parity-out <path>  parity record path (default eval/results/v42-parity.json)
//   --python-report-sha256 <hex>  binds the compared Python report by hash
//   --strict           exit 2 when the configured gates are not met (the
//                      baseline record exits 0 with gates recorded honestly)
//
// Exit codes (mirror the frozen ruler where applicable):
//   0 measured (and parity matched / no compare)
//   1 parity mismatch
//   2 gates NOT met (--strict only)
//   4 missing component / engine unavailable (no scores claimed)
//   5 internal error
//
// All materials are synthetic; leaked-surface listings are synthetic on purpose.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildReport,
  loadDataset,
  runBenchmark,
  SCORED,
  sha256Hex,
  deepEqualJson,
  SCORED_NUMBER_FIELDS,
  scoredNumbers,
  type ScoredCategory,
} from "./ruler.ts";
import { createEngineStack, createLegacyStack, type EngineStack } from "./detectors.ts";

const here = dirname(fileURLToPath(import.meta.url));
const evalDir = here; // packages/engine/eval
const repoRoot = resolve(here, "..", "..", ".."); // eval -> packages/engine -> packages -> repo root

interface RulerConfig {
  release_profile_id: string;
  profile_version: string;
  detectors: string[];
  llm?: { enabled?: boolean };
  benchmark_id?: string;
  dataset_revision_sha256?: string;
  thresholds?: Record<string, number> | null;
}

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

async function main(): Promise<number> {
  const stackKind = argValue("--stack") ?? "engine";
  if (stackKind !== "cnrules" && stackKind !== "engine") {
    console.error(`unknown --stack ${stackKind} (cnrules|engine)`);
    return 5;
  }
  const defaultConfig =
    stackKind === "cnrules"
      ? resolve(evalDir, "fixtures", "v42-cnrules-parity.json")
      : resolve(evalDir, "fixtures", "v42-release-ts.json");
  const defaultOutput =
    stackKind === "cnrules"
      ? resolve(evalDir, "results", "v42-parity-ts.json")
      : resolve(evalDir, "results", "v42-ts.json");
  const configPath = resolve(argValue("--config") ?? defaultConfig);
  const datasetPath = resolve(argValue("--dataset") ?? resolve(repoRoot, "eval", "fixtures", "v42-synthetic.jsonl"));
  const outputPath = resolve(argValue("--output") ?? defaultOutput);

  const config = JSON.parse(readFileSync(configPath, "utf8")) as RulerConfig;
  const dataset = loadDataset(datasetPath, config.dataset_revision_sha256);
  const scope = SCORED as readonly ScoredCategory[];

  const stack =
    stackKind === "cnrules"
      ? createLegacyStack()
      : createEngineStack();

  try {
    // Engine stack: a configured-but-unavailable model component is a named
    // CLOSED_BLOCK (mirror of the frozen ruler's model_missing path).
    if (stackKind === "engine") {
      const engineStack = stack as EngineStack;
      await engineStack.detect(dataset.docs[0]!.text); // probes NER availability
      if (engineStack.ner !== null && !engineStack.ner.available) {
        const report = {
          status: "CLOSED_BLOCK/model_missing",
          ruler: "typescript-engine-eval-v1",
          release_profile_id: config.release_profile_id,
          profile_version: config.profile_version,
          detectors: config.detectors,
          detector_stack: engineStack.stackDescriptor(),
          missing_components: [`ner-cn-v3: ${engineStack.ner.reason}`],
          modelAssetsAvailable: false,
          claimScope: "specified_benchmark_only",
          benchmark: null,
          machine: null,
        };
        mkdirSync(dirname(outputPath), { recursive: true });
        writeFileSync(outputPath, JSON.stringify(report, null, 2) + "\n", "utf8");
        console.error("missing components:", report.missing_components);
        return 4;
      }
    }

    const numbers = await runBenchmark(dataset.docs, stack, scope);
    const report = buildReport({
      status: "MEASURED",
      releaseProfileId: config.release_profile_id,
      profileVersion: config.profile_version,
      detectors: config.detectors,
      stack,
      benchmarkId: config.benchmark_id ?? "v42-synthetic",
      revision: dataset.revision,
      sampleCount: dataset.docs.length,
      scope,
      numbers,
      thresholds: config.thresholds ?? null,
      modelAssetsAvailable: true,
      ...(stackKind === "engine"
        ? { extra: { ner: (stack as EngineStack).ner } }
        : {}),
    });
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, JSON.stringify(report, null, 2) + "\n", "utf8");

    const benchmark = report.benchmark as Record<string, unknown>;
    console.log(
      JSON.stringify(
        {
          profile: config.release_profile_id,
          stack: stackKind,
          gates: report.gates,
          overall: benchmark.overallRecall,
          person: benchmark.personRecall,
          fpr: benchmark.falsePositiveRate,
          p95: (benchmark.latencyMsPerDoc as Record<string, unknown>).p95,
        },
        null,
        2,
      ),
    );
    console.error(`→ ${outputPath}`);

    // gates enforcement only under --strict (baseline records exit 0)
    const gates = report.gates as Record<string, boolean>;
    let exit = 0;
    if (hasFlag("--strict") && Object.keys(gates).length > 0 && !Object.values(gates).every(Boolean)) {
      exit = 2;
    }

    const comparePath = argValue("--compare");
    if (comparePath !== undefined) {
      const pythonReportPath = resolve(comparePath);
      const pythonRaw = readFileSync(pythonReportPath);
      const pythonSha = sha256Hex(pythonRaw);
      const expectedSha = argValue("--python-report-sha256");
      if (expectedSha !== undefined && pythonSha !== expectedSha) {
        console.error(
          `python report sha mismatch: expected ${expectedSha}, got ${pythonSha} (${pythonReportPath})`,
        );
        return 5;
      }
      const pythonReport = JSON.parse(pythonRaw.toString("utf8")) as Record<string, unknown>;
      const py = scoredNumbers(pythonReport);
      const ts = scoredNumbers(report);
      const parity = {
        schemaVersion: "v42-parity-v1",
        comparedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        config: configPath,
        dataset: datasetPath,
        fixtureIdentity: {
          pinnedRevisionSha256: config.dataset_revision_sha256 ?? null,
          datasetRevisionSha256: dataset.revision,
          rawWorkingTreeSha256: dataset.rawWorkingTreeSha256,
          note: "dataset normalized to the committed LF byte form; raw working-tree hash records the checkout EOL artifact",
        },
        pythonReport: {
          path: pythonReportPath,
          sha256: pythonSha,
          ruler: pythonReport.ruler ?? "legacy-python-eval/evaluate_release.py",
        },
        typescriptReport: { path: outputPath, sha256: sha256Hex(readFileSync(outputPath)) },
        comparedFields: SCORED_NUMBER_FIELDS,
        match: {} as Record<string, boolean>,
      };
      const matches: Record<string, boolean> = {};
      let allMatch = true;
      for (const key of SCORED_NUMBER_FIELDS) {
        const ok = deepEqualJson(py[key], ts[key]);
        matches[key] = ok;
        if (!ok) allMatch = false;
      }
      parity.match = matches;
      (parity as Record<string, unknown>).allMatch = allMatch;
      const parityOut = resolve(argValue("--parity-out") ?? resolve(evalDir, "results", "v42-parity.json"));
      mkdirSync(dirname(parityOut), { recursive: true });
      writeFileSync(parityOut, JSON.stringify(parity, null, 2) + "\n", "utf8");
      console.error(`→ ${parityOut}`);
      console.log(JSON.stringify({ allMatch, match: matches }));
      if (!allMatch && exit === 0) exit = 1;
    }

    return exit;
  } finally {
    await stack.dispose();
  }
}

process.exitCode = await main();
