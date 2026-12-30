// v42 contact/id scorer (ticket 2 acceptance: "v42 contact/id produces
// numbers"). Runs the merged-canon rules over the frozen v42-synthetic
// dataset with the same span-overlap semantics as the frozen Python ruler
// (eval/evaluate_release.py): gold spans = every occurrence of the gold
// surface; a gold span is hit when any predicted span of the same bucket
// overlaps it. Scoped to the contact/id buckets.
//
// Legacy bucket mapping (CONTACT_KINDS = phone/email/weixin/url,
// ID_KINDS = id_card/bank_account/credit_code/case_number/plate/ip) is
// extended with the merged-canon classes that feed the same semantic
// buckets. The baseline (id=0/3, contact=9/15) is read live from the frozen
// release-default.json; exit 0 requires both buckets strictly above it.
//
// Output: eval/v42-contact-id.json in this package (numbers + per-bucket
// detail); stdout prints the summary JSON. Synthetic dataset only.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadCanon } from "../src/rules/canon.ts";
import { scanCanon } from "../src/rules/engine.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", ".."); // packages/engine/tools -> repo root
const datasetPath = resolve(repoRoot, "eval/fixtures/v42-synthetic.jsonl");
const baselinePath = resolve(repoRoot, "eval/results/v42/release-default.json");
const outPath = resolve(here, "..", "eval", "v42-contact-id.json");

// merged-canon category -> legacy contact/id bucket
const CONTACT_CATEGORIES = new Set([
  "phone", "landline", "hotline", "phone_intl", "fax",
  "email", "url", "weixin", "qq", "social_handle",
]);
const ID_CATEGORIES = new Set([
  "id_card", "passport", "hk_macau_permit", "other_cert", "hk_id", "ssn",
  "bank_account", "bank_card", "uscc", "invoice_no", "policy_no", "stock_code",
  "registration_no", "case_no", "case_no_en", "plate", "vin", "ip_v4", "ip_v6",
  "mac", "employee_no",
]);

function bucketOf(category: string): "contact" | "id" | null {
  if (CONTACT_CATEGORIES.has(category)) return "contact";
  if (ID_CATEGORIES.has(category)) return "id";
  return null;
}

function allOccurrences(text: string, surface: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let i = text.indexOf(surface);
  while (i >= 0) {
    spans.push([i, i + surface.length]);
    i = text.indexOf(surface, i + 1);
  }
  return spans;
}

const SCORED = ["person", "org", "location", "project", "contact", "id"] as const;

export interface V42Result {
  contact: {
    hitCount: number;
    groundTruthCount: number;
    value: number;
    baseline: { hitCount: number; groundTruthCount: number; value: number };
    strictlyAboveBaseline: boolean;
    hits: string[];
    misses: string[];
  };
  id: {
    hitCount: number;
    groundTruthCount: number;
    value: number;
    baseline: { hitCount: number; groundTruthCount: number; value: number };
    strictlyAboveBaseline: boolean;
    hits: string[];
    misses: string[];
  };
  falsePositiveRate: {
    maskedNonSensitiveCharCount: number;
    nonSensitiveCharCount: number;
    value: number;
    note: string;
  };
  pass: boolean;
}

