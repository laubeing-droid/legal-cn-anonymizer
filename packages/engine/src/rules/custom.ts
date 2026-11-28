// Custom rules store + JSON change protocol (aggregated ledger rows A13/D6,
// ticket 23). The protocol follows the mechanism contract pinned in the
// mechanism spec of the rules-CLI donor: revision-guarded add/update/remove/
// enable operations over a JSON document, persisted beside the app config.
// The donor's spreadsheetHeaderSearchRows idea is the store-level setting
// naming which spreadsheet rows are searched as header rows — the workbook
// writeback already consumes that option (ticket 10); this store persists it.
// Blacklist / whitelist literals ride the same store (whitelist exempts an
// exactly-matching detected surface; blacklist adds a deterministic literal
// detection, disposition follows the global mode like any other span).
//
// Fail-closed at the asset-loading boundary (same discipline as canon.ts):
//   - unknown schema / unknown verb key / bad type -> named error
//   - pattern compilation + fixed-length-lookbehind guard -> named error
//   - revision mismatch / add-existing / update-missing / remove-missing
//     / list conflicts -> named errors (CLI usage errors, exit 2)
//
// The rules store is user-authored local configuration; it is NOT the matter
// code table (the identity mapping stays under the vault directory).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertFixedLookbehind } from "./canon.ts";
import { dedupeLongest, type RuleSpan } from "./engine.ts";
import type { Track } from "../modes.ts";

export const CUSTOM_RULES_SCHEMA = "custom-rules-v1";

/** A literal in both lists is a contradiction — the apply rejects it. */
export class RulesStoreError extends Error {
  constructor(code: string, detail: string) {
    super(`${code}: ${detail}`);
    this.name = "RulesStoreError";
  }
}

export interface CustomRuleRecord {
  id: string;
  /** JS RegExp source, compiled with the "gu" flags (canon dialect). */
  pattern: string;
  /** Label used for alias codes and receipt spans (functional wording). */
  label?: string;
  /** Disposition track; "mask" (default) or "replace". */
  track?: Track;
  /** Disabled rules stay in the store but never scan. */
  enabled?: boolean;
  note?: string;
}

export interface CustomRulesStore {
  schemaVersion: string;
  revision: number;
  rules: CustomRuleRecord[];
  /** Literal surfaces force-detected on every run (黑名单). */
  blacklist: string[];
  /** Literal surfaces exempt from masking when detected exactly (白名单). */
  whitelist: string[];
  /** Spreadsheet rows searched as header rows (the workbook option surface). */
  spreadsheetHeaderSearchRows?: number[];
}

export const DEFAULT_RULE_LABEL = "自定义规则";

export function emptyRulesStore(): CustomRulesStore {
  return {
    schemaVersion: CUSTOM_RULES_SCHEMA,
    revision: 0,
    rules: [],
    blacklist: [],
    whitelist: [],
  };
}

/** Default store path: beside the vault root inside the app base directory
 *  (~/.legal-cn-anonymizer/custom-rules.json). Configuration, not mappings —
 *  the vault directory itself stays the identity-mapping boundary. */
export function defaultRulesStorePath(vaultRoot: string): string {
  return join(dirname(vaultRoot), "custom-rules.json");
}

// --- validation ---------------------------------------------------------------

function isTrack(value: unknown): value is Track {
  return value === "replace" || value === "mask";
}

