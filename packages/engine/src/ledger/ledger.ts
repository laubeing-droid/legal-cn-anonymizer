// Project code table (station-4 ledger seam, ticket 5). The vendor-style
// project code table as a TS interface seam: per-type sequential codes with
// interval bookkeeping and continuation numbering, role-override prefixes,
// UNIQUE constraints, rename sync across every file sharing the ledger, and
// three-track booking (replace / mask / keep). The exchange-heart batch later
// swaps in the spec ledger behind this same surface.
//
// Semantics (owner-pinned):
//   - one writing = one unknown number: the table is keyed by
//     SurfaceKey = { surface, splitTag }; the machine never merges keys.
//   - homonym split: the same writing under different role tags (原告/被告/
//     律师...) gets distinct codes; every occurrence restores back to the
//     original writing.
//   - the replace track is reversible through the table; the mask track
//     (partial/full/erase) is irreversible at type level — declared in the
//     receipt, never restored; the keep track is booked and left untouched.
//
// Safe boundary: the mapping lives in this instance or under a matter record
// inside the vault directory and never leaves the anonymizer process.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { creatorTag } from "../identity.ts";
import { atomicWriteFileSync } from "../storage.ts";
import {assertVaultPath} from './security.ts';

export const CODE_TABLE_SCHEMA = "code-table-v1";

export interface SurfaceKey {
  readonly surface: string;
  readonly splitTag: string | null;
}

export function surfaceKeyId(key: SurfaceKey): string {
  return JSON.stringify([key.surface, key.splitTag]);
}

export type LedgerTrack = "code" | "mask" | "keep";

export interface CodeEntry {
  readonly surface: string;
  readonly splitTag: string | null;
  /** Prefix the sequence runs under (type label or role override). */
  readonly prefix: string;
  /** Sequence number inside the prefix series (interval bookkeeping). */
  readonly sequence: number;
  /** Stable allocated code string; never changes after allocation. */
  readonly code: string;
  /** Current rendered code (rename target); sanitized output embeds this. */
  display: string;
  /** Every display ever rendered by this entry; files written before a
   *  rename keep restoring through history aliasing. */
  displayHistory: string[];
  /** Occurrence bookkeeping: file label -> count ("" = unlabeled run). */
  readonly occurrences: Record<string, number>;
}

export interface MaskRecord {
  readonly track: "mask";
  readonly surface: string;
  readonly splitTag: string | null;
  readonly action: "partialMask" | "fullMask" | "erase";
  readonly masked: string;
  readonly occurrences: Record<string, number>;
}

export interface KeepRecord {
  readonly track: "keep";
  readonly surface: string;
  readonly splitTag: string | null;
  readonly occurrences: Record<string, number>;
}

export type LedgerRecord = MaskRecord | KeepRecord;

export interface RestoreResult {
  text: string;
  /** Number of code occurrences resolved back to their writings. */
  restored: number;
  /** Code-shaped tokens left in the text that this table does not know
   *  (informational; mask/erase spans are never restorable by declaration). */
  leftover: string[];
}

export interface LedgerStats {
  codeEntries: number;
  maskRecords: number;
  keepRecords: number;
}

// 1 -> A, 2 -> B, ... 27 -> AA (spreadsheet-style sequence, no zero padding).
export function letterSequence(n: number): string {
  if (!Number.isInteger(n) || n < 1) throw new Error(`bad sequence index: ${n}`);
  let out = "";
  let rest = n;
  do {
    out = String.fromCharCode(65 + ((rest - 1) % 26)) + out;
    rest = Math.floor((rest - 1) / 26);
  } while (rest > 0);
  return out;
}

function bumpOccurrences(occ: Record<string, number>, file: string): void {
  occ[file] = (occ[file] ?? 0) + 1;
}

interface SerializedEntry {
  surface: string;
  splitTag: string | null;
  prefix: string;
  sequence: number;
  code: string;
  display: string;
  displayHistory: string[];
  occurrences: Record<string, number>;
}

interface SerializedRecord {
  track: "mask" | "keep";
  surface: string;
  splitTag: string | null;
  action?: MaskRecord["action"];
  masked?: string;
  occurrences: Record<string, number>;
}

export class CodeLedger {
  private readonly entries = new Map<string, CodeEntry>();
  private readonly byCode = new Map<string, CodeEntry>();
  private readonly byDisplay = new Map<string, CodeEntry>();
  /** Prefix -> last sequence number handed out (interval bookkeeping:
   *  allocation always continues, a handed-out number is never reused). */
  private readonly counters = new Map<string, number>();
  private readonly records = new Map<string, LedgerRecord>();
  /** Every registered writing; allocation refuses codes colliding with it. */
  private readonly surfaces = new Set<string>();

  readonly matterId: string;

