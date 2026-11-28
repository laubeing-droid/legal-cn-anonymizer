// Rule canon loader & compiler (ticket 2). Loads the merged-canon YAML from
// rules/ (the 57-key classical backbone + real-estate family + 49-key face +
// 15 org-nature groups + switch default matrix), compiles each rule into a
// JS RegExp and hands spans to the rules engine.
//
// This is the asset-loading boundary, so it fails closed:
//   - unknown schema / unknown checksum name / unknown category -> throw
//   - variable-length lookbehind in any pattern -> throw (JS-dialect rule)
// Guide words are expressed as context-window searches, never as variable-
// length lookbehind constructs.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { Track } from "../modes.ts";

export interface CanonCategory {
  key: string;
  label: string;
  track: Track;
  enabled: boolean;
  tier: string;
  defaultSource: string;
  layer?: string;
  universe: string[];
  note?: string;
}

export interface CanonRule {
  id: string;
  category: string;
  re: RegExp;
  checksum?: string;
  contextRe?: RegExp;
  contextWindow: number;
  group: number;
  rejectRe?: RegExp;
  note?: string;
}

export interface CanonLexicon {
  name: string;
  universe: string[];
  note?: string;
  words: string[];
}

export interface CanonUniverseEntry {
  field: string;
  status: "rule" | "delegated" | "suspended";
  layer?: string;
  ticket?: string;
  reason?: string;
  note?: string;
}

export interface Canon {
  schema: string;
  profileId: string;
  categories: Map<string, CanonCategory>;
  rules: CanonRule[];
  lexicons: CanonLexicon[];
  universe: CanonUniverseEntry[];
  matrix: { principle: string; referenceOn: string[]; referenceOff: string[] };
  sourcePath: string;
}

export interface CanonLoadOptions {
  /** Force-enable these categories regardless of the switch matrix. */
  enable?: readonly string[];
  /** Force-disable these categories regardless of the switch matrix. */
  disable?: readonly string[];
  /** Ignore the switch matrix and enable every category (fixture audits). */
  enableAll?: boolean;
}

// --- package-local paths -----------------------------------------------------