export function runV42(writeOutput = true): V42Result {
  const docs = readFileSync(datasetPath, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as {
      id: number;
      text: string;
      entities: Array<{ surface: string; category: string }>;
    });

  const baselineRaw = JSON.parse(readFileSync(baselinePath, "utf8")) as {
    benchmark: {
      perCategory: Record<string, { recall: { hitCount: number; groundTruthCount: number } }>;
    };
  };

  const canon = loadCanon();
  const perBucket = {
    contact: { hit: 0, total: 0, hits: [] as string[], misses: [] as string[] },
    id: { hit: 0, total: 0, hits: [] as string[], misses: [] as string[] },
  };
  let maskedSensitive = 0;
  let maskedNonsensitive = 0;
  let nonsensitiveTotal = 0;

  for (const doc of docs) {
    // Ticket F3: checksum candidates are engine predictions (the checksum-
    // mismatch suspect is detected, kept for human review) — they join the
    // scan so the frozen id gold they overlap records as a hit. Their keep
    // track still excludes them from the false-positive masking count.
    const spans = scanCanon(doc.text, canon, { checksumCandidates: true });
    const preds: Array<{ bucket: "contact" | "id"; start: number; end: number }> = [];
    for (const s of spans) {
      const bucket = bucketOf(s.type);
      if (bucket) preds.push({ bucket, start: s.start, end: s.end });
    }
    // gold spans per scored category (all six, like the frozen ruler)
    const goldByCat = new Map<string, Array<[number, number]>>();
    for (const ent of doc.entities) {
      if ((SCORED as readonly string[]).includes(ent.category)) {
        const list = goldByCat.get(ent.category) ?? [];
        list.push(...allOccurrences(doc.text, ent.surface));
        goldByCat.set(ent.category, list);
      }
    }
    const sensitive = new Set<number>();
    for (const cat of SCORED) {
      for (const [a, b] of goldByCat.get(cat) ?? []) {
        for (let i = a; i < b; i += 1) sensitive.add(i);
      }
    }
    for (const bucket of ["contact", "id"] as const) {
      for (const [a, b] of goldByCat.get(bucket) ?? []) {
        perBucket[bucket].total += 1;
        const surface = doc.text.slice(a, b);
        const hit = preds.some(
          (p) => p.bucket === bucket && p.start < b && a < p.end,
        );
        if (hit) {
          perBucket[bucket].hit += 1;
          perBucket[bucket].hits.push(`${doc.id}:${surface}`);
        } else {
          perBucket[bucket].misses.push(`${doc.id}:${surface}`);
        }
      }
    }
    // false-positive masking: predicted spans on non-keep tracks only
    for (const s of spans) {
      if (s.track === "keep") continue;
      for (let i = s.start; i < s.end; i += 1) {
        if (sensitive.has(i)) maskedSensitive += 1;
        else maskedNonsensitive += 1;
      }
    }
    nonsensitiveTotal += Math.max(doc.text.length - sensitive.size, 0);
  }

  const baselineContact = baselineRaw.benchmark.perCategory.contact!.recall;
  const baselineId = baselineRaw.benchmark.perCategory.id!.recall;

  const result: V42Result = {
    contact: {
      hitCount: perBucket.contact.hit,
      groundTruthCount: perBucket.contact.total,
      value: Number((perBucket.contact.hit / perBucket.contact.total).toFixed(4)),
      baseline: baselineContact,
      strictlyAboveBaseline: perBucket.contact.hit > baselineContact.hitCount,
      hits: perBucket.contact.hits,
      misses: perBucket.contact.misses,
    },
    id: {
      hitCount: perBucket.id.hit,
      groundTruthCount: perBucket.id.total,
      value: Number((perBucket.id.hit / perBucket.id.total).toFixed(4)),
      baseline: baselineId,
      strictlyAboveBaseline: perBucket.id.hit > baselineId.hitCount,
      hits: perBucket.id.hits,
      misses: perBucket.id.misses,
    },
    falsePositiveRate: {
      maskedNonSensitiveCharCount: maskedNonsensitive,
      nonSensitiveCharCount: nonsensitiveTotal,
      value: Number(
        (nonsensitiveTotal > 0 ? maskedNonsensitive / nonsensitiveTotal : 0).toFixed(4),
      ),
      note: "non-keep-track predicted chars only; frozen ruler counted every detection incl. keep/classify spans",
    },
    pass:
      perBucket.contact.hit > baselineContact.hitCount &&
      perBucket.id.hit > baselineId.hitCount,
  };

  if (writeOutput) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(result, null, 2) + "\n", "utf8");
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = runV42(!process.argv.slice(2).includes("--no-write"));
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exit(1);
}