  constructor(matterId: string = "") {
    this.matterId = matterId;
  }

  get codeEntryCount(): number {
    return this.entries.size;
  }

  stats(): LedgerStats {
    let maskRecords = 0;
    let keepRecords = 0;
    for (const record of this.records.values()) {
      if (record.track === "mask") maskRecords += 1;
      else keepRecords += 1;
    }
    return { codeEntries: this.entries.size, maskRecords, keepRecords };
  }

  // ── replace track ────────────────────────────────────────────────────────

  /** Allocate (or reuse) the code for a writing. Same SurfaceKey -> same
   *  code; a fresh key continues the prefix sequence (续号) and skips any
   *  rendering that is already taken (UNIQUE across codes, displays,
   *  display history and registered writings).
   *
   *  `count` books an occurrence (the default). The review loop pre-allocates
   *  with count=false so the panel can show and edit codes before anything is
   *  rendered; the render pass itself books the real occurrence. */
  allocateFor(
    key: SurfaceKey,
    prefix: string,
    file: string = "",
    count: boolean = true,
  ): { code: string; fresh: boolean } {
    if (typeof prefix !== "string" || prefix.length === 0) {
      throw new Error("ledger_bad_prefix");
    }
    if (typeof key.surface !== "string" || key.surface.length === 0) {
      throw new Error("ledger_bad_surface");
    }
    const id = surfaceKeyId(key);
    const existing = this.entries.get(id);
    if (existing !== undefined) {
      if (count) bumpOccurrences(existing.occurrences, file);
      return { code: existing.display, fresh: false };
    }
    let seq = this.counters.get(prefix) ?? 0;
    let code: string;
    do {
      seq += 1;
      code = `<${prefix}${letterSequence(seq)}>`;
    } while (this.isCodeTaken(code));
    this.counters.set(prefix, seq);
    const entry: CodeEntry = {
      surface: key.surface,
      splitTag: key.splitTag,
      prefix,
      sequence: seq,
      code,
      display: code,
      displayHistory: [code],
      occurrences: {},
    };
    if (count) bumpOccurrences(entry.occurrences, file);
    this.entries.set(id, entry);
    this.byCode.set(code, entry);
    this.byDisplay.set(code, entry);
    this.surfaces.add(key.surface);
    return { code, fresh: true };
  }

  private isCodeTaken(candidate: string): boolean {
    return (
      this.byDisplay.has(candidate) ||
      this.byCode.has(candidate) ||
      this.surfaces.has(candidate)
    );
  }

  /** Rename a code display. Syncs to every file sharing this ledger: files
   *  written before the rename keep restoring through history aliasing, and
   *  later renders embed the new display. The candidate must be free across
   *  all codes, displays, histories and registered writings (UNIQUE). */
  rename(current: string, newDisplay: string): string {
    if (typeof newDisplay !== "string" || newDisplay.length === 0) {
      throw new Error("ledger_bad_display");
    }
    const entry =
      this.byCode.get(current) ??
      this.byDisplay.get(current) ??
      [...this.entries.values()].find((e) => e.displayHistory.includes(current));
    if (entry === undefined) throw new Error(`ledger_unknown_code: ${current}`);
    if (newDisplay === entry.display) return entry.display;
    if (this.isDisplayTaken(newDisplay, entry)) {
      throw new Error(`ledger_display_taken: ${newDisplay}`);
    }
    if (!entry.displayHistory.includes(newDisplay)) {
      entry.displayHistory.push(newDisplay);
    }
    this.byDisplay.delete(entry.display);
    entry.display = newDisplay;
    this.byDisplay.set(newDisplay, entry);
    return entry.display;
  }

  private isDisplayTaken(candidate: string, except: CodeEntry): boolean {
    if (this.surfaces.has(candidate)) return true;
    for (const other of this.entries.values()) {
      if (other === except) continue;
      if (
        other.code === candidate ||
        other.display === candidate ||
        other.displayHistory.includes(candidate)
      ) {
        return true;
      }
    }
    return false;
  }

  /** Pinned forward view: writing -> current code (null when unregistered). */
  fwd(key: SurfaceKey): string | null {
    return this.entries.get(surfaceKeyId(key))?.display ?? null;
  }

  /** Pinned backward view: any alias (stable code, current display or
   *  historical display) -> the writing. */
  bwd(alias: string): SurfaceKey | null {
    const entry =
      this.byDisplay.get(alias) ??
      this.byCode.get(alias) ??
      [...this.entries.values()].find((e) => e.displayHistory.includes(alias));
    return entry === undefined
      ? null
      : { surface: entry.surface, splitTag: entry.splitTag };
  }

