// OCR correction evidence chain + three correction scopes (ticket 16, ledger
// A8). Mechanisms transcribed, no vendor code:
//   - evidence chain (zero-trust vendor): every correction is recorded as
//     ocr_correction{candidates, evidence, geometry} — what else the position
//     could have been (CTC runner-ups + the corrected form), why the
//     correction fired, and where (line box). The vendor's repeat_digits
//     error class is the doubled-digit collapse rule here.
//   - three scopes (memory-container vendor: 仅此处/当前文档/全项目同步): a correction
//     applies to one occurrence, to every identical misread in the document,
//     or syncs to a project store so later OCR runs apply it automatically.
//
// Surface containment (repo rule 2): the full chain with before/after
// surfaces lives in vault-side matter records (saveCorrectionChain /
// ProjectCorrectionStore — same boundary as the code ledger and the rename
// map). Receipts built from the chain go through stripCorrectionSurfaces()
// and never carry original surfaces.

import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { idCardChecksumValid, luhnValid } from "../rules/canon.ts";
import type { PixelBox } from "./pipeline.ts";

export type CorrectionEvidenceKind =
  | "confusable_in_digit_run"
  | "checksum_pass"
  | "repeat_digits"
  | "lexicon_1edit"
  | "manual"
  | "project_sync";

/** 纠错三范围 (the memory-container vendor's 仅此处/当前文档/全项目同步). */
export type CorrectionScope = "occurrence" | "document" | "project";

export interface OcrCorrectionEntry {
  id: number;
  /** Links entries applied together by one decision (document scope). */
  groupId?: number;
  applied: boolean;
  scope?: CorrectionScope;
  /** Which pass recorded it (offsets are relative to that stage's text). */
  stage: "raw" | "post_project" | "post_auto" | "post_manual";
  lineIndex: number;
  charStart: number;
  charEnd: number;
  /** Misread surface — vault-side chain only, never a receipt. */
  before: string;
  /** Corrected surface — vault-side chain only, never a receipt. */
  after: string;
  /** Alternative readings at this position (CTC runner-ups, corrected form,
   *  lexicon candidate). */
  candidates: string[];
  evidence: { kind: CorrectionEvidenceKind; detail: string };
  geometry: { box: PixelBox | null; angleFlipped?: boolean };
}

export interface OcrCorrectionChain {
  entries: OcrCorrectionEntry[];
  nextId: number;
  nextGroupId: number;
}

export function emptyCorrectionChain(): OcrCorrectionChain {
  return { entries: [], nextId: 1, nextGroupId: 1 };
}

// ─── geometry helper ────────────────────────────────────────────────────────

/** Line box narrowed to a char range via the proportional span mapping. */
function charRangeBox(
  lines: readonly { text: string; box: PixelBox }[],
  lineIndex: number,
  fromChar: number,
  toChar: number,
): PixelBox | null {
  const line = lines[lineIndex];
  if (line === undefined || line.text.length === 0) return null;
  const from = Math.max(0, Math.min(line.text.length, fromChar));
  const to = Math.max(0, Math.min(line.text.length, toChar));
  if (to <= from) return line.box;
  const width = line.box.x1 - line.box.x0;
  const x0 = Math.round(line.box.x0 + (from / line.text.length) * width);
  const x1 = Math.round(line.box.x0 + (to / line.text.length) * width);
  return { x0: Math.min(x0, x1), y0: line.box.y0, x1: Math.max(x0, x1), y1: line.box.y1 };
}

/** Document text offset → [lineIndex, charWithinLine]. */
function locate(
  lineStarts: readonly number[],
  lines: readonly { text: string }[],
  offset: number,
): { lineIndex: number; char: number } | null {
  for (let i = 0; i < lines.length; i += 1) {
    const s = lineStarts[i]!;
    const e = s + lines[i]!.text.length;
    if (offset >= s && offset < e) return { lineIndex: i, char: offset - s };
  }
  return null;
}