function validateRuleRecord(record: unknown, context: string): CustomRuleRecord {
  if (typeof record !== "object" || record === null) {
    throw new RulesStoreError("rules_bad_rule", `${context}: entry is not an object`);
  }
  const raw = record as Record<string, unknown>;
  const known = new Set(["id", "pattern", "label", "track", "enabled", "note"]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) {
      throw new RulesStoreError("rules_bad_rule", `${context}: unknown field "${key}"`);
    }
  }
  const id = raw.id;
  if (typeof id !== "string" || !/^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/.test(id)) {
    throw new RulesStoreError(
      "rules_bad_rule",
      `${context}: id must match [0-9A-Za-z][0-9A-Za-z._-]{0,63}`,
    );
  }
  const pattern = raw.pattern;
  if (typeof pattern !== "string" || pattern.length === 0) {
    throw new RulesStoreError("rules_bad_rule", `${context} (${id}): pattern must be a non-empty string`);
  }
  try {
    assertFixedLookbehind(pattern, id);
    new RegExp(pattern, "gu"); // compile check only; scanning re-compiles
  } catch (error) {
    throw new RulesStoreError(
      "rules_bad_rule",
      `${context} (${id}): pattern does not compile under the canon dialect — ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (raw.track !== undefined && !isTrack(raw.track)) {
    throw new RulesStoreError("rules_bad_rule", `${context} (${id}): track must be "mask" or "replace"`);
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    throw new RulesStoreError("rules_bad_rule", `${context} (${id}): enabled must be a boolean`);
  }
  if (raw.label !== undefined && typeof raw.label !== "string") {
    throw new RulesStoreError("rules_bad_rule", `${context} (${id}): label must be a string`);
  }
  if (raw.note !== undefined && typeof raw.note !== "string") {
    throw new RulesStoreError("rules_bad_rule", `${context} (${id}): note must be a string`);
  }
  return {
    id,
    pattern,
    ...(raw.label !== undefined ? { label: raw.label } : {}),
    ...(raw.track !== undefined ? { track: raw.track as Track } : {}),
    ...(raw.enabled !== undefined ? { enabled: raw.enabled } : {}),
    ...(raw.note !== undefined ? { note: raw.note } : {}),
  };
}

function validateLiteralList(values: unknown, list: string): string[] {
  if (!Array.isArray(values) || values.some((v) => typeof v !== "string")) {
    throw new RulesStoreError("rules_bad_document", `${list} must be an array of strings`);
  }
  const out = values as string[];
  if (out.some((v) => v.length === 0)) {
    throw new RulesStoreError("rules_bad_document", `${list} entries must be non-empty`);
  }
  return [...new Set(out)];
}

function validateHeaderRows(values: unknown): number[] {
  if (!Array.isArray(values) || values.some((v) => typeof v !== "number" || !Number.isInteger(v) || v < 1)) {
    throw new RulesStoreError(
      "rules_bad_document",
      "spreadsheetHeaderSearchRows must be an array of 1-based row numbers",
    );
  }
  return [...new Set(values as number[])].sort((a, b) => a - b);
}

function checkListConflict(blacklist: readonly string[], whitelist: readonly string[]): void {
  const white = new Set(whitelist);
  const clash = blacklist.find((entry) => white.has(entry));
  if (clash !== undefined) {
    throw new RulesStoreError(
      "rules_list_conflict",
      "a literal cannot sit in both the blacklist and the whitelist",
    );
  }
}

/** Parse + validate a store document (fail-closed). */
export function parseRulesStore(raw: unknown): CustomRulesStore {
  if (typeof raw !== "object" || raw === null) {
    throw new RulesStoreError("rules_bad_document", "store document is not an object");
  }
  const doc = raw as Record<string, unknown>;
  if (doc.schemaVersion !== CUSTOM_RULES_SCHEMA) {
    throw new RulesStoreError("rules_bad_document", `unexpected schema "${String(doc.schemaVersion)}"`);
  }
  if (typeof doc.revision !== "number" || !Number.isInteger(doc.revision) || doc.revision < 0) {
    throw new RulesStoreError("rules_bad_document", "revision must be a non-negative integer");
  }
  if (!Array.isArray(doc.rules)) {
    throw new RulesStoreError("rules_bad_document", "rules must be an array");
  }
  const store: CustomRulesStore = {
    schemaVersion: CUSTOM_RULES_SCHEMA,
    revision: doc.revision,
    rules: (doc.rules as unknown[]).map((r, i) => validateRuleRecord(r, `rules[${i}]`)),
    blacklist: validateLiteralList(doc.blacklist ?? [], "blacklist"),
    whitelist: validateLiteralList(doc.whitelist ?? [], "whitelist"),
    ...(doc.spreadsheetHeaderSearchRows !== undefined
      ? { spreadsheetHeaderSearchRows: validateHeaderRows(doc.spreadsheetHeaderSearchRows) }
      : {}),
  };
  const ids = new Set<string>();
  for (const rule of store.rules) {
    if (ids.has(rule.id)) {
      throw new RulesStoreError("rules_bad_document", `duplicate rule id "${rule.id}"`);
    }
    ids.add(rule.id);
  }
  checkListConflict(store.blacklist, store.whitelist);
  return store;
}

/** Load the store; a missing file is a fresh empty store (revision 0). */
export function loadRulesStore(path: string): CustomRulesStore {
  if (!existsSync(path)) return emptyRulesStore();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new RulesStoreError(
      "rules_store_unreadable",
      error instanceof Error ? error.message : String(error),
    );
  }
  return parseRulesStore(raw);
}

/** Atomic save (tmp + rename) so a crashed apply never leaves a half store. */
export function saveRulesStore(path: string, store: CustomRulesStore): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

// --- change protocol (revision + add/update/remove/enable + lists + rows) ----

export interface RulesChangeDoc {
  /** Expected current revision; mismatch rejects the whole document. */
  revision?: number;
  add?: CustomRuleRecord[];
  update?: CustomRuleRecord[];
  remove?: string[];
  /** Rule ids to re-enable (a disable goes through update enabled:false). */
  enable?: string[];
  blacklist?: { add?: string[]; remove?: string[] };
  whitelist?: { add?: string[]; remove?: string[] };
  spreadsheetHeaderSearchRows?: number[];
}

export interface RulesChangeSummary {
  added: string[];
  updated: string[];
  removed: string[];
  enabled: string[];
  blacklistAdded: number;
  blacklistRemoved: number;
  whitelistAdded: number;
  whitelistRemoved: number;
  headerRowsSet: boolean;
}

const CHANGE_KEYS = new Set([
  "revision",
  "add",
  "update",
  "remove",
  "enable",
  "blacklist",
  "whitelist",
  "spreadsheetHeaderSearchRows",
]);

/** Apply one change document to the store (pure — returns the next store).
 *  Any violation rejects the WHOLE document before the store changes. */
export function applyRulesChange(
  store: CustomRulesStore,
  doc: unknown,
): { store: CustomRulesStore; summary: RulesChangeSummary } {
  if (typeof doc !== "object" || doc === null) {
    throw new RulesStoreError("rules_bad_document", "change document is not an object");
  }
  const raw = doc as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!CHANGE_KEYS.has(key)) {
      throw new RulesStoreError("rules_bad_document", `unknown change key "${key}"`);
    }
  }
  if (raw.revision !== undefined && raw.revision !== store.revision) {
    throw new RulesStoreError(
      "rules_revision_conflict",
      `document expects revision ${String(raw.revision)}, store is at ${store.revision}`,
    );
  }

  const adds = (raw.add ?? []) as unknown[];
  if (!Array.isArray(adds)) throw new RulesStoreError("rules_bad_document", "add must be an array");
  const addRecords = adds.map((r, i) => validateRuleRecord(r, `add[${i}]`));

  const updates = (raw.update ?? []) as unknown[];
  if (!Array.isArray(updates)) throw new RulesStoreError("rules_bad_document", "update must be an array");
  const updateRecords = updates.map((r, i) => validateRuleRecord(r, `update[${i}]`));

  const removes = (raw.remove ?? []) as unknown;
  if (!Array.isArray(removes) || removes.some((v) => typeof v !== "string")) {
    throw new RulesStoreError("rules_bad_document", "remove must be an array of rule ids");
  }
  const removeIds = removes as string[];

  const enables = (raw.enable ?? []) as unknown;
  if (!Array.isArray(enables) || enables.some((v) => typeof v !== "string")) {
    throw new RulesStoreError("rules_bad_document", "enable must be an array of rule ids");
  }
  const enableIds = enables as string[];

  const rulesById = new Map(store.rules.map((r) => [r.id, r]));
  for (const record of addRecords) {
    if (rulesById.has(record.id)) {
      throw new RulesStoreError("rules_add_exists", `rule id "${record.id}" already exists`);
    }
    rulesById.set(record.id, record);
  }
  for (const record of updateRecords) {
    const current = rulesById.get(record.id);
    if (current === undefined) {
      throw new RulesStoreError("rules_update_missing", `rule id "${record.id}" does not exist`);
    }
    rulesById.set(record.id, {
      id: record.id,
      pattern: record.pattern,
      ...(record.label !== undefined ? { label: record.label } : current.label !== undefined ? { label: current.label } : {}),
      ...(record.track !== undefined ? { track: record.track } : current.track !== undefined ? { track: current.track } : {}),
      ...(record.enabled !== undefined ? { enabled: record.enabled } : current.enabled !== undefined ? { enabled: current.enabled } : {}),
      ...(record.note !== undefined ? { note: record.note } : current.note !== undefined ? { note: current.note } : {}),
    });
  }
  for (const id of removeIds) {
    if (!rulesById.has(id)) {
      throw new RulesStoreError("rules_remove_missing", `rule id "${id}" does not exist`);
    }
  }
  for (const id of enableIds) {
    if (!rulesById.has(id)) {
      throw new RulesStoreError("rules_enable_missing", `rule id "${id}" does not exist`);
    }
  }

  const blacklistAdd = raw.blacklist !== undefined && (raw.blacklist as Record<string, unknown>).add !== undefined
    ? validateLiteralList((raw.blacklist as Record<string, unknown>).add, "blacklist.add")
    : [];
  const blacklistRemove = raw.blacklist !== undefined && (raw.blacklist as Record<string, unknown>).remove !== undefined
    ? validateLiteralList((raw.blacklist as Record<string, unknown>).remove, "blacklist.remove")
    : [];
  const whitelistAdd = raw.whitelist !== undefined && (raw.whitelist as Record<string, unknown>).add !== undefined
    ? validateLiteralList((raw.whitelist as Record<string, unknown>).add, "whitelist.add")
    : [];
  const whitelistRemove = raw.whitelist !== undefined && (raw.whitelist as Record<string, unknown>).remove !== undefined
    ? validateLiteralList((raw.whitelist as Record<string, unknown>).remove, "whitelist.remove")
    : [];
  for (const key of ["blacklist", "whitelist"] as const) {
    if (raw[key] !== undefined) {
      const value = raw[key] as Record<string, unknown>;
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new RulesStoreError("rules_bad_document", `${key} must be an object with add/remove arrays`);
      }
      for (const sub of Object.keys(value)) {
        if (sub !== "add" && sub !== "remove") {
          throw new RulesStoreError("rules_bad_document", `unknown ${key} key "${sub}"`);
        }
      }
    }
  }

  const nextRules = new Map(rulesById);
  for (const id of removeIds) nextRules.delete(id);
  for (const id of enableIds) {
    const rule = nextRules.get(id)!;
    nextRules.set(id, { ...rule, enabled: true });
  }

  const nextBlacklist = [...new Set([...store.blacklist, ...blacklistAdd])].filter(
    (entry) => !blacklistRemove.includes(entry),
  );
  const nextWhitelist = [...new Set([...store.whitelist, ...whitelistAdd])].filter(
    (entry) => !whitelistRemove.includes(entry),
  );
  checkListConflict(nextBlacklist, nextWhitelist);

  const summary: RulesChangeSummary = {
    added: addRecords.map((r) => r.id),
    updated: updateRecords.map((r) => r.id),
    removed: [...removeIds],
    enabled: [...enableIds],
    blacklistAdded: blacklistAdd.length,
    blacklistRemoved: blacklistRemove.length,
    whitelistAdded: whitelistAdd.length,
    whitelistRemoved: whitelistRemove.length,
    headerRowsSet: raw.spreadsheetHeaderSearchRows !== undefined,
  };

  const next: CustomRulesStore = {
    schemaVersion: CUSTOM_RULES_SCHEMA,
    revision: store.revision + 1,
    rules: [...nextRules.values()],
    blacklist: nextBlacklist,
    whitelist: nextWhitelist,
    ...(raw.spreadsheetHeaderSearchRows !== undefined
      ? { spreadsheetHeaderSearchRows: validateHeaderRows(raw.spreadsheetHeaderSearchRows) }
      : store.spreadsheetHeaderSearchRows !== undefined
        ? { spreadsheetHeaderSearchRows: store.spreadsheetHeaderSearchRows }
        : {}),
  };
  return { store: next, summary };
}

// --- compiled form + scanning -------------------------------------------------

export interface CompiledCustomRule {
  id: string;
  re: RegExp;
  label: string;
  track: Track;
  enabled: boolean;
}

export interface CompiledCustomRules {
  revision: number;
  rules: CompiledCustomRule[];
  blacklist: string[];
  whitelist: Set<string>;
  spreadsheetHeaderSearchRows?: number[];
}

export function compileCustomRules(store: CustomRulesStore): CompiledCustomRules {
  return {
    revision: store.revision,
    rules: store.rules.map((rule) => ({
      id: rule.id,
      re: new RegExp(rule.pattern, "gu"),
      label: rule.label ?? DEFAULT_RULE_LABEL,
      track: rule.track ?? "mask",
      enabled: rule.enabled ?? true,
    })),
    blacklist: store.blacklist,
    whitelist: new Set(store.whitelist),
    ...(store.spreadsheetHeaderSearchRows !== undefined
      ? { spreadsheetHeaderSearchRows: store.spreadsheetHeaderSearchRows }
      : {}),
  };
}

/** Custom regex rules scan (enabled rules only) — deterministic spans in the
 *  same shape as canon hits; receipt carries the rule id. */
export function scanCustomRules(text: string, compiled: CompiledCustomRules): RuleSpan[] {
  const hits: RuleSpan[] = [];
  for (const rule of compiled.rules) {
    if (!rule.enabled) continue;
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(text); m !== null; m = rule.re.exec(text)) {
      if (m[0].length > 0) {
        hits.push({
          start: m.index,
          end: m.index + m[0].length,
          type: "custom",
          track: rule.track,
          provenance: "rule",
          ruleId: rule.id,
          codeLabel: rule.label,
        });
      } else {
        rule.re.lastIndex += 1; // zero-width guard
      }
    }
  }
  return dedupeLongest(hits);
}

/** Blacklist literal scan: every occurrence is a deterministic mask-track
 *  detection (disposition follows the global mode, like any other span). */
export function scanBlacklist(text: string, compiled: CompiledCustomRules): RuleSpan[] {
  const hits: RuleSpan[] = [];
  for (const literal of compiled.blacklist) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(literal, from);
      if (at < 0) break;
      hits.push({
        start: at,
        end: at + literal.length,
        type: "custom",
        track: "mask",
        provenance: "rule",
        ruleId: "blacklist",
        codeLabel: "黑名单",
      });
      from = at + literal.length;
    }
  }
  return dedupeLongest(hits);
}

/** Whitelist exemption: drop detected spans whose surface exactly equals a
 *  whitelist literal (白名单豁免 — the span never renders or books). */
export function filterWhitelist<T extends { start: number; end: number }>(
  spans: readonly T[],
  text: string,
  compiled: CompiledCustomRules,
): T[] {
  if (compiled.whitelist.size === 0) return [...spans];
  return spans.filter((span) => !compiled.whitelist.has(text.slice(span.start, span.end)));
}
