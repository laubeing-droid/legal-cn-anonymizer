import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import type { RenderPlan } from "../engine.ts";
import type { CodeLedger } from "../ledger/ledger.ts";
import { emptyRulesStore } from "../rules/custom.ts";
import { physicalEdits, renderCode } from "../writeback/gaps.ts";
import { renderMask } from "../writeback/text.ts";
import type { ReviewArchive } from "./archive.ts";
import type { ReviewSession } from "./session.ts";

export const formats = new Set([
  ".txt",
  ".text",
  ".md",
  ".markdown",
  ".docx",
  ".doc",
  ".xlsx",
  ".xls",
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
]);
export const plain = new Set([".txt", ".text", ".md", ".markdown"]);
export const inputLimit = 128 * 1024 * 1024;
export const sha = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
export const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
export const recipients = ["AI", "同事", "对方"] as const;
type Recipient = (typeof recipients)[number];
export interface Edition {
  maskCounsel?: true;
  extraOcr?: true;
  project?: { name: string; seed: string };
  id: string; // existing matter id, binds exactly one signed output
  sourceId: string; // independent of file name, shared only by deliberate derivation
  revision: number;
  recipient: Recipient;
  terms: string[];
  name: string;
  created: number;
  hash: string;
  size: number;
  ext: string;
  legacy?: boolean;
  basedOn?: string;
  proposalHash?: string;
}

// Share automatic labels, never ledgers. A signed copy can still be opened
// or removed independently. The project seed never appears in a delivery.
export function projectNamespace(item: Edition) {
  return item.project && createHmac("sha256", Buffer.from(item.project.seed, "hex"))
    .update(item.recipient).digest("hex");
}

export function projectLabel(scope: string) {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw Error("project_scope_invalid");
  return (id: string, prefix: string) => {
    const token = createHmac("sha256", Buffer.from(scope, "hex"))
      .update(JSON.stringify([id,prefix])).digest("base64url").slice(0,10);
    return "<" + prefix + "·" + token + ">";
  };
}

export function preferences(value: { recipient?: unknown; terms?: unknown; maskCounsel?: unknown; extraOcr?: unknown }) {
  const recipient = value.recipient ?? "AI";
  const terms = value.terms ?? [];
  if (
    !recipients.includes(recipient as Recipient) ||
    !Array.isArray(terms) ||
    terms.length > 100 ||
    !terms.every(
      (t) =>
        typeof t === "string" && t.trim() === t && t.length > 0 && t.length <= 200 && !/[\x00-\x1f]/.test(t),
    )
  )
    throw new Error("edition_preferences");
  return { recipient: recipient as Recipient, terms: [...new Set<string>(terms)],
    ...(value.maskCounsel===true ? {maskCounsel:true as const} : {}),
    ...(value.extraOcr===true ? {extraOcr:true as const} : {}) };
}

export function validateName(name: string) {
  if (
    typeof name !== "string" ||
    name.length > 255 ||
    /[\x00-\x1f\\/\u202a-\u202e\u2066-\u2069]/.test(name) ||
    !formats.has(extname(name).toLowerCase())
  )
    throw new Error("edition_format");
}

/** Project onto an allowlist. Never reuse disk paths, job states or commands from a backup. */
export function edition(item: Edition): Edition {
  const { id, name, hash, created, size, basedOn, proposalHash } = item;
  validateName(name);
  if (
    !uuid.test(id) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > inputLimit ||
    !Number.isSafeInteger(created) ||
    !/^[a-f0-9]{64}$/.test(hash)
  )
    throw new Error("edition_invalid");
  const ext = extname(name).toLowerCase();
  const base = { id, name, ext, hash, created, size };
  if (item.sourceId === undefined || item.legacy === true)
    return { ...base, ...preferences({}), sourceId: id, revision: 1, legacy: true };
  const project = item.project;
  if (project !== undefined && (!project || typeof project.name !== "string" ||
      !project.name.trim() || project.name.length > 72 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(project.name) ||
      typeof project.seed !== "string" || !/^[a-f0-9]{64}$/.test(project.seed))) throw Error("project_invalid");
  if (
    !uuid.test(item.sourceId) ||
    !Number.isSafeInteger(item.revision) ||
    item.revision < 1 ||
    (basedOn !== undefined && !uuid.test(basedOn)) ||
    (proposalHash !== undefined && !/^[a-f0-9]{64}$/.test(proposalHash))
  )
    throw new Error("edition_invalid");
  return {
    ...base,
    ...preferences(item),
    sourceId: item.sourceId,
    revision: item.revision,
    basedOn,
    proposalHash,
    ...(project ? {project:{name:project.name, seed:project.seed}} : {}),
  };
}

// Property order is stable via edition(). The hash binds the actual original
// bytes (including any UTF-8 BOM) as well as the human-readable destination.
export const editionHash = (item: Edition) => (item.legacy ? undefined : sha(JSON.stringify(edition(item))));
export const ruleBytes = (item: Edition) => JSON.stringify({ ...emptyRulesStore(), blacklist: item.terms });

/** Never carry over whitelists, exclusions, weakened masks or an old table.
 * Match actual signed alias spellings, not just positions or entity types. */
export function protectiveEdits(plan: RenderPlan, fields: LocalChoice[]) {
  const aliases = new Map<number, string>();
  let n = 0;
  for (const span of plan.spans) if (span.action === "code") aliases.set(span.start, fields[n++]!.alias);
  return plan.spans
    .filter((s) => s.action === "code" || s.action === "fullMask" || s.action === "erase")
    .map(({ start, end, action, role, type, provenance, reviewRequired, reason }) => ({
      start,
      end,
      action,
      role,
      type,
      provenance,
      alias: aliases.get(start),
      eligible:
        !reviewRequired && !reason && (provenance === "ruleOverride" || provenance === "modelConfirmed"),
    }));
}

