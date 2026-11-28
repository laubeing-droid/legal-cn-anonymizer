// Filename / directory-name sanitization (construction ticket 14; aggregated
// ledger row A14 — the reference product's special category 文件名/目录名,
// default-on in the switch matrix, canon category `filename_redact`).
//
// A tree walker that detects PII in file and directory NAMES and renames the
// entries in place:
//   - detection runs per name stem through the injected NameDetector (default
//     the deterministic rules engine; callers can wire engine.detectText for
//     NER-backed names — the same DetectedSpan shape fits the contract);
//   - rendering mirrors the engine's mode/track decision table (modes.ts):
//     code spans allocate through the same project code table (C1 cross-file
//     consistency — a name inside a document and the same writing in a file
//     name share one unknown), mask spans render filename-safe;
//   - the rename is recorded in a rename map that lives under the vault
//     boundary (safety rule #2: originals and the identity mapping never
//     leave the anonymizer) — restore replays the map back onto the tree;
//   - the receipt carries the filename change records with codes and types
//     only — never the original names (same honesty rule as every receipt).
//
// Filename safety: Windows reserves < > : " / \ | ? * in names, so the
// canonical code form <手机号A> renders as 【手机号A】 and the mask filler
// renders as the fullwidth ＊ (both legal on Windows/macOS/Linux). Every
// rendered fragment is checked and fails closed on a reserved character.
//
// Ordering: renames apply deepest-first (a child moves inside its parent
// before the parent itself moves); restore replays shallowest-first over the
// original-coordinate map. The tree root itself is never renamed.
//
// The extension is structural: a trailing ASCII segment counts as an
// extension and is preserved untouched (so `报告.2024` keeps 2024 and the
// scanner never masks a format suffix); `张三.李四` has no extension — the
// whole name is the detection surface, so a non-ASCII "extension" can never
// carry PII past the scanner.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Dirent } from "node:fs";
import { dirname, join } from "node:path";

import { actionFor, type Action, type Mode, type Track } from "../modes.ts";
import { CodeLedger, matterLedgerPath, type SurfaceKey } from "../ledger/ledger.ts";
import { loadCanon, type CanonLoadOptions } from "../rules/canon.ts";
import { runRules } from "../rules/engine.ts";
import { applyReplacements, renderMask, type RenderedSpan } from "./text.ts";

export const FILENAME_RENAME_MAP_SCHEMA = "filename-rename-map-v1";

// ── tree scan ────────────────────────────────────────────────────────────────

export interface TreeNameEntry {
  kind: "file" | "directory";
  /** Parent dir relative to the root, forward slashes, "" = root level. */
  dir: string;
  name: string;
  /** Number of dir components ("" -> 0). Rename ordering key. */
  depth: number;
}

export interface TreeScan {
  entries: TreeNameEntry[];
  /** Non-regular entries (symlinks & co): never followed, never renamed. */
  skippedSpecial: number;
}

/** Recursive walk of the tree root (itself never renamed). Deterministic
 *  order: per directory sorted by name. Symlinks are skipped — renaming a
 *  link while its target keeps the original name breaks the link's meaning. */
