// The MCP tool face (ticket 21; ticket F15 adds the image entry): the
// 13-tool capability set preserved as an MCP form, fully de-branded — every
// tool name is pii_*, every internal word functional. The privacy discipline
// is absorbed wholesale:
//   - AI context is allowed CATEGORIES (plus counts/ids/hashes/modes); party
//     names, document names/paths, content and chat titles never enter a tool
//     argument or a response payload.
//   - profile/record/document lookups error out NAMED, never silently
//     degrade to an empty success.
//   - capability queries return no private parameters (no vault/model paths,
//     no session material).
//   - restoration answers COUNTS ONLY — restored content stays inside the
//     vault boundary; mask/erase classes are declared irreversible.
//   - every backfill is round-scoped (jobId + roundId) with a submission
//     hash check (anti-tamper); a round answers one submission and one
//     receive (anti-double-backfill); replacing a result slot requires a NEW
//     job identifier.
//   - batch jobs on one matter share one restorable project mapping
//     (derived reports reuse the original pseudonym table).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { createEngine, assessDelivery, type Engine, type DetectResult, type ScrubReceipt } from "../engine.ts";
import { VERSION } from '../identity.ts';
import { VaultMap, CATEGORY_OF_TYPE, isTokenLike, type Policy } from '../compat/vaultmap.ts';
import { MODES, isMode, type Mode } from "../modes.ts";
import { CodeLedger, matterLedgerPath } from "../ledger/ledger.ts";
import {
  acquireMatterLock,
  releaseMatterLock,
  MatterBusyError,
} from "../ledger/matterlock.ts";
import { verifyDelivery, scanSurfaceResiduals, verifyUtilityConservation } from "../verify/verify.ts";
import { renderMask } from "../writeback/text.ts";
import { loadCanon } from "../rules/canon.ts";
import { ReviewSession } from "../review/session.ts";
import { ReviewArchive, reviewEventsPath } from "../review/archive.ts";
import { verifyTextReviewApproval } from "../review/approval.ts";
import { startReviewServer, type ReviewServerHandle } from "../review/server.ts";
import { defaultVaultRoot } from "../dist/vault.ts";
import { atomicWriteFileSync } from "../storage.ts";
import {
  McpToolError,
  MCP_JOB_SCHEMA,
  appendJobEvent,
  findJobRecord,
  listMatterRecords,
  mcpJobDir,
  newJobId,
  resolveWorkspaceDoc,
  resolveWorkspaceImage,
  saveJobRecord,
  scanWorkspace,
  sha256Hex,
  vaultRelative,
  type McpJobRecord,
} from "./jobs.ts";
import {createMcpVisual} from './visual.ts';
import {assertVaultPath} from '../ledger/security.ts';

// ── tool surface ────────────────────────────────────────────────────────────

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface McpCoreOptions {
  /** Vault root override (tests use temp vaults); default is the vault. */
  vaultRoot?: string;
  /** NER wiring for the engine behind the tools (default on). */
  ner?: boolean;
  /** Review panel host (default 127.0.0.1 — the local human step). */
  reviewHost?: string;
  /** DSH retains its legacy aliases while using this same signed review path. */
  legacyTokenPolicy?: Policy;
}

export interface McpCore {
  readonly vaultRoot: string;
  listTools(): McpToolDef[];
  callTool(name: string, args: Record<string, unknown> | undefined): Promise<McpToolResult>;
  /** Review jobs still open in this process (job ids). */
  openReviewJobs(): string[];
  /** Close review panels, dispose engines, release this process's locks. */
  close(): Promise<void>;
}

interface ReviewContext {
  record: McpJobRecord;
  ledgerPath: string;
  ledger: CodeLedger;
  engine: Engine;
  session: ReviewSession;
  server: ReviewServerHandle;
  lockPath: string;
  outPath: string;
  /** Vault-relative workspace file name of the job's input document. */
  docFileName: string;
}

const IRREVERSIBLE_ACTIONS = ["partialMask", "fullMask", "erase"] as const;

export function toolNames(): string[] {
  return [
    "pii_get_capabilities",
    "pii_list_saved_settings",
    "pii_start_redaction",
    "pii_scrub_image",
    "pii_start_redaction_for_review",
    "pii_continue_review",
    "pii_submit_reviewed_document",
    "pii_check_delivery",
    "pii_receive_sanitized_document",
    "pii_start_restoration",
    "pii_open_restore",
    "pii_check_restore_completion",
    "pii_resume_task",
  ];
}

// ── argument helpers (named errors, never silent) ───────────────────────────

function requireString(args: Record<string, unknown> | undefined, key: string): string {
  const value = args?.[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new McpToolError("missing_argument", `${key} (string) is required`);
  }
  return value;
}

function optionalString(args: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = args?.[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new McpToolError("bad_argument", `${key} must be a non-empty string`);
  }
  return value;
}

function optionalRound(args: Record<string, unknown> | undefined, key = "roundId"): number {
  const value = args?.[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new McpToolError("bad_argument", `${key} must be a positive integer`);
  }
  return value;
}

function optionalCategories(args: Record<string, unknown> | undefined): string[] | null {
  const value = args?.["categories"];
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new McpToolError("bad_argument", "categories must be an array of category keys");
  }
  const canon = loadCanon();
  for (const key of value as string[]) {
    // Task targets are categories — an unknown or disabled one is named,
    // never silently accepted as an empty result.
    const category = canon.categories.get(key);
    if (category === undefined) throw new McpToolError("category_unknown", key);
    if (!category.enabled) throw new McpToolError("category_disabled", key);
  }
  return value as string[];
}

function modeOrDefault(args: Record<string, unknown> | undefined): Mode {
  const value = optionalString(args, "mode");
  if (value === undefined) return "partial"; // light tier: mask first, then send
  if (!isMode(value)) throw new McpToolError("mode_unknown", value);
  return value;
}

/** Validate the matter namespace through the ledger-path guard. */
function guardMatterId(vaultRoot: string, matterId: string): string {
  try {
    return matterLedgerPath(vaultRoot, matterId);
  } catch {
    throw new McpToolError("ledger_bad_matter_id", matterId);
  }
}

function readVaultFile(vaultRoot: string, relative: string): string {
  const path = join(vaultRoot, ...relative.split("/"));
  assertVaultPath(vaultRoot,path);
  try {
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(path));
  } catch {
    throw new McpToolError("job_file_unreadable", relative);
  }
}