export function reuseEdits(
  session: ReviewSession,
  archive: ReviewArchive,
  path: string,
  expected: string,
  authorizedSource?: string,
) {
  const raw = readFileSync(path);
  if (sha(raw) !== expected) throw new Error("edition_proposals_changed");
  const edits: ReturnType<typeof protectiveEdits> = JSON.parse(raw.toString("utf8"));
  const spans = session.snapshot().spans;
  const lookup = new Map(spans.map((s) => [s.start, s]));
  const full: number[] = [],
    erase: number[] = [];
  for (const edit of edits) {
    const s = lookup.get(edit.start);
    if (!s) {
      if (
        edit.provenance === "manual" &&
        !spans.some((v) => edit.start < v.end && v.start < edit.end) &&
        ["code", "fullMask", "erase"].includes(edit.action)
      )
        session.patchAdd(edit);
      continue;
    }
    if (s.end !== edit.end || s.type !== edit.type || s.role !== edit.role || s.action === edit.action)
      continue;
    if (edit.action === "fullMask") full.push(s.index);
    if (edit.action === "erase") erase.push(s.index);
  }
  if (full.length) session.annotateMany(full, "fullMask");
  if (erase.length) session.annotateMany(erase, "erase");
  if (!authorizedSource || !uuid.test(authorizedSource)) return;
  const current = new Map(session.spansView().map((v) => [v.start, v]));
  // One logical name may be split into several displayed frames. Require a
  // match on every frame before carrying over any confirmation for that name.
  const matches = edits.flatMap((prior) => {
    if (!prior.eligible) return [];
    const surface = session.text.slice(prior.start, prior.end);
    const replacement = prior.alias ?? renderMask(prior.action, prior.type, surface);
    const frames = physicalEdits(prior.start, surface, replacement);
    const views = [];
    for (const frame of frames) {
      const v = current.get(frame.start);
      if (
        !v ||
        v.type !== prior.type ||
        v.role !== prior.role ||
        v.end !== frame.end ||
        v.action !== prior.action ||
        v.provenance !== prior.provenance ||
        v.status !== "active" ||
        v.reviewRequired ||
        v.reason ||
        frame.replacement !== v.preview
      )
        return [];
      views.push(v);
    }
    return views;
  });
  // Only the user's explicit request on this edition carries the prior
  // confirmations over. Keep the originating record in the decision log.
  for (const view of matches) {
    if (view.status !== "active" || view.reviewRequired || view.reason) continue;
    const { index, start, end, type, surface } = view;
    archive.append(
      "confirm",
      { index, start, end, type, surface },
      { via: "prior_signed_edition", from: authorizedSource },
    );
  }
  if (matches.length) archive.save();
}

export interface LocalChoice {
  start: number;
  end: number;
  alias: string;
  value: string;
}

/** Rebuild just the replacements the signed plan actually rendered. The
 * ledger may also contain obsolete proposals and arbitrary display names.
 * A literal that happens to look like a code in the source must stay literal. */
export function signedTextFields(original: string, output: string, plan: RenderPlan, ledger: CodeLedger) {
  const fields: LocalChoice[] = [];
  let from = 0,
    offset = 0;
  for (const span of plan.spans) {
    const { start, end, action, type, role } = span;
    if (start < from || end > original.length || start >= end) throw new Error("edition_plan");
    const gap = original.slice(from, start);
    if (!output.startsWith(gap, offset)) throw new Error("edition_writeback");
    offset += gap.length;
    const value = original.slice(start, end);
    let alias: string;
    if (action === "code") {
      const display = ledger.fwd({ surface: value, splitTag: role });
      if (!display) throw new Error("edition_code");
      alias = renderCode(value, display);
      fields.push({ start: offset, end: offset + alias.length, alias, value });
    } else alias = renderMask(action, type, value);
    if (!output.startsWith(alias, offset)) throw new Error("edition_writeback");
    offset += alias.length;
    from = end;
  }
  if (output.slice(offset) !== original.slice(from)) throw new Error("edition_writeback");
  return fields;
}

/** Only whole, structured codes seen in THIS signed edition can be proposed
 * in a rewrite. Broken folded fields and ordinary display words stay untouched. */
export function rewriteFields(text: string, signed: LocalChoice[]) {
  const known = new Map<string, LocalChoice>();
  for (const field of signed) {
    const key = field.alias.split("〔", 1)[0]!;
    if (/^<[^<>\r\n]{1,160}>$/.test(key)) known.set(key, field);
  }
  const choices: LocalChoice[] = [];
  let end = 0;
  for (const match of text.matchAll(/<[^<>\r\n]{1,160}>/g)) {
    const start = match.index,
      item = known.get(match[0]);
    if (
      start < end ||
      !item ||
      !text.startsWith(item.alias, start) ||
      text[start + item.alias.length] === "〔"
    )
      continue;
    end = start + item.alias.length;
    choices.push({ ...item, start, end });
    if (choices.length > 500) throw new Error("edition_split_rewrite");
  }
  return choices;
}

export function restoreFields(text: string, choices: LocalChoice[]) {
  let from = 0,
    out = "";
  for (const choice of choices) {
    if (choice.start < from || text.slice(choice.start, choice.end) !== choice.alias)
      throw new Error("edition_position");
    out += text.slice(from, choice.start) + choice.value;
    from = choice.end;
  }
  return { text: out + text.slice(from), count: choices.length };
}
