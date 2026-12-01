// MCP face job store (ticket 21). Jobs are the round-scoped unit the 13
// pii_* tools drive: one sanitization/restoration pass over one registered
// workspace document, under one matter record. Every record lives inside the
// vault directory (the containment boundary) and carries metadata only —
// ids, counts, hashes, state. Original surfaces never enter a job record and
// never leave the anonymizer process; tool responses carry categories,
// counts, ids and hashes only (the privacy discipline absorbed wholesale:
// AI context is allowed categories, never names/paths/content/chat titles;
// errors are named, never silent degradation; restore answers counts only;
// rounds + submission hashes guard against tampering and double backfill;
// a result slot is replaced only through a new job identifier).

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Action, Mode } from "../modes.ts";
import { CodeLedger } from "../ledger/ledger.ts";
import type { VerifyReport } from "../verify/verify.ts";
import { atomicWriteFileSync } from "../storage.ts";
import {assertVaultPath} from '../ledger/security.ts';

export const MCP_JOB_SCHEMA = "mcp-job-v1";

/** Job lifecycle: the review path passes through "reviewing", the direct
 *  path lands in "sanitized" (or "blocked" when the delivery check fails —
 *  reported, never silently delivered). */
export type McpJobState = "reviewing" | "sanitized" | "blocked" | "delivered" | "restored";

export interface McpJobEvent {
  readonly seq: number;
  readonly ts: string;
  readonly kind: string;
  readonly detail?: Record<string, unknown>;
}

export interface McpJobRecord {
  schemaVersion: typeof MCP_JOB_SCHEMA;
  /** Absent on historical/text jobs. Images have their own signed binary path. */
  mediaKind?: 'image';
  jobId: string;
  matterId: string;
  mode: Mode;
  state: McpJobState;
  /** Round counter (job_id + round_id discipline). A fresh job starts at
   *  round 1; the round plus the submission hash guards every backfill. */
  round: number;
  /** Opaque workspace handle (content-hash id — never a path/name). */
  docRef: string;
  docSha256: string;
  /** Category keys the caller scoped the report to (task targets are
   *  categories only). Sanitization itself always follows the canon matrix. */
  categoryFilter: string[] | null;
  /** The review-flow jobs reach "sanitized" through the submitted/adopted
   *  document, not through a render plan — no render counts exist there. */
  counts: Record<Action, number> | null;
  byCategory: Record<string, number> | null;
  /** Delivery check from the direct render (null on the submission path —
   *  check_delivery recomputes privacy+utility there, integrity is honestly
   *  reported as skipped). */
  verify: VerifyReport | null;
  /** Mask renderings the review plan expects (submission path): the residual
   *  scan exempts their fragments exactly like the ledger's own mask records.
   *  Vault-internal metadata — never a response payload. */
  maskRenderings: string[] | null;
  outputSha256: string | null;
  /** Vault-relative paths; content stays inside the vault boundary. */
  sanitizedFile: string | null;
  restoredFile: string | null;
  restoredCount: number | null;
  leftoverCount: number | null;
  receivedRound: number | null;
  submittedRound: number | null;
  reviewPath: boolean;
  reviewUrl: string | null;
  readonly events: McpJobEvent[];
  createdAt: string;
  updatedAt: string;
}

/** Named tool error — the no-silent-degradation discipline: every failure
 *  mode of the MCP face answers with a stable code, never an empty success. */
export class McpToolError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message === undefined ? code : `${code}: ${message}`);
    this.name = "McpToolError";
    this.code = code;
  }
}

// ── vault-internal layout ───────────────────────────────────────────────────

/** Registered original documents wait here for a job; the local (human) side
 *  drops UTF-8 .txt files — the AI side only ever sees content-hash handles. */
export function mcpWorkspaceDir(vaultRoot: string): string {
  const path=join(vaultRoot,"mcp","workspace");assertVaultPath(vaultRoot,path);return path;
}

export function mcpJobDir(vaultRoot: string, matterId: string): string {
  const path=join(vaultRoot,"matters",matterId,"jobs");assertVaultPath(vaultRoot,path);return path;
}

