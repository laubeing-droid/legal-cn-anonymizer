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

import { companyBase } from "../rules/organizations.ts";
import { verificationKey } from "../verify/literals.ts";
import { hasGap, pieceCode, pieces, renderCode } from "../writeback/gaps.ts";
import { createHash } from "node:crypto";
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
  // Retain every historical display in the reverse index. Reusing an old
  // display for another writing would silently corrupt older documents.
  private readonly byDisplay = new Map<string, CodeEntry>();
  /** Prefix -> last sequence number handed out (interval bookkeeping:
   *  allocation always continues, a handed-out number is never reused). */
  private readonly counters = new Map<string, number>();
  // A new manual proposal can be withdrawn only by its originating session,
  // before a render, another consumer, or a successful save has used it.
  private readonly patchOwners = new Map<string, symbol>();
  private readonly withdrawn = new Map<string, CodeEntry>();
  private readonly reservedAliases = new Set<string>();
  private maskCount = 0;
  private readonly records = new Map<string, LedgerRecord>();
  /** Every registered writing; allocation refuses codes colliding with it. */
  private readonly surfaces = new Set<string>();
  private readonly kept = new Set<string>();
  private readonly protectedByLength = new Map<number, Map<string, number>>();

  private indexProtected(writing: string): void {
    const surface = verificationKey(writing);
    const length = surface.length;
    if (length < 2) return;
    const index = this.protectedByLength.get(length) ?? new Map<string, number>();
    index.set(surface, (index.get(surface) ?? 0) + 1);
    this.protectedByLength.set(length, index);
  }

  /** Backwards-compatible exact writing iterator. The independent folded
   * verifier uses the indexed keys below, not these raw private values. */
  *protectedWritingsIn(text: string): Iterable<string> {
    for (const { surface } of this.entries.values()) {
      if (surface.length >= 2 && text.includes(surface)) yield surface;
    }
    for (const record of this.records.values()) {
      if (record.track === "mask" && record.surface.length >= 2 && text.includes(record.surface)) yield record.surface;
    }
  }

  /** Prefilter for per-cell re-verification of a folded output. Every registered code and
   * mask writing that occurs in the supplied text is returned, including
   * homonyms. The verifier decides what qualifies as a residual. */
  *protectedKeysIn(text: string): Iterable<string> {
    for (const [length, bucket] of this.protectedByLength) {
      if (length > text.length) continue;
      if (text.length <= 256 && bucket.size > text.length) {
        const seen = new Set<string>();
        for (let i = 0; i <= text.length - length; i++) {
          const part = text.slice(i, i + length);
          if (seen.has(part)) continue;
          const count = bucket.get(part);
          if (count === undefined) continue;
          seen.add(part);
          for (let j = 0; j < count; j++) yield part;
        }
      } else {
        for (const [surface, count] of bucket) {
          for (let j = 0; j < count; j++) yield surface;
        }
      }
    }
  }

  isKept(surface: string): boolean { return this.kept.has(surface); }
  isStableCode(value: string): boolean {
    if (this.byCode.has(value)) return true;
    const piece = /^(<[^<>]+>)〔([1-9][0-9]*)〕$/.exec(value);
    if (!piece) return false;
    const holder = this.byCode.get(piece[1]!);
    return !!holder && hasGap(holder.surface) && Number(piece[2]) <= pieces(holder.surface).length;
  }


  readonly matterId: string;
  private sharedLabel?: (identity: string, prefix: string) => string;

  constructor(matterId: string = "") {
    this.matterId = matterId;
  }

  get codeEntryCount(): number {
    return this.entries.size;
  }

  stats(): LedgerStats {
    return { codeEntries: this.entries.size, maskRecords: this.maskCount, keepRecords: this.records.size - this.maskCount };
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
    patchOwner?: symbol,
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
      if (this.patchOwners.has(id) && (count || this.patchOwners.get(id) !== patchOwner)) {
        this.patchOwners.delete(id);
      }
      if (count) bumpOccurrences(existing.occurrences, file);
      return { code: existing.display, fresh: false };
    }
    const previous = this.withdrawn.get(id);
    if (previous) {
      this.withdrawn.delete(id);
      for (const alias of previous.displayHistory) this.reservedAliases.delete(alias);
      if (count) bumpOccurrences(previous.occurrences, file);
      this.register(id, previous, count ? undefined : patchOwner);
      return { code: previous.display, fresh: true };
    }
    let seq = this.counters.get(prefix) ?? 0;
    // Use the stable generated base, never a user-edited display or raw name.
    // The full variant identity still participates in the project label.
    let printedPrefix = prefix;
    const base = companyBase(key.surface);
    if (base) {
      const baseId = surfaceKeyId({surface:base,splitTag:key.splitTag});
      const plain = this.entries.get(baseId);
      const label = this.sharedLabel ? this.sharedLabel(baseId, prefix)
        : plain?.prefix === prefix ? plain.code : undefined;
      if (label?.startsWith("<") && label.endsWith(">")) printedPrefix = label.slice(1,-1) + "·写法";
    }
    let code: string;
    if (this.sharedLabel) {
      seq++;
      code = this.sharedLabel(id, printedPrefix);
      if (this.isCodeTaken(code) || code === key.surface) throw Error("project_label_collision");
    } else do {
      seq += 1;
      code = `<${printedPrefix}${letterSequence(seq)}>`;
    } while (this.isCodeTaken(code) || code === key.surface);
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
    this.register(id, entry, count ? undefined : patchOwner);
    return { code, fresh: true };
  }

  private register(id: string, entry: CodeEntry, patchOwner?: symbol): void {
    this.entries.set(id, entry);
    this.byCode.set(entry.code, entry);
    for (const alias of entry.displayHistory) this.byDisplay.set(alias, entry);
    this.surfaces.add(entry.surface);
    this.indexProtected(entry.surface);
    if (patchOwner) this.patchOwners.set(id, patchOwner);
  }

  /** Remove only a never-used preview. Keep its names reserved for redo;
   * neither restoration nor saved tables should see a withdrawn proposal. */
  withdrawPatch(id: string, owner: symbol): void {
    if (typeof owner !== "symbol" || this.patchOwners.get(id) !== owner) return;
    const entry = this.entries.get(id)!;
    if (Object.keys(entry.occurrences).length) throw Error("ledger_preview_in_use");
    this.patchOwners.delete(id);
    this.entries.delete(id);
    this.byCode.delete(entry.code);
    for (const alias of entry.displayHistory) {
      this.byDisplay.delete(alias);
      this.reservedAliases.add(alias);
    }
    this.withdrawn.set(id, entry);
    // No other record (including another role or a mask) loses protection.
    const surface = verificationKey(entry.surface);
    if (surface.length < 2) return;
    const bucket = this.protectedByLength.get(surface.length)!;
    const count = bucket.get(surface)!;
    if (count > 1) bucket.set(surface, count - 1);
    else bucket.delete(surface);
    if (!bucket.size) this.protectedByLength.delete(surface.length);
  }

  private isCodeTaken(candidate: string): boolean {
    return (
      this.reservedAliases.has(candidate) ||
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
    if (typeof newDisplay !== "string" || newDisplay.length === 0 || hasGap(newDisplay) || /〔[0-9]+〕/.test(newDisplay)) {
      throw new Error("ledger_bad_display");
    }
    const entry = this.byDisplay.get(current);
    if (entry === undefined) throw new Error("ledger_unknown_code");
    if (newDisplay === entry.display) return entry.display;
    if (this.isDisplayTaken(newDisplay, entry)) {
      throw new Error("ledger_display_taken");
    }
    if (!entry.displayHistory.includes(newDisplay)) {
      entry.displayHistory.push(newDisplay);
    }
    entry.display = newDisplay;
    this.byDisplay.set(newDisplay, entry);
    return entry.display;
  }

  private isDisplayTaken(candidate: string, except: CodeEntry): boolean {
    if (this.surfaces.has(candidate) || this.reservedAliases.has(candidate)) return true;
    const holder = this.byDisplay.get(candidate);
    return holder !== undefined && holder !== except;
  }

  /** Pinned forward view: writing -> current code (null when unregistered). */
  fwd(key: SurfaceKey): string | null {
    return this.entries.get(surfaceKeyId(key))?.display ?? null;
  }

  /** Pinned backward view: any alias (stable code, current display or
   *  historical display) -> the writing. */
  bwd(alias: string): SurfaceKey | null {
    let entry = this.byDisplay.get(alias);
    if (!entry && alias.includes("〔1〕")) {
      const base = alias.slice(0, alias.indexOf("〔1〕")).replace(/^[\t\n\r\x0b\x0c]+/, "");
      const candidate = this.byDisplay.get(base);
      if (candidate && renderCode(candidate.surface, base) === alias) entry = candidate;
    }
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
    // All generated aliases share a prefix. Walk a trie for maximal-munch
    // restoration instead of trying every code at each '<' in a large sheet.
    type Node = { next?: Map<string, Node>; surface?: string };
    const root: Node = {};
    const add = (alias: string, surface: string) => {
      let node = root;
      for (let i = 0; i < alias.length; i++) {
        const next = node.next ??= new Map<string, Node>();
        const child = next.get(alias[i]!) ?? {};
        next.set(alias[i]!, child);
        node = child;
      }
      if (!alias || (node.surface !== undefined && node.surface !== surface)) {
        throw new Error("ledger_corrupt_duplicate_identity");
      }
      node.surface = surface;
    };
    for (const [alias, entry] of this.byDisplay) {
      add(alias, entry.surface);
      if (!hasGap(entry.surface)) continue;
      const fragments = pieces(entry.surface);
      if (fragments.length > 0) add(renderCode(entry.surface, alias), entry.surface);
      fragments.forEach(({ start, end }, i) => add(pieceCode(alias, i), entry.surface.slice(start, end)));
    }
    let out = "";
    let restored = 0;
    let cursor = 0;
    for (let i = 0; i < text.length;) {
      let node: Node | undefined = root;
      let end = i;
      let surface: string | undefined;
      for (let j = i; j < text.length; j++) {
        node = node.next?.get(text[j]!);
        if (!node) break;
        if (node.surface !== undefined) {
          end = j + 1;
          surface = node.surface;
        }
      }
      if (surface === undefined) {
        i++;
        continue;
      }
      out += text.slice(cursor, i) + surface;
      restored++;
      i = cursor = end;
    }
    out += text.slice(cursor);
    const leftover = new Set<string>();
    for (const match of out.matchAll(/<[^<>]{1,80}>/g)) {
      leftover.add(match[0]);
    }
    return { text: out, restored, leftover: [...leftover] };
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
    this.maskCount++;
    this.indexProtected(key.surface);
    this.records.set(id, record);
  }

  recordKeep(key: SurfaceKey, file: string = ""): void {
    const id = `${surfaceKeyId(key)}|keep`;
    const existing = this.records.get(id);
    if (existing !== undefined && existing.track === "keep") {
      bumpOccurrences(existing.occurrences, file);
      return;
    }
    this.kept.add(key.surface);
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

  save(path: string): string {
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
    const bytes = Buffer.from(JSON.stringify(payload, null, 2)+"\n");
    atomicWriteFileSync(path,bytes);
    this.patchOwners.clear();
    return createHash("sha256").update(bytes).digest("hex");
  }

  static load(path: string, expectedSha256?: string): CodeLedger {
    assertVaultPath(dirname(path),path);
    const bytes=readFileSync(path);
    if (expectedSha256 !== undefined && createHash("sha256").update(bytes).digest("hex") !== expectedSha256) {
      throw new Error("ledger_integrity_failed");
    }
    const raw = JSON.parse(bytes.toString("utf8")) as {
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
      const id = surfaceKeyId({ surface: entry.surface, splitTag: entry.splitTag ?? null });
      if (!entry.surface || ledger.entries.has(id)) throw new Error("ledger_corrupt_duplicate_identity");
      ledger.entries.set(id, {
        surface: entry.surface,
        splitTag: entry.splitTag ?? null,
        prefix: entry.prefix,
        sequence: typeof entry.sequence === "number" ? entry.sequence : 0,
        code: entry.code,
        display: entry.display,
        displayHistory: [...entry.displayHistory],
        occurrences: { ...entry.occurrences },
      });
      const loaded = ledger.entries.get(id)!;
      ledger.byCode.set(entry.code, loaded);
      for (const alias of new Set([entry.code, entry.display, ...entry.displayHistory])) {
        if (typeof alias !== "string" || !alias || ledger.byDisplay.has(alias)) throw new Error("ledger_corrupt_duplicate_identity");
        ledger.byDisplay.set(alias, loaded);
      }
      ledger.surfaces.add(entry.surface);
      ledger.indexProtected(entry.surface);
    }
    // UNIQUE re-check over the loaded table (fail-closed on a corrupt file).
    if (ledger.byCode.size !== ledger.entries.size) {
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
      const key = `${surfaceKeyId({ surface: record.surface, splitTag: record.splitTag ?? null })}|${record.track}${record.track === "mask" ? "|" + record.action : ""}`;
      if (record.track === "mask" && !ledger.records.has(key)) {
        ledger.maskCount++;
        ledger.indexProtected(record.surface);
      }
      if (record.track === "keep") ledger.kept.add(record.surface);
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

  static loadOrCreate(path: string, matterId: string, sharedLabel?: (identity: string, prefix: string) => string): CodeLedger {
    const ledger = existsSync(path) ? CodeLedger.load(path) : new CodeLedger(matterId);
    ledger.sharedLabel = sharedLabel;
    return ledger;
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