  /** Math-suite view of the replace track: [SurfaceKey, code] pairs. */
  toEntryPairs(): ReadonlyArray<readonly [SurfaceKey, string]> {
    return [...this.entries.values()].map(
      (entry) =>
        [
          { surface: entry.surface, splitTag: entry.splitTag },
          entry.display,
        ] as const,
    );
  }

  entriesView(): ReadonlyArray<Readonly<CodeEntry>> {
    return [...this.entries.values()];
  }

  // ── restore ──────────────────────────────────────────────────────────────

  /** Restore sanitized text. Resolves every alias of every code entry back
   *  to its writing (longest alias first, non-overlapping). Mask and keep
   *  tracks are not touched: mask/erase classes are irreversible at type
   *  level and stay exactly as the sanitizer left them. */
  restore(text: string): RestoreResult {
    const aliasToEntry = new Map<string, CodeEntry>();
    for (const entry of this.entries.values()) {
      for (const alias of [entry.code, ...entry.displayHistory]) {
        if (!aliasToEntry.has(alias)) aliasToEntry.set(alias, entry);
      }
    }
    const aliases = [...aliasToEntry.keys()].sort((a, b) => b.length - a.length);
    let out = "";
    let restored = 0;
    let i = 0;
    while (i < text.length) {
      let matched: string | null = null;
      for (const alias of aliases) {
        if (text.startsWith(alias, i)) {
          matched = alias;
          break;
        }
      }
      if (matched === null) {
        out += text[i];
        i += 1;
      } else {
        out += aliasToEntry.get(matched)!.surface;
        restored += 1;
        i += matched.length;
      }
    }
    const leftover: string[] = [];
    for (const match of out.matchAll(/<[^<>]{1,80}>/g)) {
      if (!leftover.includes(match[0])) leftover.push(match[0]);
    }
    return { text: out, restored, leftover };
  }

  // ── mask / keep tracks (booked, never restored) ──────────────────────────

  recordMask(
    key: SurfaceKey,
    action: MaskRecord["action"],
    masked: string,
    file: string = "",
  ): void {
    const id = `${surfaceKeyId(key)}|mask|${action}`;
    const existing = this.records.get(id);
    if (existing !== undefined && existing.track === "mask") {
      bumpOccurrences(existing.occurrences, file);
      return;
    }
    const record: MaskRecord = {
      track: "mask",
      surface: key.surface,
      splitTag: key.splitTag,
      action,
      masked,
      occurrences: {},
    };
    bumpOccurrences(record.occurrences, file);
    this.records.set(id, record);
  }

  recordKeep(key: SurfaceKey, file: string = ""): void {
    const id = `${surfaceKeyId(key)}|keep`;
    const existing = this.records.get(id);
    if (existing !== undefined && existing.track === "keep") {
      bumpOccurrences(existing.occurrences, file);
      return;
    }
    const record: KeepRecord = {
      track: "keep",
      surface: key.surface,
      splitTag: key.splitTag,
      occurrences: {},
    };
    bumpOccurrences(record.occurrences, file);
    this.records.set(id, record);
  }

  recordsView(): ReadonlyArray<Readonly<LedgerRecord>> {
    return [...this.records.values()];
  }

  // ── persistence (matter record under the vault root) ─────────────────────

  save(path: string): void {
    const payload = {
      schemaVersion: CODE_TABLE_SCHEMA,
      /** Which copy wrote this table (ticket 25 版本漂移机制 #2). */
      creator: creatorTag(),
      matterId: this.matterId,
      entries: [...this.entries.values()].map((entry) => ({
        surface: entry.surface,
        splitTag: entry.splitTag,
        prefix: entry.prefix,
        sequence: entry.sequence,
        code: entry.code,
        display: entry.display,
        displayHistory: [...entry.displayHistory],
        occurrences: { ...entry.occurrences },
      })),
      records: [...this.records.values()].map((record) =>
        record.track === "mask"
          ? {
              track: record.track,
              surface: record.surface,
              splitTag: record.splitTag,
              action: record.action,
              masked: record.masked,
              occurrences: { ...record.occurrences },
            }
          : {
              track: record.track,
              surface: record.surface,
              splitTag: record.splitTag,
              occurrences: { ...record.occurrences },
            },
      ),
    };
    assertVaultPath(dirname(path),path);
    mkdirSync(dirname(path), { recursive: true });
    atomicWriteFileSync(path, `${JSON.stringify(payload, null, 2)}\n`);
  }