export function jobRecordPath(vaultRoot: string, matterId: string, jobId: string): string {
  if(!/^job_[A-Za-z0-9_-]{1,80}$/.test(jobId))throw new McpToolError('job_not_found');
  const path=join(mcpJobDir(vaultRoot,matterId),`${jobId}.json`);assertVaultPath(vaultRoot,path);return path;
}

function vaultRelative(vaultRoot: string, absolute: string): string {
  const prefix = vaultRoot.endsWith("\\") || vaultRoot.endsWith("/") ? vaultRoot : vaultRoot + "\\";
  return absolute.startsWith(prefix) ? absolute.slice(prefix.length).split("\\").join("/") : absolute;
}

// ── workspace: content-hash handles, never names/paths ──────────────────────

export interface WorkspaceDoc {
  /** Opaque handle: doc_<sha256[:16]> — stable per content, reveals nothing. */
  handle: string;
  /** File name inside the workspace directory (server-side only). */
  fileName: string;
  sha256: string;
  content: string;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function handleFor(sha256: string): string {
  return `doc_${sha256.slice(0, 16)}`;
}

/** Scan the workspace directory. Zero-byte files are not documents. */
export function scanWorkspace(vaultRoot: string): WorkspaceDoc[] {
  const dir = mcpWorkspaceDir(vaultRoot);
  if (!existsSync(dir)) return [];
  const docs: WorkspaceDoc[] = [];
  for (const entry of readdirSync(dir)) {
    if (!entry.toLowerCase().endsWith(".txt")) continue;
    const path = join(dir, entry);
    assertVaultPath(vaultRoot,path);
    let content: string;
    try {
      content = new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path)).replace(/^\uFEFF/, "");
    } catch (error) {
      throw new McpToolError(error instanceof TypeError?'document_encoding_invalid':'document_unreadable');
    }
    if (content.length === 0) continue;
    const sha256 = sha256Hex(content);
    docs.push({ handle: handleFor(sha256), fileName: entry, sha256, content });
  }
  return docs;
}

// ── workspace images: the same drop-and-register channel for binaries ───────
// (ticket F15): large images ride the ticket-21 mechanism — the local (human)
// side drops .jpg/.jpeg/.png files into the same workspace directory, the AI
// side only ever sees content-hash handles (img_*). The text channel above
// stays untouched (zero radius on the 12 job tools).

export interface WorkspaceImage {
  /** Opaque handle: img_<sha256[:16]> — stable per content, reveals nothing. */
  handle: string;
  /** File name inside the workspace directory (server-side only). */
  fileName: string;
  sha256: string;
  bytes: Uint8Array;
}

const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png"] as const;

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Image content-hash handle: img_<sha256[:16]>. */
export function imageHandleFor(sha256: string): string {
  return `img_${sha256.slice(0, 16)}`;
}

/** Scan the workspace directory for registered images (binary, by content). */
export function scanWorkspaceImages(vaultRoot: string): WorkspaceImage[] {
  const dir = mcpWorkspaceDir(vaultRoot);
  if (!existsSync(dir)) return [];
  const images: WorkspaceImage[] = [];
  for (const entry of readdirSync(dir)) {
    if (!IMAGE_EXTENSIONS.some((ext) => entry.toLowerCase().endsWith(ext))) continue;
    const path = join(dir, entry);
    assertVaultPath(vaultRoot,path);
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      continue; // unreadable at scan time — resolving it names the error later
    }
    if (bytes.length === 0) continue;
    const sha256 = sha256Bytes(bytes);
    images.push({ handle: imageHandleFor(sha256), fileName: entry, sha256, bytes });
  }
  return images;
}

/** Resolve the image entry's input. ref omitted = the single registered
 *  image; ambiguity is a named error, never a guess (same semantics as the
 *  text channel). */