function packageRoot(): string {
  // src/rules/canon.ts -> package root; dist/rules/canon.js -> package root.
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export function canonRulesPath(): string {
  return resolve(packageRoot(), "rules", "cn-canon-v1.yaml");
}

// --- fixed-length lookbehind guard (fail-closed, JS dialect) ------------------

export function assertFixedLookbehind(source: string, ruleId: string): void {
  for (let i = source.indexOf("(?<"); i !== -1; i = source.indexOf("(?<", i + 1)) {
    const head = source.slice(i, i + 4);
    if (head !== "(?<=" && head !== "(?<!") continue;
    let depth = 1;
    let j = i + head.length;
    for (; j < source.length && depth > 0; j += 1) {
      const c = source[j];
      if (c === "\\") { j += 1; continue; }
      if (c === "[") {
        let k = j + 1;
        for (; k < source.length; k += 1) {
          if (source[k] === "\\") { k += 1; continue; }
          if (source[k] === "]") break;
        }
        j = k;
        continue;
      }
      if (c === "(") depth += 1;
      else if (c === ")") depth -= 1;
    }
    const body = source.slice(i + head.length, j - 1);
    // Reject quantifiers outright; alternations must be equal fixed length.
    for (let k = 0; k < body.length; k += 1) {
      const c = body[k];
      if (c === "\\") { k += 1; continue; }
      if (c === "[") {
        let m = k + 1;
        for (; m < body.length; m += 1) {
          if (body[m] === "\\") { m += 1; continue; }
          if (body[m] === "]") break;
        }
        k = m;
        continue;
      }
      if (c === "(") {
        let depth2 = 1;
        let m = k + 1;
        for (; m < body.length && depth2 > 0; m += 1) {
          if (body[m] === "\\") { m += 1; continue; }
          if (body[m] === "[") {
            let q = m + 1;
            for (; q < body.length; q += 1) {
              if (body[q] === "\\") { q += 1; continue; }
              if (body[q] === "]") break;
            }
            m = q;
            continue;
          }
          if (body[m] === "(") depth2 += 1;
          else if (body[m] === ")") depth2 -= 1;
        }
        k = m - 1;
        continue;
      }
      if (c === "*" || c === "+" || c === "{" || c === "?") {
        throw new Error(
          `rules canon: rule ${ruleId} uses a variable-length lookbehind (quantifier in "${body}") — forbidden by the JS-dialect canon contract`,
        );
      }
    }
    const lengths: number[] = [];
    let len = 0;
    for (let k = 0; k < body.length; k += 1) {
      const c = body[k];
      if (c === "\\") { len += 1; k += 1; continue; }
      if (c === "[") {
        let m = k + 1;
        for (; m < body.length; m += 1) {
          if (body[m] === "\\") { m += 1; continue; }
          if (body[m] === "]") break;
        }
        len += 1;
        k = m;
        continue;
      }
      if (c === "(") {
        let depth2 = 1;
        let m = k + 1;
        for (; m < body.length && depth2 > 0; m += 1) {
          if (body[m] === "\\") { m += 1; continue; }
          if (body[m] === "[") {
            let q = m + 1;
            for (; q < body.length; q += 1) {
              if (body[q] === "\\") { q += 1; continue; }
              if (body[q] === "]") break;
            }
            m = q;
            continue;
          }
          if (body[m] === "(") depth2 += 1;
          else if (body[m] === ")") depth2 -= 1;
        }
        len += 1;
        k = m - 1;
        continue;
      }
      if (c === "|") { lengths.push(len); len = 0; continue; }
      len += 1;
    }
    lengths.push(len);
    if (lengths.some((l) => l !== lengths[0])) {
      throw new Error(
        `rules canon: rule ${ruleId} lookbehind alternatives have unequal lengths (${lengths.join("/")}) — forbidden by the JS-dialect canon contract`,
      );
    }
    i = j; // continue scanning after this group
  }
}

// --- checksum validators (ported from our own detector suite) -----------------

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CODES = "10X98765432";

export function idCardChecksumValid(value: string): boolean {
  if (value.length !== 18) return false;
  let total = 0;
  for (let i = 0; i < 17; i += 1) {
    const digit = Number(value[i]);
    if (Number.isNaN(digit)) return false;
    total += digit * ID_WEIGHTS[i]!;
  }
  return ID_CODES[total % 11] === value[17]!.toUpperCase();
}

const USCC_CHARS = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const USCC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

export function usccChecksumValid(value: string): boolean {
  if (value.length !== 18) return false;
  let total = 0;
  for (let i = 0; i < 17; i += 1) {
    const idx = USCC_CHARS.indexOf(value[i]!);
    if (idx < 0) return false;
    total += idx * USCC_WEIGHTS[i]!;
  }
  const check = (31 - (total % 31)) % 31;
  return USCC_CHARS[check] === value[17];
}

export function luhnValid(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;
  let checksum = 0;
  const parity = value.length % 2;
  for (let i = 0; i < value.length; i += 1) {
    let d = Number(value[i]!);
    if (i % 2 === parity) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    checksum += d;
  }
  return checksum % 10 === 0;
}

export function ipv4Valid(value: string): boolean {
  return value.split(".").every((p) => {
    const n = Number(p);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

const CHECKSUMS: Record<string, (v: string) => boolean> = {
  id_card: idCardChecksumValid,
  uscc: usccChecksumValid,
  luhn: luhnValid,
  ipv4: ipv4Valid,
};

// --- loading -------------------------------------------------------------------

interface RawCategory {
  label: string;
  track: string;
  enabled: boolean;
  tier: string;
  default_source: string;
  layer?: string;
  universe?: string[];
  note?: string;
}

interface RawRule {
  id: string;
  category: string;
  pattern: string;
  checksum?: string;
  context?: string;
  context_window?: number;
  group?: number;
  reject_within?: string;
  note?: string;
}

interface RawCanon {
  schema: string;
  profile_id: string;
  switch_matrix: { principle: string; reference_on: string[]; reference_off: string[] };
  categories: Record<string, RawCategory>;
  rules: RawRule[];
  lexicons?: Array<{ name: string; universe?: string[]; note?: string; words: string[] }>;
  universe: Record<
    string,
    { status: string; layer?: string; ticket?: string; reason?: string; note?: string }
  >;
}

function parseCanon(raw: RawCanon, sourcePath: string, options: CanonLoadOptions): Canon {
  if (raw.schema !== "rules-canon-v1") {
    throw new Error(`rules canon: unexpected schema "${raw.schema}" in ${sourcePath}`);
  }
  const enable = new Set(options.enable ?? []);
  const disable = new Set(options.disable ?? []);

  const categories = new Map<string, CanonCategory>();
  for (const [key, c] of Object.entries(raw.categories)) {
    if (c.track !== "replace" && c.track !== "mask" && c.track !== "keep") {
      throw new Error(`rules canon: category ${key} has invalid track "${c.track}"`);
    }
    let enabled = c.enabled === true;
    if (options.enableAll) enabled = true;
    if (enable.has(key)) enabled = true;
    if (disable.has(key)) enabled = false;
    categories.set(key, {
      key,
      label: c.label,
      track: c.track,
      enabled,
      tier: c.tier,
      defaultSource: c.default_source,
      layer: c.layer,
      universe: c.universe ?? [],
      note: c.note,
    });
  }

  const rules: CanonRule[] = [];
  for (const r of raw.rules) {
    const category = categories.get(r.category);
    if (!category) {
      throw new Error(`rules canon: rule ${r.id} references unknown category "${r.category}"`);
    }
    if (r.checksum !== undefined && !CHECKSUMS[r.checksum]) {
      throw new Error(`rules canon: rule ${r.id} references unknown checksum "${r.checksum}"`);
    }
    assertFixedLookbehind(r.pattern, r.id);
    let re: RegExp;
    try {
      re = new RegExp(r.pattern, "gu");
    } catch (error) {
      throw new Error(
        `rules canon: rule ${r.id} failed to compile: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    rules.push({
      id: r.id,
      category: r.category,
      re,
      checksum: r.checksum,
      contextRe: r.context !== undefined ? new RegExp(r.context, "u") : undefined,
      contextWindow: r.context_window ?? 12,
      group: r.group ?? 0,
      rejectRe: r.reject_within !== undefined ? new RegExp(r.reject_within, "u") : undefined,
      note: r.note,
    });
  }

  const universe = Object.entries(raw.universe).map(([field, e]) => {
    if (e.status !== "rule" && e.status !== "delegated" && e.status !== "suspended") {
      throw new Error(`rules canon: universe field "${field}" has invalid status "${e.status}"`);
    }
    return {
      field,
      status: e.status as CanonUniverseEntry["status"],
      layer: e.layer,
      ticket: e.ticket,
      reason: e.reason,
      note: e.note,
    };
  });

  return {
    schema: raw.schema,
    profileId: raw.profile_id,
    categories,
    rules,
    lexicons: (raw.lexicons ?? []).map((l) => ({
      name: l.name,
      universe: l.universe ?? [],
      note: l.note,
      words: l.words,
    })),
    universe,
    matrix: {
      principle: raw.switch_matrix.principle,
      referenceOn: raw.switch_matrix.reference_on,
      referenceOff: raw.switch_matrix.reference_off,
    },
    sourcePath,
  };
}

const cache = new Map<string, Canon>();

function cacheKey(options: CanonLoadOptions): string {
  return JSON.stringify([
    [...(options.enable ?? [])],
    [...(options.disable ?? [])],
    options.enableAll === true,
  ]);
}

/** Load (and memoize) the merged rules canon. Throws on any contract breach. */
export function loadCanon(options: CanonLoadOptions = {}): Canon {
  const key = cacheKey(options);
  const hit = cache.get(key);
  if (hit) return hit;
  const sourcePath = canonRulesPath();
  const raw = parse(readFileSync(sourcePath, "utf8")) as RawCanon;
  const canon = parseCanon(raw, sourcePath, options);
  cache.set(key, canon);
  return canon;
}