export function scanTreeNames(root: string): TreeScan {
  const entries: TreeNameEntry[] = [];
  let skippedSpecial = 0;
  const walk = (dirRel: string): void => {
    const abs = dirRel === "" ? root : join(root, dirRel);
    let dirents: Dirent[];
    try {
      dirents = readdirSync(abs, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown";
      throw new Error(`filename_root_unreadable:${abs};${code}`);
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const childDepth = dirRel === "" ? 0 : dirRel.split("/").length;
    for (const dirent of dirents) {
      const kind = dirent.isDirectory() ? "directory" : dirent.isFile() ? "file" : null;
      if (kind === null) {
        skippedSpecial += 1;
        continue;
      }
      entries.push({ kind, dir: dirRel, name: dirent.name, depth: childDepth });
      if (kind === "directory") {
        walk(dirRel === "" ? dirent.name : `${dirRel}/${dirent.name}`);
      }
    }
  };
  walk("");
  return { entries, skippedSpecial };
}

// ── detection surface ────────────────────────────────────────────────────────

// Structurally compatible with the engine's DetectedSpan (ruleId optional, the
// same provenance closed set minus the manual label), so engine.detectText
// plugs in directly as a NameDetector.
export type NameProvenance = "ruleOverride" | "modelConfirmed" | "defaultMasked";

export interface NameDetectedSpan {
  start: number;
  end: number;
  type: string;
  track: Track;
  provenance: NameProvenance;
  ruleId?: string;
  /** Alias-code prefix source (category label or role override). */
  codeLabel: string;
  role: string | null;
}

export type NameDetector = (stem: string) => Promise<readonly NameDetectedSpan[]>;

/** Default detector: the deterministic rules engine over the name stem. */
export async function rulesNameDetector(stem: string): Promise<readonly NameDetectedSpan[]> {
  return runRules(stem).map((span) => ({
    start: span.start,
    end: span.end,
    type: span.type,
    track: span.track,
    provenance: "ruleOverride" as const,
    ruleId: span.ruleId,
    codeLabel: span.codeLabel,
    role: null,
  }));
}

const EXT_RE = /\.[A-Za-z0-9]{1,12}$/;

export function splitStemExt(name: string): { stem: string; ext: string } {
  const match = EXT_RE.exec(name);
  if (match === null) return { stem: name, ext: "" };
  return { stem: name.slice(0, match.index), ext: match[0] };
}

// ── filename-safe rendering ──────────────────────────────────────────────────

// Windows reserved characters (plus control chars) — a sanitized name must
// never carry any of them.
const WINDOWS_ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/;

/** Fullwidth asterisk: the mask filler for names (ASCII * is a Windows
 *  reserved character). Legal on Windows/macOS/Linux. */
export const FILENAME_MASK_FILLER = "＊";

function filenameSafeCode(code: string): string {
  const safe =
    code.startsWith("<") && code.endsWith(">") ? `【${code.slice(1, -1)}】` : code;
  if (WINDOWS_ILLEGAL.test(safe)) throw new Error(`filename_code_unsafe:${code}`);
  return safe;
}

function filenameMask(action: "partialMask" | "fullMask", type: string, surface: string): string {
  // renderMask output for partial/full is pure filler; the substitution never
  // touches keep/erase spans (those never reach here).
  return renderMask(action, type, surface).replaceAll("*", FILENAME_MASK_FILLER);
}

// ── sanitize ─────────────────────────────────────────────────────────────────

export interface FilenameChangeSpanRecord {
  /** Offsets inside the ORIGINAL stem (the original text itself is never
   *  carried — same honesty rule as every receipt). */
  start: number;
  end: number;
  type: string;
  action: Action;
  provenance: NameProvenance;
  ruleId?: string;
  /** Ledger code in its canonical <…> form (replace-track spans). */
  code?: string;
  /** Fragment actually written into the sanitized name (filename-safe form). */
  rendered: string;
}

export interface FilenameChangeRecord {
  /** Parent dir of the entry in the SANITIZED tree (forward slashes,
   *  "" = root level). */
  dir: string;
  kind: "file" | "directory";
  /** Name written to disk after sanitization. */
  sanitizedName: string;
  spans: FilenameChangeSpanRecord[];
}

export interface FilenameSanitizeReceipt {
  schemaVersion: "filename-sanitize-receipt-v1";
  mode: Mode;
  /** The canon switch (`filename_redact`, the 文件名/目录名 face): false =
   *  feature off, nothing scanned or renamed. */
  enabled: boolean;
  scannedFiles: number;
  scannedDirectories: number;
  /** Entries left untouched (no detection hit, or keep-track only). */
  unchanged: number;
  skippedSpecial: number;
  counts: Record<Action, number>;
  /** Non-keep rule hits left in the final tree names after the rename
   *  (0 = clean; keep-track hits are by-design stays, not residuals). */
  residualHits: number;
  /** Filename change records — one per renamed entry. */
  changes: FilenameChangeRecord[];
}

export interface FilenameRenameMapEntry {
  kind: "file" | "directory";
  /** Parent dir in ORIGINAL coordinates (forward slashes, "" = root level). */
  dir: string;
  originalName: string;
  sanitizedName: string;
}

export interface FilenameRenameMap {
  schemaVersion: typeof FILENAME_RENAME_MAP_SCHEMA;
  matterId: string;
  entries: FilenameRenameMapEntry[];
}

export interface FilenameSanitizeOptions {
  /** Tree root; the root itself is never renamed. */
  root: string;
  mode?: Mode;
  /** Shared project code table (C1: same writing -> same unknown across the
   *  tree and across document content on the same ledger). */
  ledger?: CodeLedger;
  detect?: NameDetector;
  /** Canon load options passthrough (switch-matrix overrides for tests). */
  canonOptions?: CanonLoadOptions;
  /** Where to persist the rename map. Keep it under the vault boundary —
   *  the map carries the original names (safety rule #2). */
  mapPath?: string;
}

export interface FilenameSanitizeResult {
  receipt: FilenameSanitizeReceipt;
  map: FilenameRenameMap;
  ledger: CodeLedger;
}

const EMPTY_COUNTS: Record<Action, number> = {
  code: 0,
  partialMask: 0,
  fullMask: 0,
  erase: 0,
  keep: 0,
};

const relLabel = (dir: string, name: string): string => (dir === "" ? name : `${dir}/${name}`);

export async function sanitizeTreeNames(
  options: FilenameSanitizeOptions,
): Promise<FilenameSanitizeResult> {
  const mode: Mode = options.mode ?? "alias";
  const ledger = options.ledger ?? new CodeLedger();
  const detect = options.detect ?? rulesNameDetector;

  // Canon switch: the 文件名/目录名 face (reference default matrix, on).
  const category = loadCanon(options.canonOptions).categories.get("filename_redact");
  if (category === undefined) throw new Error("filename_switch_missing");
  if (!category.enabled) {
    return {
      receipt: {
        schemaVersion: "filename-sanitize-receipt-v1",
        mode,
        enabled: false,
        scannedFiles: 0,
        scannedDirectories: 0,
        unchanged: 0,
        skippedSpecial: 0,
        counts: { ...EMPTY_COUNTS },
        residualHits: 0,
        changes: [],
      },
      map: { schemaVersion: FILENAME_RENAME_MAP_SCHEMA, matterId: ledger.matterId, entries: [] },
      ledger,
    };
  }

  const scan = scanTreeNames(options.root);

  interface Decision {
    entry: TreeNameEntry;
    sanitizedName: string;
    records: FilenameChangeSpanRecord[];
    changed: boolean;
  }
  const decisions: Decision[] = [];
  const counts = { ...EMPTY_COUNTS };

  for (const entry of scan.entries) {
    const { stem, ext } = splitStemExt(entry.name);
    const spans = await detect(stem);
    const fileLabel = relLabel(entry.dir, entry.name);
    const rendered: RenderedSpan[] = [];
    const records: FilenameChangeSpanRecord[] = [];
    for (const span of spans) {
      const surface = stem.slice(span.start, span.end);
      const action = actionFor(mode, span.track);
      const record: FilenameChangeSpanRecord = {
        start: span.start,
        end: span.end,
        type: span.type,
        action,
        provenance: span.provenance,
        ...(span.ruleId !== undefined ? { ruleId: span.ruleId } : {}),
        rendered: "",
      };
      if (action === "code") {
        const key: SurfaceKey = { surface, splitTag: null };
        const alloc = ledger.allocateFor(key, span.role ?? span.codeLabel, fileLabel);
        record.code = alloc.code;
        record.rendered = filenameSafeCode(alloc.code);
      } else if (action === "keep") {
        ledger.recordKeep({ surface, splitTag: null }, fileLabel);
        record.rendered = surface;
      } else if (action === "erase") {
        record.rendered = "";
      } else {
        record.rendered = filenameMask(action, span.type, surface);
      }
      rendered.push({
        start: span.start,
        end: span.end,
        type: span.type,
        action,
        replacement: record.rendered,
      });
      counts[action] += 1;
      records.push(record);
    }
    const sanitizedName = applyReplacements(stem, rendered) + ext;
    // A name that erases to nothing (blank mode over the whole stem) is not a
    // deliverable — fail closed instead of writing an empty/dot-only name.
    if (sanitizedName.length === 0 || /^\.+$/.test(sanitizedName)) {
      throw new Error(`filename_erase_empty_name:${fileLabel}`);
    }
    decisions.push({
      entry,
      sanitizedName,
      records,
      changed: sanitizedName !== entry.name,
    });
  }

  // Collision guard, per directory, case-insensitive (the Windows file system
  // is case-insensitive; the guard is strict everywhere): every rename target
  // must be free against the untouched names and the other targets. A
  // pre-existing case-collision between two untouched names is the disk's own
  // state and is not this run's doing.
  const byDir = new Map<string, Decision[]>();
  for (const decision of decisions) {
    const group = byDir.get(decision.entry.dir);
    if (group === undefined) byDir.set(decision.entry.dir, [decision]);
    else group.push(decision);
  }
  for (const [dir, group] of byDir) {
    const taken = new Set<string>();
    for (const decision of group) {
      if (!decision.changed) {
        taken.add(decision.entry.name.toLowerCase());
      }
    }
    for (const decision of group) {
      if (!decision.changed) continue;
      const key = decision.sanitizedName.toLowerCase();
      if (taken.has(key)) {
        throw new Error(`filename_rename_conflict:${dir === "" ? "<root>" : dir}::${decision.sanitizedName}`);
      }
      taken.add(key);
    }
  }

  const changed = decisions
    .filter((decision) => decision.changed)
    .sort(
      (a, b) =>
        b.entry.depth - a.entry.depth ||
        (a.entry.dir < b.entry.dir ? -1 : a.entry.dir > b.entry.dir ? 1 : 0) ||
        (a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0),
    );

  // Original-coordinate dir -> sanitized name, for the receipt's
  // sanitized-coordinate dir of every change record.
  const dirRenames = new Map<string, string>();
  for (const decision of changed) {
    if (decision.entry.kind === "directory") {
      dirRenames.set(
        decision.entry.dir === ""
          ? decision.entry.name
          : `${decision.entry.dir}/${decision.entry.name}`,
        decision.sanitizedName,
      );
    }
  }
  const sanitizedDirOf = (dir: string): string => {
    if (dir === "") return "";
    const parts = dir.split("/");
    return parts
      .map((component, index) => dirRenames.get(parts.slice(0, index + 1).join("/")) ?? component)
      .join("/");
  };

  for (const decision of changed) {
    const absDir = decision.entry.dir === "" ? options.root : join(options.root, decision.entry.dir);
    try {
      renameSync(join(absDir, decision.entry.name), join(absDir, decision.sanitizedName));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? String(error);
      throw new Error(`filename_rename_failed:${relLabel(decision.entry.dir, decision.entry.name)};${code}`);
    }
  }

  const map: FilenameRenameMap = {
    schemaVersion: FILENAME_RENAME_MAP_SCHEMA,
    matterId: ledger.matterId,
    entries: changed.map((decision) => ({
      kind: decision.entry.kind,
      dir: decision.entry.dir,
      originalName: decision.entry.name,
      sanitizedName: decision.sanitizedName,
    })),
  };
  // Saved only after every rename landed, so the map always describes a real
  // on-disk state. The caller keeps it under the vault boundary.
  if (options.mapPath !== undefined) saveFilenameRenameMap(map, options.mapPath);

  // Residual pass: deterministic rules over every final name stem. Keep-track
  // hits are by-design stays (case numbers), not residuals.
  let residualHits = 0;
  for (const decision of decisions) {
    const finalName = decision.changed ? decision.sanitizedName : decision.entry.name;
    for (const hit of runRules(splitStemExt(finalName).stem)) {
      if (hit.track !== "keep") residualHits += 1;
    }
  }

  const scannedFiles = scan.entries.filter((entry) => entry.kind === "file").length;
  return {
    receipt: {
      schemaVersion: "filename-sanitize-receipt-v1",
      mode,
      enabled: true,
      scannedFiles,
      scannedDirectories: scan.entries.length - scannedFiles,
      unchanged: scan.entries.length - changed.length,
      skippedSpecial: scan.skippedSpecial,
      counts,
      residualHits,
      changes: changed.map((decision) => ({
        dir: sanitizedDirOf(decision.entry.dir),
        kind: decision.entry.kind,
        sanitizedName: decision.sanitizedName,
        spans: decision.records,
      })),
    },
    map,
    ledger,
  };
}

// ── rename map (vault-side identity record for the names) ────────────────────

function saveFilenameRenameMap(map: FilenameRenameMap, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(map, null, 2)}\n`, "utf8");
}

const NAME_SAFE = /^[^/\\\u0000-\u001f]+$/;

function validateMapName(value: string, what: string): void {
  if (value.length === 0 || value === "." || value === ".." || !NAME_SAFE.test(value)) {
    throw new Error(`filename_map_bad_entry:${what}`);
  }
}

export function loadFilenameRenameMap(path: string): FilenameRenameMap {
  const raw = JSON.parse(readFileSync(path, "utf8")) as {
    schemaVersion?: unknown;
    matterId?: unknown;
    entries?: unknown;
  };
  if (raw.schemaVersion !== FILENAME_RENAME_MAP_SCHEMA) {
    throw new Error(`filename_map_schema_unsupported:${String(raw.schemaVersion)}`);
  }
  if (!Array.isArray(raw.entries)) throw new Error("filename_map_corrupt_entries");
  const entries: FilenameRenameMapEntry[] = [];
  for (const item of raw.entries as unknown[]) {
    const entry = item as Partial<FilenameRenameMapEntry>;
    if (
      (entry.kind !== "file" && entry.kind !== "directory") ||
      typeof entry.dir !== "string" ||
      typeof entry.originalName !== "string" ||
      typeof entry.sanitizedName !== "string"
    ) {
      throw new Error("filename_map_bad_entry:shape");
    }
    if (entry.dir.length > 0) {
      for (const component of entry.dir.split("/")) {
        validateMapName(component, `dir:${entry.dir}`);
      }
    }
    validateMapName(entry.originalName, "originalName");
    validateMapName(entry.sanitizedName, "sanitizedName");
    entries.push({
      kind: entry.kind,
      dir: entry.dir,
      originalName: entry.originalName,
      sanitizedName: entry.sanitizedName,
    });
  }
  return {
    schemaVersion: FILENAME_RENAME_MAP_SCHEMA,
    matterId: typeof raw.matterId === "string" ? raw.matterId : "",
    entries,
  };
}

// ── restore ──────────────────────────────────────────────────────────────────

export interface FilenameRestoreOptions {
  root: string;
  mapPath: string;
}

export interface FilenameRestoreReceipt {
  schemaVersion: "filename-restore-receipt-v1";
  restored: number;
}

export interface FilenameRestoreResult {
  receipt: FilenameRestoreReceipt;
}

/** Replay the rename map back onto the tree. Shallowest first: ancestors
 *  return to their original names before their children replay (the map
 *  stores original-coordinate dirs). Every replayed entry must currently sit
 *  at its sanitized name — a moved or edited tree fails closed by name. */
export function restoreTreeNames(options: FilenameRestoreOptions): FilenameRestoreResult {
  const map = loadFilenameRenameMap(options.mapPath);
  const entries = [...map.entries].sort(
    (a, b) =>
      a.dir.split("/").length - b.dir.split("/").length ||
      (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0) ||
      (a.originalName < b.originalName ? -1 : a.originalName > b.originalName ? 1 : 0),
  );
  let restored = 0;
  for (const entry of entries) {
    const absDir = entry.dir === "" ? options.root : join(options.root, entry.dir);
    const from = join(absDir, entry.sanitizedName);
    const to = join(absDir, entry.originalName);
    if (!existsSync(from)) {
      throw new Error(`filename_restore_state_mismatch:${relLabel(entry.dir, entry.sanitizedName)}`);
    }
    if (existsSync(to)) {
      throw new Error(`filename_restore_target_exists:${relLabel(entry.dir, entry.originalName)}`);
    }
    try {
      renameSync(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? String(error);
      throw new Error(`filename_rename_failed:${relLabel(entry.dir, entry.sanitizedName)};${code}`);
    }
    restored += 1;
  }
  return { receipt: { schemaVersion: "filename-restore-receipt-v1", restored } };
}

// ── vault placement ──────────────────────────────────────────────────────────

/** Rename-map path inside a matter record. The matter id is validated
 *  fail-closed by the ledger path helper (vault boundary); the map lives in
 *  the same matter record directory as the code table. */
export function matterRenameMapPath(vaultRoot: string, matterId: string): string {
  return join(dirname(matterLedgerPath(vaultRoot, matterId)), "filename-rename-map.json");
}