// ─── deterministic auto passes ──────────────────────────────────────────────

// Letter/digit lookalikes OCR confuses inside numeric runs (the visual 0/O,
// 1/I/l, 8/B, 5/S, 2/Z pairs). Corrections are evidence-gated: the corrected
// run must pass a structural checksum (ID mod-11, Luhn) or the mobile pattern
// before it is applied; without that evidence the entry stays candidate-only
// (review decides — honest chain, no silent guessing).
const CONFUSABLES: Record<string, string> = {
  O: "0",
  o: "0",
  I: "1",
  l: "1",
  B: "8",
  S: "5",
  Z: "2",
};

const DIGIT_RUN_WITH_CONFUSABLE = /[0-9OIlBSZzo]*[OIlBSZzo][0-9OIlBSZzo]*/g;
const PURE_DIGIT_RUN = /[0-9]{15,19}/g;
const MOBILE = /^1[3-9][0-9]{9}$/;

function checksumEvidence(corrected: string): string | null {
  if (corrected.length === 18 && idCardChecksumValid(corrected)) return "id_mod11";
  if (corrected.length === 16 && luhnValid(corrected)) return "luhn";
  if (corrected.length === 11 && MOBILE.test(corrected)) return "mobile_pattern";
  return null;
}

function ctcCandidatesAt(
  lines: readonly { text: string; alternatives: readonly { char: string; prob: number }[][] }[],
  lineIndex: number,
  charInLine: number,
): string[] {
  const alts = lines[lineIndex]?.alternatives[charInLine];
  if (alts === undefined) return [];
  return alts.map((a) => a.char).filter((c) => c.length > 0);
}

export interface AutoCorrectInput {
  text: string;
  lines: readonly { text: string; box: PixelBox; alternatives: readonly { char: string; prob: number }[][] }[];
  lineStarts: readonly number[];
}

export interface AutoCorrectOutput {
  text: string;
  chain: OcrCorrectionChain;
}

/** Confusable-letter pass over digit runs (evidence: checksum / pattern). */
export function autoCorrectConfusables(input: AutoCorrectInput): AutoCorrectOutput {
  const chain = emptyCorrectionChain();
  let text = input.text;
  const runs: Array<{ start: number; end: number; value: string }> = [];
  DIGIT_RUN_WITH_CONFUSABLE.lastIndex = 0;
  for (;;) {
    const m = DIGIT_RUN_WITH_CONFUSABLE.exec(text);
    if (m === null) break;
    if (m[0]!.length < 6 || !/[0-9]/.test(m[0]!)) continue;
    runs.push({ start: m.index, end: m.index + m[0]!.length, value: m[0]! });
  }
  // Right-to-left application keeps earlier offsets valid.
  for (const run of runs.reverse()) {
    const correctedChars = [...run.value].map((ch) => CONFUSABLES[ch] ?? ch);
    if (correctedChars.every((c, i) => c === run.value[i])) continue;
    const corrected = correctedChars.join("");
    const evidence = checksumEvidence(corrected);
    const loc = locate(input.lineStarts, input.lines, run.start);
    const candidates = new Set<string>([corrected]);
    if (loc !== null) {
      for (let i = 0; i < run.value.length; i += 1) {
        if (CONFUSABLES[run.value[i]!] === undefined) continue;
        for (const c of ctcCandidatesAt(input.lines, loc.lineIndex, loc.char + i)) {
          candidates.add(c);
        }
      }
    }
    const applied = evidence !== null;
    if (applied) {
      text = text.slice(0, run.start) + corrected + text.slice(run.end);
    }
    chain.entries.push({
      id: chain.nextId++,
      applied,
      stage: "post_auto",
      lineIndex: loc?.lineIndex ?? -1,
      charStart: run.start,
      charEnd: run.start + corrected.length,
      before: run.value,
      after: corrected,
      candidates: [...candidates],
      evidence: applied
        ? { kind: "checksum_pass", detail: `confusable_in_digit_run+${evidence}` }
        : { kind: "confusable_in_digit_run", detail: "no structural evidence; left as candidate" },
      geometry: {
        box: loc === null ? null : charRangeBox(input.lines, loc.lineIndex, loc.char, loc.char + run.value.length),
      },
    });
  }
  return { text, chain };
}