export function resolveWorkspaceImage(vaultRoot: string, ref?: string): WorkspaceImage {
  const images = scanWorkspaceImages(vaultRoot);
  if (ref !== undefined) {
    if (!/^img_[0-9a-f]{16}$/.test(ref)) {
      throw new McpToolError("workspace_image_not_found", String(ref));
    }
    const image = images.find((i) => i.handle === ref);
    if (image === undefined) throw new McpToolError("workspace_image_not_found", String(ref));
    return image;
  }
  if (images.length === 0) throw new McpToolError("workspace_image_empty");
  if (images.length > 1) {
    throw new McpToolError("workspace_image_ambiguous", `${images.length} images registered; pass imageRef`);
  }
  return images[0]!;
}

/** Resolve the job's input document. ref omitted = the single registered
 *  document ("current document"); ambiguity is a named error, never a guess. */
export function resolveWorkspaceDoc(vaultRoot: string, ref?: string): WorkspaceDoc {
  const docs = scanWorkspace(vaultRoot);
  if (ref !== undefined) {
    if (!/^doc_[0-9a-f]{16}$/.test(ref)) {
      throw new McpToolError("workspace_document_not_found", String(ref));
    }
    const doc = docs.find((d) => d.handle === ref);
    if (doc === undefined) throw new McpToolError("workspace_document_not_found", String(ref));
    return doc;
  }
  if (docs.length === 0) throw new McpToolError("workspace_empty");
  if (docs.length > 1) {
    throw new McpToolError("workspace_ambiguous", `${docs.length} documents registered; pass documentRef`);
  }
  return docs[0]!;
}

// ── job records: persist inside the matter record (vault boundary) ──────────

export function newJobId(): string {
  return `job_${randomBytes(9).toString("hex")}`;
}

export function appendJobEvent(record: McpJobRecord, kind: string, detail?: Record<string, unknown>): void {
  record.events.push({
    seq: record.events.length + 1,
    ts: new Date().toISOString(),
    kind,
    ...(detail !== undefined ? { detail } : {}),
  });
  record.updatedAt = new Date().toISOString();
}

export function saveJobRecord(vaultRoot: string, record: McpJobRecord): void {
  const path = jobRecordPath(vaultRoot, record.matterId, record.jobId);
  mkdirSync(mcpJobDir(vaultRoot, record.matterId), { recursive: true });
  atomicWriteFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
}

export function loadJobRecord(vaultRoot: string, matterId: string, jobId: string): McpJobRecord {
  const path = jobRecordPath(vaultRoot, matterId, jobId);
  if (!existsSync(path)) throw new McpToolError("job_not_found", jobId);
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path)));
  } catch {
    throw new McpToolError("job_record_corrupt", jobId);
  }
  return reviveJobRecord(raw, matterId, jobId);
}

/** Locate a job across every matter record (job ids are globally unique). */
export function findJobRecord(vaultRoot: string, jobId: string): { record: McpJobRecord; matterId: string } {
  const mattersDir = join(vaultRoot, "matters");
  assertVaultPath(vaultRoot,mattersDir);
  if (!existsSync(mattersDir)) throw new McpToolError("job_not_found", jobId);
  for (const matterId of readdirSync(mattersDir)) {
    const path = jobRecordPath(vaultRoot, matterId, jobId);
    if (!existsSync(path)) continue;
    try {
      const record = reviveJobRecord(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path))), matterId, jobId);
      return { record, matterId };
    } catch (error) {
      if (error instanceof McpToolError) throw error;
      throw new McpToolError("job_record_corrupt", jobId);
    }
  }
  throw new McpToolError("job_not_found", jobId);
}

