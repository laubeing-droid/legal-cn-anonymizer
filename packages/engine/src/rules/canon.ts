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

import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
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
  /** Field-universe tier the default switch is mapped from (ticket F2):
   *  "universe-tier:核心" | "universe-tier:扩展" | "universe-tier:挂起" |
   *  "universe-tier:V2". */
  provenance: string;
  /** V2 categories only: the perception component whose presence decides the
   *  default (face | seal | barcode | fingerprint). */
  perception?: string;
  /** True for canon skeleton keys outside the 56 field-universe rows. */
  skeleton: boolean;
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
  /** Hash of the exact source bytes parsed into this cached canon, not a later file read. */
  sourceSha256: string;
}

export interface CanonLoadOptions {
  /** Force-enable these categories regardless of the switch matrix. */
  enable?: readonly string[];
  /** Force-disable these categories regardless of the switch matrix. */
  disable?: readonly string[];
  /** Ignore the switch matrix and enable every category (fixture audits). */
  enableAll?: boolean;
}

// --- package-local paths (packageRoot/canonRulesPath live with the V2
// --- perception helpers below; single definition each) ------------------------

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
  value = value.replace(/[\s\u200b\ufeff]/g, "");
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

export function birthDateValid(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 8 && /^\d{8}$/.test(value)) {
    value = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
  }
  const parts = value.match(/^(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?$/);
  if (!parts) return false;
  const [, y, m, d] = parts;
  const date = new Date(0);
  date.setUTCFullYear(Number(y), Number(m) - 1, Number(d));
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() + 1 === Number(m) && date.getUTCDate() === Number(d);
}

export const ipv6Valid = (value: string): boolean => isIP(value) === 6;

const CHECKSUMS: Record<string, (v: string) => boolean> = {
  id_card: idCardChecksumValid,
  uscc: usccChecksumValid,
  luhn: luhnValid,
  ipv4: ipv4Valid,
  ipv6: ipv6Valid,
  birth_date: birthDateValid,
};

// --- loading -------------------------------------------------------------------

// Ticket F2 switch-matrix mapping: the four provenance values and the tier ->
// default rule they encode. Enforced fail-closed at load: a category whose
// static enabled contradicts its provenance tier (or a V2 category without a
// perception slot) is a canon contract breach, not a silent default.
const PROVENANCES = [
  "universe-tier:核心",
  "universe-tier:扩展",
  "universe-tier:挂起",
  "universe-tier:V2",
] as const;

// V2 perception slots and the load-time presence probes behind them.
//   face        — YuNet detector assets (models manifest "face" section)
//   seal        — seal-detector assets (models manifest "seal" section)
//   barcode     — zxing-wasm reader (runtime dependency resolvable)
//   fingerprint — no perception component exists in the engine (wave 3 has
//                 face/seal/barcode/ocr/signature only) -> always absent
const PERCEPTION_SLOTS = ["face", "seal", "barcode", "fingerprint"] as const;