/** Doubled-digit collapse (the repeat_digits error class): a pure digit run
 *  that fails its checksum but becomes valid when one char of a doubled pair
 *  is removed. */
export function autoCorrectRepeatDigits(input: AutoCorrectInput): AutoCorrectOutput {
  const chain = emptyCorrectionChain();
  let text = input.text;
  const runs: Array<{ start: number; end: number; value: string }> = [];
  PURE_DIGIT_RUN.lastIndex = 0;
  for (;;) {
    const m = PURE_DIGIT_RUN.exec(text);
    if (m === null) break;
    if (checksumEvidence(m[0]!) !== null) continue; // already valid
    runs.push({ start: m.index, end: m.index + m[0]!.length, value: m[0]! });
  }
  for (const run of runs.reverse()) {
    let best: { corrected: string; evidence: string } | null = null;
    for (let i = 0; i + 1 < run.value.length; i += 1) {
      if (run.value[i] !== run.value[i + 1]) continue;
      const candidate = run.value.slice(0, i) + run.value.slice(i + 1);
      const evidence = checksumEvidence(candidate);
      if (evidence !== null) {
        best = { corrected: candidate, evidence };
        break;
      }
    }
    if (best === null) continue;
    const loc = locate(input.lineStarts, input.lines, run.start);
    text = text.slice(0, run.start) + best.corrected + text.slice(run.end);
    chain.entries.push({
      id: chain.nextId++,
      applied: true,
      stage: "post_auto",
      lineIndex: loc?.lineIndex ?? -1,
      charStart: run.start,
      charEnd: run.start + best.corrected.length,
      before: run.value,
      after: best.corrected,
      candidates: [best.corrected],
      evidence: { kind: "repeat_digits", detail: `doubled_pair_collapse+${best.evidence}` },
      geometry: {
        box: loc === null ? null : charRangeBox(input.lines, loc.lineIndex, loc.char, loc.char + best.corrected.length),
      },
    });
  }
  return { text, chain };
}

/** Default correction lexicon: high-frequency guide/context words of legal
 *  documents that OCR commonly misreads. Data, not scanning rules; callers
 *  may inject a domain lexicon. Candidate-only — a human confirms. */
export const DEFAULT_CORRECTION_LEXICON: readonly string[] = [
  "人民法院",
  "人民检察院",
  "有限公司",
  "股份有限公司",
  "身份证号",
  "联系电话",
  "委托代理人",
  "法定代表人",
  "被上诉人",
  "上诉人",
  "被申请人",
  "申请人",
];

/** One-edit lexicon pass: a window inside a CJK run differing from exactly
 *  one lexicon word by a single substitution is recorded as a candidate
 *  (never auto-applied — a human confirms through the review loop). */