  static load(path: string): CodeLedger {
    assertVaultPath(dirname(path),path);
    const raw = JSON.parse(readFileSync(path, "utf8")) as {
      schemaVersion?: string;
      matterId?: string;
      entries?: unknown;
      records?: unknown;
    };
    if (raw.schemaVersion !== CODE_TABLE_SCHEMA) {
      // Version-drift gate (ticket 25 机制 #3, fail-closed): a table written
      // by a NEWER engine generation is named-refused (ledger_schema_newer —
      // this copy is old and must not silently approximate), any other
      // unknown/legacy generation is ledger_schema_unsupported.
      const rawVersion = String(raw.schemaVersion);
      const gen = /^code-table-v([0-9]+)$/.exec(rawVersion);
      const own = /^code-table-v([0-9]+)$/.exec(CODE_TABLE_SCHEMA);
      if (
        gen !== null && own !== null &&
        Number.parseInt(gen[1]!, 10) > Number.parseInt(own[1]!, 10)
      ) {
        throw new Error(`ledger_schema_newer: table is ${rawVersion}, this copy writes ${CODE_TABLE_SCHEMA} — upgrade the copy (具名拒读, no silent approximation)`);
      }
      throw new Error(`ledger_schema_unsupported: ${rawVersion}`);
    }
    const ledger = new CodeLedger(typeof raw.matterId === "string" ? raw.matterId : "");
    if (!Array.isArray(raw.entries)) throw new Error("ledger_corrupt_entries");
    for (const item of raw.entries as unknown[]) {
      const entry = item as Partial<SerializedEntry>;
      if (
        typeof entry.surface !== "string" ||
        typeof entry.prefix !== "string" ||
        typeof entry.code !== "string" ||
        typeof entry.display !== "string" ||
        !Array.isArray(entry.displayHistory) ||
        typeof entry.occurrences !== "object" ||
        entry.occurrences === null
      ) {
        throw new Error("ledger_corrupt_entry_shape");
      }
      ledger.entries.set(surfaceKeyId({ surface: entry.surface, splitTag: entry.splitTag ?? null }), {
        surface: entry.surface,
        splitTag: entry.splitTag ?? null,
        prefix: entry.prefix,
        sequence: typeof entry.sequence === "number" ? entry.sequence : 0,
        code: entry.code,
        display: entry.display,
        displayHistory: [...entry.displayHistory],
        occurrences: { ...entry.occurrences },
      });
      ledger.byCode.set(entry.code, ledger.entries.get(surfaceKeyId({ surface: entry.surface, splitTag: entry.splitTag ?? null }))!);
      ledger.byDisplay.set(entry.display, ledger.entries.get(surfaceKeyId({ surface: entry.surface, splitTag: entry.splitTag ?? null }))!);
      ledger.surfaces.add(entry.surface);
    }
    // UNIQUE re-check over the loaded table (fail-closed on a corrupt file).
    if (ledger.byCode.size !== ledger.entries.size || ledger.byDisplay.size !== ledger.entries.size) {
      throw new Error("ledger_corrupt_duplicate_identity");
    }
    // Continuation counters derive from the loaded sequences; numbers skipped
    // by a collision are re-skipped by the allocation guard, so no rendering
    // is ever reused.
    for (const entry of ledger.entries.values()) {
      const last = ledger.counters.get(entry.prefix) ?? 0;
      if (entry.sequence > last) ledger.counters.set(entry.prefix, entry.sequence);
    }
    if (!Array.isArray(raw.records)) throw new Error("ledger_corrupt_records");
    for (const item of raw.records as unknown[]) {
      const record = item as Partial<SerializedRecord>;
      if (
        (record.track !== "mask" && record.track !== "keep") ||
        typeof record.surface !== "string" ||
        typeof record.occurrences !== "object" ||
        record.occurrences === null
      ) {
        throw new Error("ledger_corrupt_record_shape");
      }
      if (record.track === "mask" && (typeof record.action !== "string" || typeof record.masked !== "string")) {
        throw new Error("ledger_corrupt_record_shape");
      }
      const key = `${surfaceKeyId({ surface: record.surface, splitTag: record.splitTag ?? null })}|${record.track}`;
      ledger.records.set(
        key,
        record.track === "mask"
          ? {
              track: "mask",
              surface: record.surface,
              splitTag: record.splitTag ?? null,
              action: record.action as MaskRecord["action"],
              masked: record.masked!,
              occurrences: { ...record.occurrences },
            }
          : {
              track: "keep",
              surface: record.surface,
              splitTag: record.splitTag ?? null,
              occurrences: { ...record.occurrences },
            },
      );
    }
    return ledger;
  }

  static loadOrCreate(path: string, matterId: string): CodeLedger {
    if (existsSync(path)) return CodeLedger.load(path);
    return new CodeLedger(matterId);
  }
}

/** Matter record path under the vault root. The matter id is validated
 *  fail-closed (no separators, no traversal) — the mapping never leaves the
 *  vault boundary. */
export function matterLedgerPath(vaultRoot: string, matterId: string): string {
  if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/.test(matterId)) {
    throw new Error(`ledger_bad_matter_id: ${matterId}`);
  }
  return join(vaultRoot, "matters", matterId, "code-table.json");
}