interface RawCategory {
  label: string;
  track: string;
  enabled?: boolean;
  tier: string;
  provenance: string;
  perception?: string;
  skeleton?: boolean;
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

// --- V2 perception presence (ticket F2: 感知件在场才默认开) --------------------

function packageRoot(): string {
  // src/rules/canon.ts -> package root; dist/rules/canon.js -> package root.
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export function canonRulesPath(): string {
  return resolve(packageRoot(), "rules", "cn-canon-v1.yaml");
}

interface MasterModels {
  /** Directory containing models/manifest.json (walked up from the package). */
  dir: string;
  manifest: Record<string, unknown>;
}

function masterModels(): MasterModels | null {
  let dir = packageRoot();
  for (let i = 0; i < 8; i += 1) {
    const manifestPath = resolve(dir, "models", "manifest.json");
    if (existsSync(manifestPath)) {
      try {
        return { dir, manifest: JSON.parse(readFileSync(manifestPath, "utf8")) };
      } catch {
        return null; // corrupt manifest = asset face unverifiable -> absent
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** Manifest section lists hash-locked pins ("models/<path>"); presence = the
 *  section exists and at least one pinned file exists on disk. */
function manifestSlotPresent(models: MasterModels, section: string): boolean {
  const sec = models.manifest[section];
  if (sec === null || typeof sec !== "object") return false;
  const files = (sec as { files?: unknown }).files;
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.some((f) => {
    const path = (f as { path?: unknown }).path;
    if (typeof path !== "string" || path.length === 0) return false;
    // Manifest pins are repo-root relative ("models/<path>"); models.dir is
    // the directory CONTAINING models/, so the pin resolves verbatim.
    return existsSync(resolve(models.dir, path));
  });
}

function zxingReaderPresent(): boolean {
  try {
    import.meta.resolve("zxing-wasm");
    return true;
  } catch {
    return false;
  }
}

const presenceMemo = new Map<string, boolean>();

/**
 * Whether the named V2 perception component is present on this machine.
 * Memoized per process (machine state does not change mid-run). Unknown
 * slots throw — the canon contract names every perception slot it uses.
 */
export function perceptionPresent(slot: string): boolean {
  const hit = presenceMemo.get(slot);
  if (hit !== undefined) return hit;
  let present: boolean;
  switch (slot as (typeof PERCEPTION_SLOTS)[number]) {
    case "face":
    case "seal": {
      const models = masterModels();
      present = models !== null && manifestSlotPresent(models, slot);
      break;
    }
    case "barcode":
      present = zxingReaderPresent();
      break;
    case "fingerprint":
      present = false; // no fingerprint perception component in the engine
      break;
    default:
      throw new Error(
        `rules canon: unknown perception slot "${slot}" (known: ${PERCEPTION_SLOTS.join(", ")})`,
      );
  }
  presenceMemo.set(slot, present);
  return present;
}

function parseCanon(raw: RawCanon, sourcePath: string, options: CanonLoadOptions, sourceSha256: string): Canon {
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
    // Switch-matrix contract (ticket F2): every category maps its default
    // from the field-universe tier. Fail closed on any drift between the
    // declared provenance tier and the shipped default.
    if (!(PROVENANCES as readonly string[]).includes(c.provenance)) {
      throw new Error(
        `rules canon: category ${key} has invalid provenance "${c.provenance}" — the switch matrix maps every category from its field-universe tier (${PROVENANCES.join(" | ")})`,
      );
    }
    const universe = c.universe ?? [];
    const skeleton = c.skeleton === true;
    if (skeleton !== (universe.length === 0)) {
      throw new Error(
        `rules canon: category ${key} skeleton flag must match an empty universe list (skeleton=${skeleton}, universe rows=${universe.length})`,
      );
    }
    let enabled: boolean;
    if (c.perception !== undefined) {
      if (c.provenance !== "universe-tier:V2") {
        throw new Error(
          `rules canon: category ${key} declares perception "${c.perception}" outside a universe-tier:V2 provenance`,
        );
      }
      if (!(PERCEPTION_SLOTS as readonly string[]).includes(c.perception)) {
        throw new Error(
          `rules canon: category ${key} names unknown perception slot "${c.perception}" (known: ${PERCEPTION_SLOTS.join(", ")})`,
        );
      }
      enabled = perceptionPresent(c.perception); // V2: 感知件在场才默认开
    } else {
      if (c.provenance === "universe-tier:V2") {
        throw new Error(
          `rules canon: category ${key} is universe-tier:V2 without a perception slot`,
        );
      }
      enabled = c.enabled === true;
      if (c.provenance === "universe-tier:挂起" && enabled) {
        throw new Error(
          `rules canon: category ${key} is universe-tier:挂起 but ships enabled`,
        );
      }
      if (
        (c.provenance === "universe-tier:核心" || c.provenance === "universe-tier:扩展") &&
        !enabled
      ) {
        throw new Error(
          `rules canon: category ${key} is ${c.provenance} but ships disabled — core/extended categories default on (owner ruling A2, ticket F2)`,
        );
      }
    }
    if (options.enableAll) enabled = true;
    if (enable.has(key)) enabled = true;
    if (disable.has(key)) enabled = false;
    categories.set(key, {
      key,
      label: c.label,
      track: c.track,
      enabled,
      tier: c.tier,
      provenance: c.provenance,
      perception: c.perception,
      skeleton,
      layer: c.layer,
      universe,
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
      re = new RegExp(r.pattern, r.group ? "dgu" : "gu");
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
    sourceSha256,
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
  const bytes = readFileSync(sourcePath);
  const raw = parse(bytes.toString("utf8")) as RawCanon;
  const canon = parseCanon(raw, sourcePath, options, createHash("sha256").update(bytes).digest("hex"));
  cache.set(key, canon);
  return canon;
}