export function autoCorrectLexicon(
  input: AutoCorrectInput,
  lexicon: readonly string[] = DEFAULT_CORRECTION_LEXICON,
): AutoCorrectOutput {
  const chain = emptyCorrectionChain();
  const words = [...new Set(lexicon)];
  const TOKEN = /[一-龥]{2,}/g;
  const text = input.text;
  const oneEdit = (window: string, word: string): boolean => {
    if (window === word) return false;
    let diffs = 0;
    for (let i = 0; i < word.length; i += 1) {
      if (window[i] !== word[i]) {
        diffs += 1;
        if (diffs > 1) return false;
      }
    }
    return diffs === 1;
  };
  for (;;) {
    const m = TOKEN.exec(text);
    if (m === null) break;
    const runStart = m.index;
    const run = m[0]!;
    let at = 0;
    while (at < run.length) {
      let matched = false;
      for (const word of words) {
        if (at + word.length > run.length) continue;
        const window = run.slice(at, at + word.length);
        if (!oneEdit(window, word)) continue;
        const loc = locate(input.lineStarts, input.lines, runStart + at);
        chain.entries.push({
          id: chain.nextId++,
          applied: false,
          stage: "post_auto",
          lineIndex: loc?.lineIndex ?? -1,
          charStart: runStart + at,
          charEnd: runStart + at + word.length,
          before: window,
          after: word,
          candidates: [word],
          evidence: { kind: "lexicon_1edit", detail: "single substitution; awaiting review" },
          geometry: {
            box: loc === null ? null : charRangeBox(input.lines, loc.lineIndex, loc.char, loc.char + word.length),
          },
        });
        at += word.length;
        matched = true;
        break;
      }
      if (!matched) at += 1;
    }
  }
  return { text, chain };
}

/** Run all deterministic passes in evidence order. */
export function autoCorrect(
  input: AutoCorrectInput,
  lexicon: readonly string[] = DEFAULT_CORRECTION_LEXICON,
): AutoCorrectOutput {
  const confusables = autoCorrectConfusables(input);
  const afterConfusable: AutoCorrectInput = {
    ...input,
    text: confusables.text,
  };
  const repeats = autoCorrectRepeatDigits(afterConfusable);
  const afterRepeat: AutoCorrectInput = { ...input, text: repeats.text };
  const lex = autoCorrectLexicon(afterRepeat, lexicon);
  const chain = emptyCorrectionChain();
  chain.nextGroupId = 1;
  for (const part of [confusables.chain, repeats.chain, lex.chain]) {
    for (const entry of part.entries) {
      chain.entries.push({ ...entry, id: chain.nextId++ });
    }
  }
  return { text: lex.text, chain };
}

// ─── manual application (the three scopes) ──────────────────────────────────

export interface ManualCorrectionRequest {
  /** Offsets in the current corrected text. */
  start: number;
  end: number;
  after: string;
  scope: CorrectionScope;
  /** Who/what decided — recorded in evidence detail. */
  actor?: string;
}

export interface ManualCorrectionOutput {
  text: string;
  entries: OcrCorrectionEntry[];
  /** For scope "project": the rule to persist (caller saves it). */
  projectRule?: { before: string; after: string };
}

/** Apply a human correction at one of the three scopes. Document/project
 *  scope replaces every identical misread in the document; project scope
 *  additionally returns the rule to persist into the project store. */