function reviveJobRecord(raw: unknown, matterId: string, jobId: string): McpJobRecord {
  const record = raw as Partial<McpJobRecord>;
  if (record.schemaVersion !== MCP_JOB_SCHEMA) {
    throw new McpToolError("job_record_schema_unsupported", String(record.schemaVersion));
  }
  if (!Array.isArray(record.events)) throw new McpToolError("job_record_corrupt", jobId);
  if(record.mediaKind!==undefined&&record.mediaKind!=='image')throw new McpToolError('job_media_kind_unsupported');
  if(record.mediaKind==='image'&&(record.jobId!==jobId||record.matterId!==matterId||!/^job_[A-Za-z0-9_-]{1,80}$/.test(jobId)||!/^img_[0-9a-f]{16}$/.test(record.docRef??'')||!/^[0-9a-f]{64}$/.test(record.docSha256??'')||record.sanitizedFile!==`matters/${matterId}/jobs/${jobId}.sanitized.png`||record.reviewPath!==true||!['reviewing','sanitized','blocked','delivered'].includes(record.state??'')||record.verify!==null))throw new McpToolError('job_media_metadata_invalid');
  return {
    schemaVersion: MCP_JOB_SCHEMA,
    ...(record.mediaKind==='image'?{mediaKind:'image' as const}:{}),
    jobId: typeof record.jobId === "string" ? record.jobId : jobId,
    matterId: typeof record.matterId === "string" ? record.matterId : matterId,
    mode: (record.mode ?? "partial") as Mode,
    state: (record.state ?? "sanitized") as McpJobState,
    round: typeof record.round === "number" ? record.round : 1,
    docRef: typeof record.docRef === "string" ? record.docRef : "",
    docSha256: typeof record.docSha256 === "string" ? record.docSha256 : "",
    categoryFilter: Array.isArray(record.categoryFilter) ? record.categoryFilter : null,
    counts: (record.counts ?? null) as McpJobRecord["counts"],
    byCategory: (record.byCategory ?? null) as McpJobRecord["byCategory"],
    verify: (record.verify ?? null) as McpJobRecord["verify"],
    maskRenderings: Array.isArray(record.maskRenderings) ? record.maskRenderings : null,
    outputSha256: typeof record.outputSha256 === "string" ? record.outputSha256 : null,
    sanitizedFile: typeof record.sanitizedFile === "string" ? record.sanitizedFile : null,
    restoredFile: typeof record.restoredFile === "string" ? record.restoredFile : null,
    restoredCount: typeof record.restoredCount === "number" ? record.restoredCount : null,
    leftoverCount: typeof record.leftoverCount === "number" ? record.leftoverCount : null,
    receivedRound: typeof record.receivedRound === "number" ? record.receivedRound : null,
    submittedRound: typeof record.submittedRound === "number" ? record.submittedRound : null,
    reviewPath: record.reviewPath === true,
    reviewUrl: typeof record.reviewUrl === "string" ? record.reviewUrl : null,
    events: record.events as McpJobEvent[],
    createdAt: typeof record.createdAt === "string" ? record.createdAt : "",
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
  };
}

/** List matter records (project settings): stats and job bookkeeping only. */
export function listMatterRecords(vaultRoot: string): Array<{
  matterId: string;
  codeEntries: number | null;
  maskRecords: number | null;
  keepRecords: number | null;
  jobs: number;
  error?: string;
}> {
  const mattersDir = join(vaultRoot, "matters");
  assertVaultPath(vaultRoot,mattersDir);
  if (!existsSync(mattersDir)) return [];
  const out: ReturnType<typeof listMatterRecords> = [];
  for (const matterId of readdirSync(mattersDir).sort()) {
    const tablePath = join(mattersDir, matterId, "code-table.json");
    assertVaultPath(vaultRoot,tablePath);
    const jobsDir = join(mattersDir, matterId, "jobs");
    assertVaultPath(vaultRoot,jobsDir);
    const jobs = existsSync(jobsDir)
      ? readdirSync(jobsDir).filter((name) => name.endsWith(".json") && !name.endsWith(".receipt.json")).length
      : 0;
    if (!existsSync(tablePath)) {
      out.push({ matterId, codeEntries: null, maskRecords: null, keepRecords: null, jobs, error: "matter_record_missing" });
      continue;
    }
    try {
      const ledger = CodeLedger.load(tablePath); // stats only — surfaces stay server-side
      out.push({ matterId, ...ledger.stats(), jobs });
    } catch {
      // A corrupt record is named, never silently skipped.
      out.push({ matterId, codeEntries: null, maskRecords: null, keepRecords: null, jobs, error: "ledger_corrupt" });
    }
  }
  return out;
}

export { sha256Hex, vaultRelative };