// ── core ────────────────────────────────────────────────────────────────────

export function createMcpCore(options: McpCoreOptions = {}): McpCore {
  const vaultRoot = options.vaultRoot ?? defaultVaultRoot();
  const nerEnabled = options.ner !== false;
  const reviewHost = options.reviewHost ?? "127.0.0.1";
  const reviews = new Map<string, ReviewContext>(); // jobId -> live review
  const reviewsByMatter = new Map<string, string>(); // matterId -> jobId
  const heldLocks = new Map<string, string>(); // matterId -> lock path
  const reviewClosures = new Set<Promise<void>>();
  const pendingCalls = new Set<Promise<unknown>>();
  let closing = false;
  const closeFailures: unknown[] = [];
  const visual = createMcpVisual({vaultRoot,nerEnabled,engine:newEngine});
  const legacyReviewAliases=(text:string,detection:DetectResult,ledger:CodeLedger)=>{
    if(options.legacyTokenPolicy===undefined)return;
    const vault=new VaultMap(options.legacyTokenPolicy,(text.match(/[A-Za-z0-9_-]+/g)??[]).filter(isTokenLike));
    const pairs=vault.assign(detection.spans.filter(span=>span.track!=='keep').map(span=>({surface:text.slice(span.start,span.end),...(CATEGORY_OF_TYPE[span.type]??{category:'other' as const,kind:''})})));
    for(const entry of ledger.entriesView()){const token=pairs[entry.surface];if(token&&entry.display===entry.code)ledger.rename(entry.display,token);}
  };

  const releaseLock = (matterId: string): void => {
    const lockPath = heldLocks.get(matterId);
    if (lockPath !== undefined) {
      releaseMatterLock(lockPath);
      heldLocks.delete(matterId);
    }
  };

  /** Mutating ops run under the matter record lock (advisory, vault-bound).
   *  A live review of the same matter refuses concurrent ops (named busy). */
  const withMatterLock = async <T>(matterId: string, fn: () => Promise<T>): Promise<T> => {
    if (reviewsByMatter.has(matterId) || visual.busy(matterId)) {
      throw new McpToolError("matter_busy", `${matterId} has a review job in progress in this process`);
    }
    if (heldLocks.has(matterId)) throw new McpToolError("matter_busy", matterId);
    let lockPath: string;
    try {
      lockPath = acquireMatterLock(vaultRoot, matterId);
    } catch (error) {
      if (error instanceof MatterBusyError) throw new McpToolError("matter_busy", matterId);
      throw error;
    }
    heldLocks.set(matterId, lockPath);
    try {
      return await fn();
    } finally {
      // A review job claims the lock for its lifetime (registered in
      // reviewsByMatter); released at submit/adopt/close via releaseReview.
      if (!reviewsByMatter.has(matterId)) releaseLock(matterId);
    }
  };

  function reviewPlanPath(matterId:string,jobId:string):string {
    const path=join(mcpJobDir(vaultRoot,matterId),`${jobId}.review-plan.json`);assertVaultPath(vaultRoot,path);return path;
  }

  function newEngine(mode: Mode, ledger: CodeLedger, file: string, reviewJobId?:string): Engine {
    const engine=createEngine({ mode, ledger, ner: nerEnabled ? {vaultRoot} : false, file });
    if(reviewJobId!==undefined){
      const scrub=engine.scrubText;
      engine.scrubText=(text,options)=>{
        // Persist the actual reviewed plan before the real apply. Its hash is
        // later authenticated by the local approval signature during recovery.
        if(options?.plan!==undefined)atomicWriteFileSync(reviewPlanPath(ledger.matterId,reviewJobId),JSON.stringify(options.plan));
        return scrub(text,options);
      };
    }
    return engine;
  }

  function closeReview(context: ReviewContext): void {
    context.server.close(); // persists the code table through the session
    const closing=context.server.closed.then(()=>context.engine.dispose()).catch(error=>{closeFailures.push(error);});
    reviewClosures.add(closing);
    void closing.then(()=>reviewClosures.delete(closing));
  }

  function releaseReview(matterId: string): void {
    const jobId = reviewsByMatter.get(matterId);
    if (jobId !== undefined) {
      reviews.delete(jobId);
      reviewsByMatter.delete(matterId);
    }
    releaseLock(matterId);
  }

  /** The human applied through the local panel: adopt the applied output as
   *  the job's sanitized document (same vault path the panel wrote). */
  function settleReview(context: ReviewContext): boolean {
    const { record, session } = context;
    if (record.state !== "reviewing" || !session.applied) return false;
    const output = readVaultFile(vaultRoot, vaultRelative(vaultRoot, context.outPath));
    const approval = verifyTextReviewApproval(vaultRoot, session.text, output, session.buildPlan(), record.matterId);
    if (approval.body.verification === undefined || approval.body.verification.status !== "pass") throw new McpToolError("review_verification_required", "signed review has no passing verification");
    record.verify = approval.body.verification;
    // The review server already atomically published this exact job file.
    // Rewriting it here would expose a partial file if the process died.
    record.sanitizedFile = jobFileRelative(record.matterId, record.jobId, "sanitized");
    record.outputSha256 = sha256Hex(output);
    record.state = "sanitized";
    appendJobEvent(record, "panel_apply_adopted", { outputSha256: record.outputSha256 });
    saveJobRecord(vaultRoot, record);
    closeReview(context);
    releaseReview(record.matterId);
    return true;
  }

  function recoverSignedReview(record:McpJobRecord,input:{content:string;sha256:string}):boolean {
    const relative=jobFileRelative(record.matterId,record.jobId,"sanitized"),outPath=join(vaultRoot,...relative.split("/"));
    if(!existsSync(outPath))return false;
    if(!record.reviewPath||input.sha256!==record.docSha256)throw new McpToolError("review_recovery_input_mismatch");
    if(!existsSync(reviewPlanPath(record.matterId,record.jobId)))throw new McpToolError("review_recovery_plan_missing");
    const output=readVaultFile(vaultRoot,relative);let plan:unknown;
    try{plan=JSON.parse(readFileSync(reviewPlanPath(record.matterId,record.jobId),"utf8"));}catch{throw new McpToolError("review_recovery_plan_corrupt");}
    let approval:ReturnType<typeof verifyTextReviewApproval>;
    try{approval=verifyTextReviewApproval(vaultRoot,input.content,output,plan,record.matterId);}catch{throw new McpToolError("review_recovery_approval_invalid");}
    if(approval.body.verification?.status!=="pass")throw new McpToolError("review_verification_required");
    record.verify=approval.body.verification;record.sanitizedFile=relative;record.outputSha256=sha256Hex(output);record.state="sanitized";record.reviewUrl=null;
    appendJobEvent(record,"signed_review_recovered",{outputSha256:record.outputSha256});saveJobRecord(vaultRoot,record);
    return true;
  }

  function reviewContext(jobId: string): ReviewContext {
    const context = reviews.get(jobId);
    if (context === undefined) {
      // The review session lives in the process that started it; a job from
      // another process/session is resumed, never silently re-created here.
      throw new McpToolError("job_session_closed_use_resume", jobId);
    }
    return context;
  }

  // ── tool definitions ──────────────────────────────────────────────────────

  const tools: McpToolDef[] = [
    {
      name: "pii_get_capabilities",
      description:
        "Capability query. Returns modes, category keys (task targets are categories only), " +
        "delivery gates and restore semantics. Returns no private parameters.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "pii_list_saved_settings",
      description:
        "List saved project settings (matter records): code-table stats and job bookkeeping. " +
        "Counts only — no surfaces.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "pii_start_redaction",
      description:
        "Start a redaction job over the registered workspace document and deliver-ready " +
        "sanitized output. Task target = optional category keys (never names/paths/content). " +
        "Jobs on one matter share one restorable project mapping (derived reports reuse the " +
        "original pseudonym table). The delivery check runs in-line; a blocked result is " +
        "reported, never silently delivered.",
      inputSchema: {
        type: "object",
        properties: {
          matterId: { type: "string", description: "project scope (matter record id)" },
          mode: { type: "string", enum: [...MODES], description: "default partial (mask first, then send)" },
          documentRef: { type: "string", description: "opaque content-hash handle; omit for the single registered document" },
          categories: {
            type: "array",
            items: { type: "string" },
            description: "category keys only; restricts the reported counts — sanitization always follows the canon switch matrix",
          },
        },
        required: ["matterId"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_scrub_image",
      description:
        "Start local visual review of a jpg/png using actual OCR, primary NER, face, seal, signature and barcode detection. " +
        "Returns only a job id, local review link and summary. A person must view the original and candidate, adjust frames and confirm the page. " +
        "After local signing, resume/check the job and receive the PNG once with pii_receive_sanitized_document. " +
        "Pixel masks are irreversible. Recognition quality is not qualified by successful loading or rescan.",
      inputSchema: {
        type: "object",
        properties: {
          matterId: { type: "string", description: "project scope (matter record id)" },
          imageBase64: { type: "string", description: "raw image bytes, base64-encoded (jpg/png)" },
          imageRef: {
            type: "string",
            description: "opaque content-hash handle (img_*) of an image in the vault workspace; omit for the single registered image",
          },
          mode: { type: "string", enum: [...MODES], description: "text-plane mode; default partial" },
          color: { type: "string", enum: ['black','#000000'], description: "solid black mask (default #000000)" },
        },
        required: ["matterId"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_start_redaction_for_review",
      description:
        "Start a redaction job that pauses for HUMAN review: detection runs once and a local " +
        "review panel (127.0.0.1) opens for the human. The AI side receives category counts " +
        "and the panel URL only — never detection surfaces.",
      inputSchema: {
        type: "object",
        properties: {
          matterId: { type: "string", description: "project scope (matter record id)" },
          mode: { type: "string", enum: [...MODES], description: "default partial" },
          documentRef: { type: "string", description: "opaque content-hash handle; omit for the single registered document" },
          categories: { type: "array", items: { type: "string" }, description: "category keys only; report filter" },
        },
        required: ["matterId"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_continue_review",
      description:
        "Continue the current document review: status counts by category and decision state " +
        "(no surfaces). Picks up a panel-side apply.",
      inputSchema: {
        type: "object",
        properties: { jobId: { type: "string" } },
        required: ["jobId"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_submit_reviewed_document",
      description:
        "Submit the human-reviewed sanitized document back into the job. Guards: round id " +
        "must match, sha256(content) must equal contentSha256 (anti-tamper), one submission " +
        "per round (anti-double-backfill), and the submission must not carry original " +
        "surfaces (named rejection — never a silent pass).",
      inputSchema: {
        type: "object",
        properties: {
          jobId: { type: "string" },
          roundId: { type: "integer", minimum: 1 },
          sanitizedText: { type: "string" },
          contentSha256: { type: "string", description: "sha256(sanitizedText), lowercase hex" },
        },
        required: ["jobId", "roundId", "sanitizedText", "contentSha256"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_check_delivery",
      description:
        "Delivery check over the job's sanitized output: privacy / integrity / utility gates " +
        "with residual counts. A blocked delivery is named, never silently sent.",
      inputSchema: {
        type: "object",
        properties: { jobId: { type: "string" } },
        required: ["jobId"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_receive_sanitized_document",
      description:
        "Receive the sanitized deliverable for a completed job (one receive per round; " +
        "replacing the result slot requires a new job identifier). Returns the sanitized " +
        "text or the locally signed PNG (imageBase64, mediaType), plus its sha256 binding.",
      inputSchema: {
        type: "object",
        properties: { jobId: { type: "string" } },
        required: ["jobId"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_start_restoration",
      description:
        "Start restoration of the job's sanitized output through the matter code table. " +
        "Mask/erase classes are irreversible at type level. The response carries COUNTS " +
        "ONLY — restored content stays inside the vault boundary.",
      inputSchema: {
        type: "object",
        properties: { jobId: { type: "string" } },
        required: ["jobId"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_open_restore",
      description:
        "Open the completed restore for local human retrieval. Counts and the retrieval " +
        "pointer only — never restored content.",
      inputSchema: {
        type: "object",
        properties: { jobId: { type: "string" } },
        required: ["jobId"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_check_restore_completion",
      description: "Restore completion query for a job. Counts only.",
      inputSchema: {
        type: "object",
        properties: { jobId: { type: "string" } },
        required: ["jobId"],
        additionalProperties: false,
      },
    },
    {
      name: "pii_resume_task",
      description:
        "Resume a persisted job by id (survives process restarts; job records live under the " +
        "matter record in the vault). A reviewing job re-opens its local panel; an unknown " +
        "job id is a named error, never a silent empty task.",
      inputSchema: {
        type: "object",
        properties: { jobId: { type: "string" } },
        required: ["jobId"],
        additionalProperties: false,
      },
    },
  ];

  // ── handlers ──────────────────────────────────────────────────────────────

  function capabilitiesPayload(): Record<string, unknown> {
    const canon = loadCanon();
    return {
      schemaVersion: "pii-capabilities-v1",
      server: { name: "legal-cn-anonymizer", version: VERSION },
      tools: toolNames(),
      modes: [...MODES],
      defaultMode: "partial",
      inputFormat: ["utf8-text", "image"],
      categories: [...canon.categories.values()]
        .filter((category) => category.enabled)
        .map((category) => ({ key: category.key, label: category.label, track: category.track })),
      deliveryGates: ["privacy", "integrity", "utility"],
      restore: {
        replaceTrack: "reversible through the matter code table",
        irreversibleActions: [...IRREVERSIBLE_ACTIONS],
        responseCarriesCountsOnly: true,
      },
      review: { panelHost: "127.0.0.1", decisionsArchived: true },
      contextDiscipline: {
        aiContextAllowed: ["categories", "counts", "job ids", "round ids", "content hashes", "modes"],
        aiContextForbidden: ["party names", "document names", "file paths", "document content", "chat titles"],
        errorsAreNamed: true,
        maskedClassesNotRestorable: true,
        batchMapping: "jobs on one matter share one restorable project mapping",
        derivedReportsReuseOriginalPseudonymTable: true,
        rounds: "jobId + roundId with submission hash checks (anti-tamper, anti-double-backfill)",
        resultSlotReplace: "requires a new job identifier",
      },
      // No vault path, no model path, no session material — the capability
      // query never returns private parameters.
    };
  }

  function byCategoryOf(spans: ReadonlyArray<{ type: string }>, filter: string[] | null): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const span of spans) {
      if (filter !== null && !filter.includes(span.type)) continue;
      counts[span.type] = (counts[span.type] ?? 0) + 1;
    }
    return counts;
  }

  /** Mask renderings the reviewed plan expects (star-carrying only): the
   *  submission residual scan exempts their fragments exactly like the
   *  delivery check exempts the ledger's own mask records. */
  function expectedMaskRenderings(session: ReviewSession): string[] {
    return session
      .spansView()
      .filter((view) => view.status === "active" && (view.action === "partialMask" || view.action === "fullMask"))
      .map((view) => renderMask(view.action, view.type, view.surface))
      .filter((masked) => masked.length > 0 && masked.includes("*"));
  }

  function writeJobFile(
    vaultRoot: string,
    matterId: string,
    jobId: string,
    kind: "sanitized" | "restored",
    content: string,
  ): void {
    mkdirSync(mcpJobDir(vaultRoot, matterId), { recursive: true });
    const path=join(vaultRoot,"matters",matterId,"jobs",`${jobId}.${kind}.txt`);assertVaultPath(vaultRoot,path);writeFileSync(path,content,'utf8');
  }

  function jobFileRelative(matterId: string, jobId: string, kind: "sanitized" | "restored"): string {
    return `matters/${matterId}/jobs/${jobId}.${kind}.txt`;
  }

  function nextActionsFor(state: McpJobRecord["state"]): string[] {
    switch (state) {
      case "reviewing":
        return ["pii_continue_review", "pii_submit_reviewed_document"];
      case "sanitized":
        return ["pii_check_delivery", "pii_receive_sanitized_document", "pii_start_restoration"];
      case "blocked":
        return ["pii_check_delivery"];
      case "delivered":
        return ["pii_start_restoration"];
      case "restored":
        return ["pii_open_restore", "pii_check_restore_completion"];
    }
  }

  function jobSummary(record: McpJobRecord): Record<string, unknown> {
    return {
      jobId: record.jobId,
      matterId: record.matterId,
      round: record.round,
      state: record.state,
      mode: record.mode,
      ...(record.counts !== null ? { counts: record.counts } : {}),
      ...(record.byCategory !== null ? { byCategory: record.byCategory } : {}),
      ...(record.outputSha256 !== null ? { outputSha256: record.outputSha256 } : {}),
      nextActions: nextActionsFor(record.state),
    };
  }

  async function startRedaction(args: Record<string, unknown> | undefined, forReview: boolean): Promise<Record<string, unknown>> {
    const matterId = requireString(args, "matterId");
    guardMatterId(vaultRoot, matterId);
    const mode = modeOrDefault(args);
    const categories = optionalCategories(args);
    const docRef = optionalString(args, "documentRef");
    const doc = resolveWorkspaceDoc(vaultRoot, docRef);

    return withMatterLock(matterId, async () => {
      const ledgerPath = matterLedgerPath(vaultRoot, matterId);
      const ledger = CodeLedger.loadOrCreate(ledgerPath, matterId);
      const jobId = newJobId();
      const engine = newEngine(mode, ledger, doc.handle, forReview ? jobId : undefined);
      try {
        if (!forReview) {
          const result = await engine.scrubText(doc.content);
          const receipt = result.receipt;
          const delivery = assessDelivery(receipt);
          if (delivery.status !== "ready") receipt.verify = { ...receipt.verify, status: "blocked" };
          if (delivery.status === "ready") writeJobFile(vaultRoot, matterId, jobId, "sanitized", result.text);
          // Full machine receipt for the local side (spans carry offsets and
          // codes, never surfaces); the AI-side answer stays category/count level.
          mkdirSync(join(vaultRoot, "matters", matterId, "jobs"), { recursive: true });
          assertVaultPath(vaultRoot,join(vaultRoot,'matters',matterId,'jobs',`${jobId}.receipt.json`));
          writeFileSync(
            join(vaultRoot, "matters", matterId, "jobs", `${jobId}.receipt.json`),
            `${JSON.stringify(receipt, null, 2)}\n`,
            "utf8",
          );
          const record: McpJobRecord = {
            schemaVersion: MCP_JOB_SCHEMA,
            jobId,
            matterId,
            mode,
            state: receipt.verify.status === "pass" ? "sanitized" : "blocked",
            round: 1,
            docRef: doc.handle,
            docSha256: doc.sha256,
            categoryFilter: categories,
            counts: receipt.counts,
            byCategory: byCategoryOf(receipt.spans, categories),
            verify: receipt.verify,
            maskRenderings: null,
            outputSha256: receipt.outputSha256,
            sanitizedFile: delivery.status === "ready" ? jobFileRelative(matterId, jobId, "sanitized") : null,
            restoredFile: null,
            restoredCount: null,
            leftoverCount: null,
            receivedRound: null,
            submittedRound: null,
            reviewPath: false,
            reviewUrl: null,
            events: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          appendJobEvent(record, "start_redaction", { docSha256: doc.sha256, round: 1 });
          ledger.save(ledgerPath);
          saveJobRecord(vaultRoot, record);
          return {
            ...jobSummary(record),
            docRef: doc.handle,
            verify: {
              status: receipt.verify.status,
              gates: receipt.verify.gates,
              residuals: receipt.verify.residuals,
            },
            ner: receipt.ner,
            delivery,
            deliveryAvailable: record.state === "sanitized",
          };
        }

        // Review path: detection once, local human panel, no surfaces out.
        const detection: DetectResult = await engine.detectText(doc.content);
        const archive = ReviewArchive.loadOrCreate(reviewEventsPath(vaultRoot, matterId), matterId);
        const session = new ReviewSession({
          text: doc.content,
          detection,
          mode,
          ledger,
          archive,
          file: doc.handle,
        });
        const outPath = join(vaultRoot, "matters", matterId, "jobs", `${jobId}.sanitized.txt`);
        legacyReviewAliases(doc.content,detection,ledger);
        const server = await startReviewServer({
          vaultRoot,
          session,
          engine,
          outPath,
          ledgerPath,
          ...(reviewHost !== "127.0.0.1" ? { host: reviewHost } : {}),
        });
        const record: McpJobRecord = {
          schemaVersion: MCP_JOB_SCHEMA,
          jobId,
          matterId,
          mode,
          state: "reviewing",
          round: 1,
          docRef: doc.handle,
          docSha256: doc.sha256,
          categoryFilter: categories,
          counts: null,
          byCategory: byCategoryOf(detection.spans, categories),
          verify: null,
          maskRenderings: null,
          outputSha256: null,
          sanitizedFile: jobFileRelative(matterId, jobId, "sanitized"),
          restoredFile: null,
          restoredCount: null,
          leftoverCount: null,
          receivedRound: null,
          submittedRound: null,
          reviewPath: true,
          reviewUrl: server.url,
          events: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        appendJobEvent(record, "start_redaction_for_review", { docSha256: doc.sha256, round: 1 });
        ledger.save(ledgerPath);
        saveJobRecord(vaultRoot, record);
        const lockPath = heldLocks.get(matterId);
        if (lockPath !== undefined) {
          // Hold the matter record for the lifetime of the review job (the
          // CLI review command does the same); released at submit/adopt/close.
          reviews.set(jobId, { record, ledgerPath, ledger, engine, session, server, lockPath, outPath, docFileName: doc.fileName });
          reviewsByMatter.set(matterId, jobId);
        }
        const byType: Record<string, number> = {};
        for (const span of detection.spans) byType[span.type] = (byType[span.type] ?? 0) + 1;
        return {
          jobId,
          matterId,
          round: 1,
          state: "reviewing",
          mode,
          docRef: doc.handle,
          spanTotal: detection.spans.length,
          byType,
          reviewUrl: server.url,
          nextActions: nextActionsFor("reviewing"),
        };
      } finally {
        // The direct path disposed here; the review path keeps its engine
        // alive in the review context (disposed at submit/adopt/close).
        if (!forReview) await engine.dispose();
        if (forReview && !reviews.has(jobId)) await engine.dispose().catch(() => {});
      }
    });
  }

  async function continueReview(args: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const jobId = requireString(args, "jobId");
    if(findJobRecord(vaultRoot,jobId).record.mediaKind==='image')return visual.resume(jobId);
    const context = reviewContext(jobId);
    settleReview(context);
    const { record, session } = context;
    const views = session.spansView();
    const byStatus = { active: 0, exempt: 0, dropped: 0 } as Record<string, number>;
    const byType: Record<string, number> = {};
    for (const view of views) {
      byStatus[view.status] = (byStatus[view.status] ?? 0) + 1;
      if (view.status === "active") byType[view.type] = (byType[view.type] ?? 0) + 1;
    }
    const snapshot = session.snapshot();
    return {
      jobId: record.jobId,
      matterId: record.matterId,
      round: record.round,
      state: record.state,
      applied: session.applied,
      spanTotal: views.length,
      byStatus,
      byType,
      codeTableEntries: snapshot.codeTable.length, // counts only
      eventCount: snapshot.eventCount,
      ...(record.outputSha256 !== null ? { outputSha256: record.outputSha256 } : {}),
      ...(record.state === "reviewing" ? { reviewUrl: context.server.url } : {}),
      nextActions: nextActionsFor(record.state),
    };
  }

  async function submitReviewedDocument(args: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const jobId = requireString(args, "jobId");
    if(findJobRecord(vaultRoot,jobId).record.mediaKind==='image')throw new McpToolError('visual_local_review_required');
    const roundId = optionalRound(args);
    if (typeof args?.sanitizedText !== "string") throw new McpToolError("bad_argument", "sanitizedText must be a string");
    const sanitizedText = args.sanitizedText;
    const contentSha256 = requireString(args, "contentSha256").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(contentSha256)) throw new McpToolError("bad_argument", "contentSha256 must be a SHA256 hex digest");
    const live = reviews.get(jobId);
    if (live !== undefined) {
      if (!live.session.applied) throw new McpToolError("review_approval_required", "complete the local review before submission");
      settleReview(live);
    }
    const { record } = findJobRecord(vaultRoot, jobId);
    if (!record.reviewPath || record.state !== "sanitized" || record.sanitizedFile === null) throw new McpToolError("review_approval_required", "no approved local review output");
    if (record.round !== roundId) throw new McpToolError("round_mismatch", "review round changed");
    if (record.submittedRound !== null) throw new McpToolError("round_already_submitted", "the approved round was already submitted");
    const approved = readVaultFile(vaultRoot, record.sanitizedFile);
    if (sha256Hex(sanitizedText) !== contentSha256 || contentSha256 !== record.outputSha256 || sanitizedText !== approved) {
      throw new McpToolError("submission_approval_mismatch", "submitted bytes differ from the signed local review output");
    }
    const input = resolveWorkspaceDoc(vaultRoot, record.docRef).content;
    verifyTextReviewApproval(vaultRoot, input, approved, undefined, record.matterId);
    record.submittedRound = roundId;
    appendJobEvent(record, "approved_submission_acknowledged", { round: roundId, outputSha256: contentSha256 });
    saveJobRecord(vaultRoot, record);
    return { ...jobSummary(record), deliveryAvailable: true };
  }

  /** Submission-path delivery check: privacy rescan + utility conservation
   *  over the stored sanitized output; integrity is honestly reported as
   *  skipped (the reviewed submission has no render plan to re-derive). */
  function deliveryCheck(record: McpJobRecord): { status: string; gates: Record<string, string>; residuals: Record<string, unknown>; note?: string } {
    if(record.mediaKind==='image')return visual.check(record);
    if(!record.reviewPath&&record.verify?.status==='pass'){
      if(record.sanitizedFile===null)throw new McpToolError('job_not_ready');
      const doc=resolveWorkspaceDoc(vaultRoot,record.docRef),output=readVaultFile(vaultRoot,record.sanitizedFile);
      if(doc.sha256!==record.docSha256)throw new McpToolError('original_input_mismatch');
      if(sha256Hex(output)!==record.outputSha256)throw new McpToolError('sanitized_output_mismatch');
      const utility=verifyUtilityConservation(doc.content,output);
      if(utility.utility!=='pass')return{status:'blocked',gates:{...record.verify.gates,utility:'fail'},residuals:{...record.verify.residuals,moneyInvariantFailures:utility.moneyInvariantFailures,legalDateInvariantFailures:utility.legalDateInvariantFailures}};
      let ready:boolean;try{const receipt=JSON.parse(readVaultFile(vaultRoot,`matters/${record.matterId}/jobs/${record.jobId}.receipt.json`)) as ScrubReceipt;if(receipt.outputSha256!==record.outputSha256)throw new Error('mismatch');ready=assessDelivery(receipt).status==='ready';}catch{throw new McpToolError('job_machine_receipt_invalid');}
      if(!ready)return{status:'blocked',gates:{...record.verify.gates,automaticQualification:'fail'},residuals:{...record.verify.residuals},note:'Current automatic delivery conditions require local signed review.'};
    }
    if (record.reviewPath && record.state !== "reviewing" && record.sanitizedFile !== null) {
      const input = resolveWorkspaceDoc(vaultRoot, record.docRef).content;
      verifyTextReviewApproval(vaultRoot, input, readVaultFile(vaultRoot, record.sanitizedFile), undefined, record.matterId);
    }
    if (record.verify !== null) {
      return {
        status: record.verify.status,
        gates: { ...record.verify.gates },
        residuals: { ...record.verify.residuals },
      };
    }
    if (record.sanitizedFile === null || record.outputSha256 === null) {
      throw new McpToolError("job_not_ready", "no sanitized output for this job yet");
    }
    const doc = resolveWorkspaceDoc(vaultRoot, record.docRef);
    const ledger = CodeLedger.load(matterLedgerPath(vaultRoot, record.matterId));
    const output = readVaultFile(vaultRoot, record.sanitizedFile);
    // Privacy: the residual scan with the plan's own mask renderings (the
    // submission path books no render pass, so the ledger alone would flag
    // its declared fragments). Utility: the money/date multiset conservation
    // from the independent verify pass. Integrity: skipped, honestly.
    const scan = scanSurfaceResiduals(output, ledger, record.maskRenderings ?? []);
    const invariants = verifyDelivery({ inputText: doc.content, outputText: output, spans: [], ledger }).residuals;
    const privacyPass = scan.ruleResidual === 0 && scan.ledgerSurfaceResidual === 0;
    const utilityPass =
      invariants.moneyInvariantFailures === 0 && invariants.legalDateInvariantFailures === 0;
    return {
      status: privacyPass && utilityPass ? "pass" : "blocked",
      gates: { privacy: privacyPass ? "pass" : "fail", integrity: "skipped_submission_path", utility: utilityPass ? "pass" : "fail" },
      residuals: {
        ruleResidual: scan.ruleResidual,
        ledgerSurfaceResidual: scan.ledgerSurfaceResidual,
        moneyInvariantFailures: invariants.moneyInvariantFailures,
        legalDateInvariantFailures: invariants.legalDateInvariantFailures,
      },
      note: "submission path: the integrity gate rests on the archived review decisions, not on a render-plan re-derivation",
    };
  }

  async function checkDelivery(args: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const jobId = requireString(args, "jobId");
    if(findJobRecord(vaultRoot,jobId).record.mediaKind==='image')await visual.settle(jobId);
    const { record } = findJobRecord(vaultRoot, jobId);
    const check = deliveryCheck(record);
    return {
      jobId: record.jobId,
      round: record.round,
      state: record.state,
      ...check,
      ...(record.sanitizedFile !== null ? { outputSha256: record.outputSha256 } : {}),
    };
  }

  async function receiveSanitizedDocument(args: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const jobId = requireString(args, "jobId");
    if(findJobRecord(vaultRoot,jobId).record.mediaKind==='image'&&(await visual.settle(jobId)).state==='reviewing')throw new McpToolError('job_not_ready');
    const { matterId } = findJobRecord(vaultRoot, jobId);
    return withMatterLock(matterId, async () => {
    // Re-read after acquiring the OS-backed writer lock: another process may
    // have delivered this round between lookup and lock acquisition.
    const { record } = findJobRecord(vaultRoot, jobId);
    if (record.state === "reviewing") throw new McpToolError("job_not_ready", "review in progress");
    if (record.state === "blocked") throw new McpToolError("delivery_blocked", "delivery conditions not met");
    if (record.state === "delivered" || record.receivedRound !== null) {
      // Anti-double-backfill: the result slot is answered once per round;
      // replacing it requires a NEW job identifier.
      throw new McpToolError("job_already_received", `${jobId} round ${record.receivedRound ?? record.round} already received`);
    }
    if (record.sanitizedFile === null) throw new McpToolError("job_not_ready", "no sanitized output");
    const check = deliveryCheck(record);
    if (check.status !== "pass") {
      const failed = Object.entries(check.gates)
        .filter(([, value]) => value === "fail")
        .map(([name]) => name)
        .join(",");
      throw new McpToolError("delivery_blocked", failed.length > 0 ? failed : check.status);
    }
    const binary=record.mediaKind==='image'?visual.binary(record):undefined;
    const text=binary===undefined?readVaultFile(vaultRoot,record.sanitizedFile):undefined;
    const actual = binary===undefined?sha256Hex(text!):createHash('sha256').update(binary).digest('hex');
    if (actual !== record.outputSha256) {
      // The deliverable on disk drifted from its recorded hash — fail closed.
      throw new McpToolError("sanitized_output_mismatch", jobId);
    }
    record.state = "delivered";
    record.receivedRound = record.round;
    appendJobEvent(record, "sanitized_document_received", { round: record.round });
    saveJobRecord(vaultRoot, record);
    return {
      jobId: record.jobId,
      roundId: record.round,
      state: "delivered",
      outputSha256: record.outputSha256,
      document: binary===undefined?{text,sha256:record.outputSha256}:{imageBase64:Buffer.from(binary).toString('base64'),mediaType:'image/png',sha256:record.outputSha256},
      ...(record.counts !== null ? { counts: record.counts } : {}),
      ...(record.byCategory !== null ? { byCategory: record.byCategory } : {}),
      nextActions: record.mediaKind==='image'?[]:nextActionsFor("delivered"),
    };
    });
  }

  async function startRestoration(args: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const jobId = requireString(args, "jobId");
    const { record } = findJobRecord(vaultRoot, jobId);
    if(record.mediaKind==='image')throw new McpToolError('image_pixels_irreversible');
    if (record.restoredFile !== null || record.state === "restored") {
      throw new McpToolError("restore_already_done", jobId);
    }
    if (record.sanitizedFile === null) throw new McpToolError("restore_not_available", "no sanitized output");
    return withMatterLock(record.matterId, async () => {
      const ledger = CodeLedger.load(matterLedgerPath(vaultRoot, record.matterId));
      const sanitized = readVaultFile(vaultRoot, record.sanitizedFile!);
      const result = ledger.restore(sanitized);
      writeJobFile(vaultRoot, record.matterId, jobId, "restored", result.text);
      record.restoredFile = jobFileRelative(record.matterId, jobId, "restored");
      record.restoredCount = result.restored;
      record.leftoverCount = result.leftover.length;
      record.state = "restored";
      appendJobEvent(record, "restoration_done", {
        restored: result.restored,
        leftover: result.leftover.length,
      });
      saveJobRecord(vaultRoot, record);
      // Counts only — the restored content stays inside the vault boundary.
      return {
        jobId,
        round: record.round,
        state: record.state,
        restored: result.restored,
        leftover: result.leftover.length,
        irreversible: [...IRREVERSIBLE_ACTIONS],
        note: "restore responses carry counts only; the restored content stays inside the vault boundary",
        nextActions: nextActionsFor("restored"),
      };
    });
  }

  async function openRestore(args: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const jobId = requireString(args, "jobId");
    const { record } = findJobRecord(vaultRoot, jobId);
    if (record.state !== "restored" || record.restoredFile === null) {
      throw new McpToolError(
        record.sanitizedFile !== null ? "restore_not_complete" : "restore_not_started",
        jobId,
      );
    }
    return {
      jobId,
      round: record.round,
      state: record.state,
      restoredCount: record.restoredCount,
      leftoverCount: record.leftoverCount,
      irreversible: [...IRREVERSIBLE_ACTIONS],
      retrieval: "the restored content stays in the vault; retrieve locally (lca restore --matter <id>, or the vault job record)",
    };
  }

  async function checkRestoreCompletion(args: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const jobId = requireString(args, "jobId");
    const { record } = findJobRecord(vaultRoot, jobId);
    return {
      jobId,
      state: record.state,
      restore: {
        started: record.restoredFile !== null,
        completed: record.state === "restored",
        restoredCount: record.restoredCount,
        leftoverCount: record.leftoverCount,
      },
    };
  }

  async function resumeTask(args: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const jobId = requireString(args, "jobId");
    if(findJobRecord(vaultRoot,jobId).record.mediaKind==='image')return visual.resume(jobId);
    const live = reviews.get(jobId);
    if (live !== undefined) {
      if (settleReview(live)) return jobSummary(live.record);
      // HTTP shutdown closes the session before keep-alive sockets drain.
      // Keep an open panel's decisions; only a cancelled panel takes recovery.
      if (!live.server.isClosed) return { ...jobSummary(live.record), reviewUrl: live.server.url };
      live.server.close(); // persist code-table edits before reopening
      // Keep the old lock while cleanup awaits: another resume must be busy,
      // rather than cleaning this context twice and releasing the new lock.
      reviews.delete(jobId);
      reviewsByMatter.delete(live.record.matterId);
      try {
        await live.server.closed;
        await live.engine.dispose();
      } catch (error) {
        // The held lock prevents a replacement context until cleanup succeeds.
        reviews.set(jobId, live);
        reviewsByMatter.set(live.record.matterId, jobId);
        throw error;
      }
      releaseLock(live.record.matterId);
    }
    const { record, matterId } = findJobRecord(vaultRoot, jobId);
    if (record.state !== "reviewing") return jobSummary(record);
    if (reviewsByMatter.has(matterId)) {
      throw new McpToolError("matter_busy", matterId);
    }
    // Re-open the review: lock, ledger, archive, fresh detection, new panel.
    // The decision archive is write-through, so earlier decisions survive;
    // the whitelist is inherited by design.
    return withMatterLock(matterId, async () => {
      const ledgerPath = matterLedgerPath(vaultRoot, matterId);
      const ledger = CodeLedger.loadOrCreate(ledgerPath, matterId);
      const doc = resolveWorkspaceDoc(vaultRoot, record.docRef);
      if(recoverSignedReview(record,doc))return{...jobSummary(record),recovered:true};
      const engine = newEngine(record.mode, ledger, doc.handle, jobId);
      try {
        const detection = await engine.detectText(doc.content);
        const archive = ReviewArchive.loadOrCreate(reviewEventsPath(vaultRoot, matterId), matterId);
        const session = new ReviewSession({
          text: doc.content,
          detection,
          mode: record.mode,
          ledger,
          archive,
          file: doc.handle,
        });
        const outPath = join(vaultRoot, "matters", matterId, "jobs", `${jobId}.sanitized.txt`);
        legacyReviewAliases(doc.content,detection,ledger);
        const server = await startReviewServer({ session, engine, outPath, ledgerPath, vaultRoot });
        const lockPath = heldLocks.get(matterId);
        if (lockPath === undefined) throw new McpToolError("matter_busy", matterId);
        reviews.set(jobId, { record, ledgerPath, ledger, engine, session, server, lockPath, outPath, docFileName: doc.fileName });
        reviewsByMatter.set(matterId, jobId);
        record.reviewUrl = server.url;
        appendJobEvent(record, "resume_reopened_review", { reviewUrl: server.url });
        saveJobRecord(vaultRoot, record);
        return {
          ...jobSummary(record),
          reviewUrl: server.url,
          resumed: true,
        };
      } catch (error) {
        await engine.dispose().catch(() => {});
        throw error;
      }
    });
  }

  /** Ticket F15: the one-shot image entry. Input = base64 bytes or a
   *  workspace image handle (exactly one); the outer-boundary probe names
   *  unreadable/off-format input before any perception stage; the chain runs
   *  under the matter lock (ledger + correction store mutate); artifacts
   *  (sanitized image + full receipt) park inside the matter record. */
  async function scrubImage(args: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const matterId = requireString(args, "matterId");
    guardMatterId(vaultRoot, matterId);
    const mode = modeOrDefault(args);
    const color = optionalString(args, "color");
    const rawBase64 = args?.["imageBase64"];
    const ref = optionalString(args, "imageRef");
    if (rawBase64 !== undefined && ref !== undefined) {
      throw new McpToolError("bad_argument", "imageBase64 and imageRef are mutually exclusive — pass exactly one");
    }
    let bytes: Uint8Array;
    if (rawBase64 !== undefined) {
      if (typeof rawBase64 !== "string" || rawBase64.length === 0) {
        throw new McpToolError("bad_argument", "imageBase64 must be a non-empty base64 string");
      }
      bytes = new Uint8Array(Buffer.from(rawBase64, "base64"));
      if (bytes.length === 0) throw new McpToolError("image_unreadable", "imageBase64 decodes to zero bytes");
    } else {
      const image = resolveWorkspaceImage(vaultRoot, ref);
      bytes = image.bytes;
    }
    // Outer-boundary probe: one clean named error for undecodable/off-format
    // input, before any perception stage runs (jpg/png = ticket-9 scope).
    const meta = await sharp(bytes).metadata().catch(() => null);
    if (meta === null || meta.width === undefined || meta.height === undefined) {
      throw new McpToolError("image_unreadable", "not a decodable jpg/png image");
    }
    if (meta.format !== "jpeg" && meta.format !== "png") {
      throw new McpToolError("image_unsupported_format", String(meta.format ?? "unknown"));
    }
    if((meta.pages??1)!==1)throw new McpToolError('image_animated_unsupported');
    if(color!==undefined&&color!=='black'&&color!=='#000000')throw new McpToolError('visual_mask_color_unsupported');
    if(reviewsByMatter.has(matterId)||heldLocks.has(matterId))throw new McpToolError('matter_busy');
    return visual.start(matterId,mode,bytes);
  }
  const handlers: Record<string, (args: Record<string, unknown> | undefined) => Promise<Record<string, unknown>>> = {
    pii_get_capabilities: async () => capabilitiesPayload(),
    pii_list_saved_settings: async () => {
      const workspaceCount = scanWorkspace(vaultRoot).length;
      return { schemaVersion: "pii-saved-settings-v1", matters: listMatterRecords(vaultRoot), workspace: { documents: workspaceCount } };
    },
    pii_start_redaction: (args) => startRedaction(args, false),
    pii_scrub_image: (args) => scrubImage(args),
    pii_start_redaction_for_review: (args) => startRedaction(args, true),
    pii_continue_review: (args) => continueReview(args),
    pii_submit_reviewed_document: (args) => submitReviewedDocument(args),
    pii_check_delivery: (args) => checkDelivery(args),
    pii_receive_sanitized_document: (args) => receiveSanitizedDocument(args),
    pii_start_restoration: (args) => startRestoration(args),
    pii_open_restore: (args) => openRestore(args),
    pii_check_restore_completion: (args) => checkRestoreCompletion(args),
    pii_resume_task: (args) => resumeTask(args),
  };

  /** Path hygiene: no absolute vault path ever reaches a response. */
  const scrubPaths = (text: string): string => text.split(vaultRoot).join("<vault>");

  return {
    vaultRoot,
    listTools(): McpToolDef[] {
      return tools.map((tool) => ({ ...tool }));
    },
    async callTool(name: string, args?: Record<string, unknown>): Promise<McpToolResult> {
      let payload: unknown;
      try {
        if (closing) throw new McpToolError("mcp_closing", "mcp_closing");
        const handler = handlers[name];
        if (handler === undefined) throw new McpToolError("tool_not_found", name);
        const pending = handler(args);
        pendingCalls.add(pending);
        try { payload = await pending; }
        finally { pendingCalls.delete(pending); }
      } catch (error) {
        // Public errors expose stable codes; raw exceptions/arguments can contain originals.
        const code = error instanceof McpToolError ? error.code : error instanceof Error && ['review_approval_utility_failed','review_approval_complete_plan_required','vault_path_outside_root','vault_reparsepoint_not_supported'].includes(error.message) ? error.message : "internal_error";
        const named = { code, message: code };
        return {
          content: [{ type: "text", text: JSON.stringify({ error: named }, null, 2) }],
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: scrubPaths(JSON.stringify(payload, null, 2)) }],
      };
    },
    openReviewJobs(): string[] {
      return [...reviews.keys(),...visual.jobs()];
    },
    async close(): Promise<void> {
      // A request may still be creating its review panel when stdin ends.
      closing = true;
      await Promise.allSettled(pendingCalls);
      for (const context of reviews.values()) {
        try {
          if (!context.session.applied) {
            // Session close persists the code table (panel renames survive).
            context.session.saveLedger(context.ledgerPath);
          }
          context.server.close();
          await context.server.closed.catch(() => {});
          await context.engine.dispose().catch(() => {});
        } catch {
          // Close is best-effort; the matter lock release below is the
          // contract that matters for the next process.
        }
      }
      reviews.clear();
      reviewsByMatter.clear();
      await Promise.all(reviewClosures);
      for (const lockPath of heldLocks.values()) releaseMatterLock(lockPath);
      heldLocks.clear();
      try{await visual.close();}catch(error){closeFailures.push(error);}
      if(closeFailures.length)throw closeFailures.shift();
    },
  };
}