export function applyManualCorrection(
  input: AutoCorrectInput,
  chain: OcrCorrectionChain,
  request: ManualCorrectionRequest,
): ManualCorrectionOutput {
  const { start, end, after, scope } = request;
  if (!(end > start) || start < 0 || end > input.text.length) {
    throw new Error("ocr_correction_bad_range");
  }
  const before = input.text.slice(start, end);
  if (before === after) {
    throw new Error("ocr_correction_noop");
  }
  const entries: OcrCorrectionEntry[] = [];
  const groupId = chain.nextGroupId++;
  const scopeForEntry = scope === "project" ? ("document" as const) : scope;

  if (scopeForEntry === "occurrence") {
    const loc = locate(input.lineStarts, input.lines, start);
    const text = input.text.slice(0, start) + after + input.text.slice(end);
    entries.push({
      id: chain.nextId++,
      groupId,
      applied: true,
      scope: "occurrence",
      stage: "post_manual",
      lineIndex: loc?.lineIndex ?? -1,
      charStart: start,
      charEnd: start + after.length,
      before,
      after,
      candidates: [],
      evidence: { kind: "manual", detail: request.actor ?? "human correction" },
      geometry: {
        box: loc === null ? null : charRangeBox(input.lines, loc.lineIndex, loc.char, loc.char + before.length),
      },
    });
    return {
      text,
      entries,
      ...(scope === "project" ? { projectRule: { before, after } } : {}),
    };
  }

  // document (and project, which applies document-wide then syncs): replace
  // every identical occurrence, one chain entry each, linked by groupId.
  let text = input.text;
  const positions: number[] = [];
  for (let at = text.indexOf(before); at !== -1; at = text.indexOf(before, at + 1)) {
    positions.push(at);
  }
  let shift = 0;
  for (const at of positions) {
    const loc = locate(input.lineStarts, input.lines, at);
    text = text.slice(0, at + shift) + after + text.slice(at + shift + before.length);
    entries.push({
      id: chain.nextId++,
      groupId,
      applied: true,
      scope: scopeForEntry,
      stage: "post_manual",
      lineIndex: loc?.lineIndex ?? -1,
      charStart: at + shift,
      charEnd: at + shift + after.length,
      before,
      after,
      candidates: [],
      evidence: { kind: "manual", detail: `${request.actor ?? "human"}; scope=${scopeForEntry}` },
      geometry: {
        box: loc === null ? null : charRangeBox(input.lines, loc.lineIndex, loc.char, loc.char + before.length),
      },
    });
    shift += after.length - before.length;
  }
  return {
    text,
    entries,
    ...(scope === "project" ? { projectRule: { before, after } } : {}),
  };
}

// ─── project correction store (全项目同步) ───────────────────────────────────

export interface ProjectCorrectionRule {
  before: string;
  after: string;
  createdAt: string;
}

interface ProjectCorrectionFile {
  schemaVersion: "ocr-project-corrections-v1";
  rules: ProjectCorrectionRule[];
}

export const PROJECT_CORRECTIONS_SCHEMA = "ocr-project-corrections-v1";
export const PROJECT_CORRECTIONS_FILENAME = "ocr-corrections.json";

export class ProjectCorrectionStore {
  private readonly path: string;
  private readonly data: ProjectCorrectionFile;

  private constructor(path: string, data: ProjectCorrectionFile) {
    this.path = path;
    this.data = data;
  }

  static load(dir: string): ProjectCorrectionStore {
    const path = join(dir, PROJECT_CORRECTIONS_FILENAME);
    if (!existsSync(path)) {
      return new ProjectCorrectionStore(path, { schemaVersion: PROJECT_CORRECTIONS_SCHEMA, rules: [] });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new Error("ocr_project_corrections_corrupt");
    }
    const file = parsed as ProjectCorrectionFile;
    if (file.schemaVersion !== PROJECT_CORRECTIONS_SCHEMA || !Array.isArray(file.rules)) {
      throw new Error("ocr_project_corrections_corrupt");
    }
    return new ProjectCorrectionStore(path, file);
  }

  rules(): readonly ProjectCorrectionRule[] {
    return this.data.rules;
  }

  /** Add a rule (dedup by pair); true when newly added. */
  add(before: string, after: string): boolean {
    if (before.length === 0 || before === after) return false;
    if (this.data.rules.some((r) => r.before === before && r.after === after)) {
      return false;
    }
    this.data.rules.push({ before, after, createdAt: new Date().toISOString() });
    return true;
  }

  save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
    renameSync(tmp, this.path);
  }
}

/** Apply the stored project rules to a fresh OCR result (全项目同步). */
export function applyProjectCorrections(
  input: AutoCorrectInput,
  chain: OcrCorrectionChain,
  rules: readonly ProjectCorrectionRule[],
): AutoCorrectOutput {
  const entries: OcrCorrectionEntry[] = [];
  let text = input.text;
  for (const rule of rules) {
    if (rule.before.length === 0 || rule.before === rule.after) continue;
    const positions: number[] = [];
    for (let at = text.indexOf(rule.before); at !== -1; at = text.indexOf(rule.before, at + 1)) {
      positions.push(at);
    }
    let shift = 0;
    for (const at of positions) {
      const loc = locate(input.lineStarts, input.lines, at);
      text = text.slice(0, at + shift) + rule.after + text.slice(at + shift + rule.before.length);
      entries.push({
        id: chain.nextId++,
        applied: true,
        scope: "project",
        stage: "post_project",
        lineIndex: loc?.lineIndex ?? -1,
        charStart: at + shift,
        charEnd: at + shift + rule.after.length,
        before: rule.before,
        after: rule.after,
        candidates: [],
        evidence: { kind: "project_sync", detail: "stored project correction applied" },
        geometry: {
          box: loc === null ? null : charRangeBox(input.lines, loc.lineIndex, loc.char, loc.char + rule.before.length),
        },
      });
      shift += rule.after.length - rule.before.length;
    }
  }
  return { text, chain: { entries, nextId: chain.nextId, nextGroupId: chain.nextGroupId } };
}

// ─── vault-side chain persistence ───────────────────────────────────────────

export const CORRECTION_CHAIN_SCHEMA = "ocr-correction-chain-v1";
export const CORRECTION_CHAIN_FILENAME = "ocr-correction-chain.json";

interface ChainFile {
  schemaVersion: string;
  entries: OcrCorrectionEntry[];
  nextId: number;
  nextGroupId: number;
}

export function saveCorrectionChain(dir: string, chain: OcrCorrectionChain): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, CORRECTION_CHAIN_FILENAME);
  const file: ChainFile = {
    schemaVersion: CORRECTION_CHAIN_SCHEMA,
    entries: chain.entries,
    nextId: chain.nextId,
    nextGroupId: chain.nextGroupId,
  };
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(file, null, 2), "utf8");
  renameSync(tmp, path);
  return path;
}

export function loadCorrectionChain(dir: string): OcrCorrectionChain | null {
  const path = join(dir, CORRECTION_CHAIN_FILENAME);
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("ocr_correction_chain_corrupt");
  }
  const file = parsed as ChainFile;
  if (file.schemaVersion !== CORRECTION_CHAIN_SCHEMA || !Array.isArray(file.entries)) {
    throw new Error("ocr_correction_chain_corrupt");
  }
  return { entries: file.entries, nextId: file.nextId, nextGroupId: file.nextGroupId };
}

// ─── receipt projection (repo rule 2: no original surfaces) ─────────────────

export interface StrippedCorrectionEntry {
  id: number;
  groupId?: number;
  applied: boolean;
  scope?: CorrectionScope;
  stage: string;
  lineIndex: number;
  charStart: number;
  charEnd: number;
  /** Surface lengths only — the surfaces themselves stay in the vault chain. */
  beforeLength: number;
  afterLength: number;
  candidates: string[];
  evidence: { kind: CorrectionEvidenceKind; detail: string };
  geometry: { box: PixelBox | null; angleFlipped?: boolean };
}

/** Receipt-safe view of a chain entry: single-char candidates (a lone digit or
 *  letter is not a surface) stay; multi-char surfaces collapse to lengths. */
export function stripCorrectionSurfaces(entry: OcrCorrectionEntry): StrippedCorrectionEntry {
  const candidates = entry.candidates
    .filter((c) => [...c].length <= 1)
    .map((c) => (c === "" ? "" : c));
  return {
    id: entry.id,
    ...(entry.groupId !== undefined ? { groupId: entry.groupId } : {}),
    applied: entry.applied,
    ...(entry.scope !== undefined ? { scope: entry.scope } : {}),
    stage: entry.stage,
    lineIndex: entry.lineIndex,
    charStart: entry.charStart,
    charEnd: entry.charEnd,
    beforeLength: entry.before.length,
    afterLength: entry.after.length,
    candidates,
    evidence: entry.evidence,
    geometry: entry.geometry,
  };
}
