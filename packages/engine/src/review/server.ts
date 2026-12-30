// Local review server (ticket 6): binds 127.0.0.1 only, serves the review
// panel and a same-origin JSON API. The review loop is the human step of the
// pipeline — the original text and the mapping stay inside the anonymizer
// process (the vault directory is the containment boundary); only the
// sanitized output is written out, to the caller-chosen path.
//
// Write-origin guard (the reference local-UI hardening, generically rebuilt):
// every mutating POST must carry the x-lca-review header. Browsers cannot
// attach custom headers cross-origin without a CORS preflight, and this
// server never answers one — so a third-party page open in the same browser
// cannot drive decisions. No CORS headers are sent anywhere.

import { textDraft } from "./text-draft.ts";
import { randomUUID } from "node:crypto";
import { reviewColumns } from "./phone-column.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { publishNewFileSync } from "../storage.ts";
import { defaultVaultRoot } from "../dist/vault.ts";
import { saveReviewApproval, verifyReviewApproval } from "./approval.ts";
import { assessDelivery, type Engine, type ReceiptSpan, type RenderPlan } from "../engine.ts";
import type { Action } from "../modes.ts";
import type { ImageMaskBox } from "../writeback/image.ts";
import { renderMask } from "../writeback/text.ts";
import { PANEL_HTML } from "./panel.ts";
import type { ReviewSession, ReviewSnapshot } from "./session.ts";
import type { DocxImageReview } from "./docx-images.ts";
import { REVIEW_APPLY_SCHEMA } from "./types.ts";

const WRITE_GUARD_HEADER = "x-lca-review";
const MAX_BODY_BYTES = 1_000_000;

// HTTP errors may contain submitted values or parser excerpts. Expose only
// these stable codes; the local panel receives the original through state.
// 票32: the embedded-image flow reuses the visual track's codes verbatim.
function publicReviewError(error:unknown):string {
 const code=error instanceof Error?error.message.split(':',1)[0]!:'';
 // 票36: review_patch_overlap joins the named set — the overlapping-patch
 // refusal is a named, human-actionable interception (票30 contract), it was
 // the one patch error falling back to review_request_failed.
 return new Set(['xlsx_sheet_name_sensitive_review_required','xlsx_chart_review_required','review_xlsx_required_term_remaining','review_package_required_term_remaining','review_adjust_invalid','review_phone_range_invalid','review_revision_stale','review_unknown_op','review_bad_action','review_unknown_type','review_bad_span_index','review_bad_patch_range','review_patch_overlap','review_unknown_group','review_confirmation_required','review_applied','review_already_exempt','review_not_exempt','review_already_dropped','review_undo_empty','review_redo_empty','review_apply_busy','review_already_applied','review_session_closed','review_body_too_large','review_semantic_findings_require_resolution','delivery_blocked','review_cross_part_span','review_document_parser_drift','review_document_part_verification_failed','review_document_writeback_failed','visual_page_invalid','visual_revision_stale','visual_preview_stale','visual_actual_preview_required','visual_box_invalid','visual_box_missing','visual_operation_invalid','visual_all_pages_must_be_confirmed','visual_perception_models_required','visual_perception_residual_requires_review','visual_ocr_legal_facts_changed','visual_pixel_dimensions_changed','visual_perception_already_ready','docx_image_review_empty','docx_image_encode_unsupported','docx_image_part_undecodable']).has(code)?code:'review_request_failed';
}

// 票30 (拦截必须带可操作明细，文本半): the structured interception detail.
// Counts, gate names and frame indices/offsets ONLY — never a surface (the
// map itself lives in the vault; these numbers tell the reviewer what to do
// and where to look, nothing else).
interface GateBlockDetail {
  reasons: string[];
  gates: Record<string, string>;
  residuals: Record<string, number | boolean>;
  candidates: ReadonlyArray<{ start: number; end: number; index?: number }>;
}

class GateBlock extends Error {
  readonly detail: GateBlockDetail;
  constructor(code: string, detail: GateBlockDetail) {
    super(code);
    this.detail = detail;
  }
}

// 票30: map output-text residual positions back to reviewed-original offsets
// (the panel navigates the reviewed original). An intact occurrence sits in a
// passthrough or keep segment; a position inside a replacement segment has no
// original location and is dropped from candidates (it stays counted in
// residuals regardless — the gate verdict is unaffected).
function mapResidualCandidates(text: string, receiptSpans: readonly ReceiptSpan[], positions: readonly { start: number; end: number }[]): { start: number; end: number }[] {
  const sorted = [...receiptSpans].sort((a, b) => a.start - b.start);
  const locate = (outPos: number): number => {
    let outIdx = 0;
    let cursor = 0;
    for (const span of sorted) {
      const gap = span.start - cursor;
      if (outPos < outIdx + gap) return cursor + (outPos - outIdx);
      outIdx += gap;
      const surface = text.slice(span.start, span.end);
      const replacementLength = span.action === "code"
        ? (span.code ?? "").length
        : span.action === "keep"
          ? surface.length
          : renderMask(span.action, span.type, surface).length;
      if (outPos < outIdx + replacementLength) return -1;
      outIdx += replacementLength;
      cursor = span.end;
    }
    return cursor + (outPos - outIdx);
  };
  const out: { start: number; end: number }[] = [];
  for (const pos of positions) {
    const start = locate(pos.start);
    const end = locate(pos.end - 1);
    if (start >= 0 && end >= 0) out.push({ start, end: end + 1 });
  }
  return out.sort((a, b) => a.start - b.start);
}

export interface ReviewServerOptions {
  inputBytes?: Uint8Array;
  renderDocument?: (plan:RenderPlan)=>Promise<{bytes:Uint8Array;writeback:unknown;imagePlan?:unknown}>;
  /** 票32: embedded-image review for image-bearing docx (absent = text-only). */
  images?: DocxImageReview;
  /** 票46: locator-heading ranges of the panel text (program text). The
   *  apply-time delivery check must not read them as document content. */
  nonContent?: readonly { start: number; end: number }[];
  vaultRoot?: string;
  session: ReviewSession;
  engine: Engine;
  /** Where the sanitized output is written at apply. */
  outPath: string;
  /** Matter code-table path (saved at apply and at session close). */
  ledgerPath?: string;
  port?: number;
  host?: string;
  studioOrigin?: string;
}

export interface ReviewServerHandle {
  url: string;
  port: number;
  readonly isClosed: boolean;
  close(): void;
  /** Resolves once the server is fully closed (CLI waits on it). */
  closed: Promise<void>;
}

interface DecodedBody {
  op?: string;
  accepted?: boolean;
  count?: number;
  sheet?:number;
  column?:string;
  from?:number;
  to?:number;
  previewId?:string;
  compact?:boolean;
  index?: unknown;
  indices?: number[];
  revisionId?: number;
  action?: unknown;
  start?: unknown;
  end?: unknown;
  type?: unknown;
  code?: unknown;
  display?: unknown;
  /** Ticket 29 confirm_group: the entity identity (writing + role). */
  surface?: unknown;
  role?: unknown;
  /** 票32 embedded-image decisions target `image` (index) + `revision`. */
  image?: unknown;
  revision?: unknown;
  id?: unknown;
  box?: unknown;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error("review_body_too_large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function startReviewServer(options: ReviewServerOptions): Promise<ReviewServerHandle> {
  const studio=options.studioOrigin;
  if (studio!==undefined && (!/^http:\/\/127\.0\.0\.1:\d+$/.test(studio)||!process.env.LCA_STUDIO_TOKEN)) throw new Error("studio_origin");
  const host = options.host ?? "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("review_loopback_required");
  const { session, engine } = options;
  const draft = studio && process.send ? textDraft(options.vaultRoot ?? defaultVaultRoot(),
    process.env.LCA_STUDIO_EDITION, session, options.nonContent, options.images) : undefined;
  const columns=options.inputBytes&&options.renderDocument&&options.nonContent?
    reviewColumns(session.text,options.nonContent):[];
  const narrative = !options.renderDocument || /\.docx?$/i.test(options.outPath);
  const columnChoices=columns.map(({cells,...value})=>value);
  let pendingColumn:{id:string;fact:boolean;commit:()=>void}|undefined;

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      sendJson(res, 500, {
        error: publicReviewError(error),
      });
    });
  });

  const dispatchDecision = (body: DecodedBody): void => {
    switch (body.op) {
      case "confirm":
        session.confirm(Number(body.index));
        return;
      case "confirm_group":
        // Ticket 29 (按实体确认): one request, one archived confirm event per
        // active span of the entity group (writing + role).
        session.confirmGroup(String(body.surface), body.role === null || body.role === undefined ? null : String(body.role));
        return;
      case "confirm_facts":
        if (!narrative || body.revisionId === undefined || !body.previewId) throw Error("review_revision_stale");
        session.confirmFacts(body.previewId);
        return;
      case "exempt":
        session.exempt(Number(body.index));
        return;
      case "unexempt":
        session.unexempt(Number(body.index));
        return;
      case "adjust":
        if (body.accepted !== true || body.revisionId === undefined || typeof body.index !== "number" ||
            typeof body.start !== "number" || typeof body.end !== "number") throw Error("review_adjust_invalid");
        session.adjust(body.index, body.start, body.end, options.nonContent);
        return;
      case "drop":
        session.drop(Number(body.index));
        return;
      case "annotate_many":
        session.annotateMany(body.indices ?? [], String(body.action) as Action);
        return;
      case "annotate":
        session.annotate(Number(body.index), String(body.action) as Action);
        return;
      case "patch_all":
      case "patch_add":
        if (options.nonContent?.some(h=>Number(body.start)<h.end && Number(body.end)>h.start)) {
          throw new Error("review_bad_patch_range");
        }
        session.patchAdd({
          start: Number(body.start),
          end: Number(body.end),
          type: String(body.type),
          action: String(body.action) as Action,
        }, body.op === "patch_all" ? { headings: options.nonContent, count: Number(body.count) } : undefined);
        return;
      case "rename_code":
        session.renameCode(String(body.code), String(body.display));
        return;
      case "undo":
        session.undo();
        return;
      case "redo":
        session.redo();
        return;
      default:
        throw new Error(`review_unknown_op: ${String(body.op)}`);
    }
  };

  let applying = false;
  let sessionClosed = false;
  // 票32: the panel state carries the embedded-image section when the
  // document has one (reviewed-original text state is unchanged).
  // 票36: the sign dialog names the output location before apply — the same
  // loopback-only value the apply receipt already carried.
  const stateView = (): ReviewSnapshot & {
    images?: ReturnType<DocxImageReview["snapshot"]>["images"];
    outPath: string;
    factPages?: number[][];
    headings?: ReviewServerOptions["nonContent"];
  } => {
    const snapshot = session.snapshot();
    return {
      ...snapshot,
      ...(narrative ? {factPages: session.factPages(snapshot.spans)} : {}),
      ...(draft?.note ? { draftNote: draft.note } : {}),
      outPath: options.outPath,
      headings: options.nonContent,
      ...(columns.length?{reviewColumns:columnChoices}:{}),
      ...(options.images === undefined ? {} : { images: options.images.snapshot().images }),
    };
  };
  const apply = async (): Promise<unknown> => {
    if (applying) throw new Error("review_apply_busy");
    if (session.applied) throw new Error("review_already_applied");
    // 票30: review_confirmation_required carries the unconfirmed frame list
    // (indices + offsets, no surfaces); the gate contract itself is unchanged.
    const pendingFrames = session.pendingConfirmationFrames();
    if (pendingFrames.length > 0) {
      throw new GateBlock("review_confirmation_required", {
        reasons: ["review_confirmation_required"],
        gates: {},
        residuals: {},
        candidates: pendingFrames,
      });
    }
    // 票32: untouched images need an explicit confirmation too (repo rule 13);
    // the named error surfaces before the heavy render pass.
    options.images?.assertAllConfirmed();
    applying = true;
    try {
    const built = session.buildPlan();
    // 票46: a ledger writing or rule hit inside a locator heading is program
    // text, not content — the headings join the reviewed ranges for the check.
    const plan = options.nonContent === undefined ? built : { ...built, exemptions: [...(built.exemptions ?? []), ...options.nonContent] };
    const result = await engine.scrubText(session.text, { plan });
    const delivery = assessDelivery(result.receipt);
    if (delivery.status === "blocked") {
      const verify = result.receipt.verify;
      throw new GateBlock("delivery_blocked", {
        reasons: delivery.reasons,
        gates: { ...verify.gates },
        residuals: {
          ruleResidual: verify.residuals.ruleResidual,
          ledgerSurfaceResidual: verify.residuals.ledgerSurfaceResidual,
          whitelistResidual: verify.residuals.whitelistResidual,
          renderDrift: verify.residuals.renderDrift,
          moneyInvariantFailures: verify.residuals.moneyInvariantFailures,
          legalDateInvariantFailures: verify.residuals.legalDateInvariantFailures,
        },
        candidates: mapResidualCandidates(session.text, result.receipt.spans, verify.residuals.ledgerSurfaceResidualSpans),
      });
    }
    if ((result.receipt.verify.semantic?.residualCount ?? 0) > 0) {
      throw new GateBlock("review_semantic_findings_require_resolution", {
        reasons: ["review_semantic_findings_require_resolution"],
        gates: { ...result.receipt.verify.gates },
        residuals: { semanticResidualCount: result.receipt.verify.semantic?.residualCount ?? 0 },
        candidates: [],
      });
    }
    const vaultRoot = options.vaultRoot ?? defaultVaultRoot();
    const document = await options.renderDocument?.(plan);
    if (sessionClosed) throw new Error("review_session_closed");
    // 票32: the signed receipt also covers the embedded-image decisions.
    const approvalPlan = document?.imagePlan !== undefined ? { ...plan, imagePlan: document.imagePlan } : plan;
    const approvalInput = options.inputBytes ?? session.text;
    const approvalOutput = document?.bytes ?? result.text;
    const ledgerSha256 = options.ledgerPath === undefined ? undefined : session.saveLedger(options.ledgerPath);
    // Each Studio job owns one immutable table. CLI/MCP matters can span
    // multiple documents and their tables legitimately evolve over time.
    const signedPlan = studio ? { ...approvalPlan, ledgerSha256 } : approvalPlan;
    saveReviewApproval(vaultRoot, approvalInput, approvalOutput, signedPlan, session.matterId, result.receipt.verify);
    verifyReviewApproval(vaultRoot, approvalInput, approvalOutput, signedPlan, session.matterId);
    publishNewFileSync(options.outPath, approvalOutput);
    session.markApplied(result.receipt.counts, options.outPath);
    const {eventCount,events}=session.snapshot();
    return {
      schemaVersion: REVIEW_APPLY_SCHEMA,
      counts: result.receipt.counts,
      ledger: result.receipt.ledger,
      ner: result.receipt.ner,
      verify: result.receipt.verify,
      output: options.outPath,
      text: result.text,
      ...(document ? { writeback: document.writeback } : {}),
      ...(document?.imagePlan !== undefined ? { imagePlan: document.imagePlan } : {}),
      reviewState: { applied: session.applied, eventCount, events },
    };
    } finally { applying = false; }
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestHost = req.headers.host ?? "";
    const name = requestHost.replace(/:\d+$/, "");
    if (req.headers["sec-fetch-site"] === "cross-site" || !["127.0.0.1", "localhost", "[::1]"].includes(name) || (req.headers.origin !== undefined && req.headers.origin !== `http://${requestHost}`)) {
      sendJson(res, 403, { error: "review_origin_rejected" });
      return;
    }
    const url = req.url ?? "/";
    if (req.method === "GET" && (url === "/" || url === "/index.html")) {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "referrer-policy":"no-referrer",
        "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob: 'self'; base-uri 'none'; frame-ancestors " + (studio ?? "'none'"),
        "cache-control": "no-store",
      });
      res.end(PANEL_HTML);
      return;
    }
    if (studio && req.headers["x-lca-token"]!==process.env.LCA_STUDIO_TOKEN) {
      sendJson(res,403,{error:"review_origin_rejected"});
      return;
    }
    if (req.method === "GET" && url === "/api/state") {
      sendJson(res, 200, stateView());
      return;
    }
    // 票32: embedded-image originals and actual mask previews (PNG bytes).
    if (req.method === "GET" && (url === "/api/image" || url.startsWith("/api/image?"))) {
      if (options.images === undefined) { sendJson(res, 404, { error: "review_not_found" }); return; }
      const query = new URL(url, "http://127.0.0.1").searchParams;
      try {
        const bytes = query.get("view") === "original"
          ? await options.images.original(Number(query.get("image")))
          : (await options.images.preview(Number(query.get("image")), Number(query.get("revision")))).image;
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        res.end(bytes);
      } catch (error) {
        sendJson(res, 422, { error: publicReviewError(error) });
      }
      return;
    }
    if (req.method === "POST" && (url === "/api/decision" || url === "/api/apply" || url === "/api/shutdown")) {
      if (req.headers[WRITE_GUARD_HEADER] !== "1") {
        sendJson(res, 403, { error: "review_write_origin_guard" });
        return;
      }
      if (url === "/api/shutdown") {
        // 票36 (处理中可停止): a stop during the apply window closes the
        // session NOW; the in-flight apply fails closed at the pre-publish
        // seam below — named review_session_closed, nothing approved,
        // nothing published, nothing marked applied (decisions stay
        // archived). The response says whether an apply was still running.
        sessionClosed = true;
        sendJson(res, 200, applying ? { ok: true, stopping: true } : { ok: true });
        server.close();
        return;
      }
      try {
        const body = JSON.parse(await readBody(req)) as DecodedBody;
        if (sessionClosed) throw new Error("review_session_closed");
        if (body.revisionId !== undefined && body.revisionId !== session.archiveRevision()) {
          sendJson(res,409,{error:"review_revision_stale"});
          return;
        }
        if (url === "/api/apply") {
          const receipt = await apply();
          // In Studio the process owns exactly one job. Stop accepting
          // requests after publication, but let this HTTP response drain.
          // The parent independently verifies the output on child exit.
          if (studio && process.send) {
            res.shouldKeepAlive = false;
            server.close();
          }
          sendJson(res, 200, receipt);
        } else if (body.image !== undefined) {
          // 票32: embedded-image decision ops (confirm/add/remove/restore),
          // revision-gated exactly like the visual track.
          if (options.images === undefined) throw new Error("review_unknown_op");
          if (applying) throw new Error("review_apply_busy");
          if (session.applied) throw new Error("review_applied");
          const decision: { op: string; image: number; revision: number; id?: number; box?: ImageMaskBox } = {
            op: String(body.op),
            image: Number(body.image),
            revision: Number(body.revision),
          };
          if (body.id !== undefined) decision.id = Number(body.id);
          if (body.box !== undefined && body.box !== null && typeof body.box === "object") decision.box = body.box as ImageMaskBox;
          options.images.decision(decision);
          if (decision.op !== "confirm") draft?.save();
          sendJson(res, 200, stateView());
        } else {
          if (applying) throw new Error("review_apply_busy");
          if(body.op==='preview_phone_column'||body.op==='preview_fact_column'){
            const fact=body.op==='preview_fact_column';
            pendingColumn=undefined;
            const column=columns.find(c=>c.sheet===body.sheet&&c.column===body.column);
            if(!column||body.type!==column.type||body.revisionId===undefined||
              fact!==(column.type!=='phone')||
              (body.action!=='keep'&&body.action!=='code'&&body.action!=='fullMask'))throw Error('review_phone_range_invalid');
            const {summary,commit}=session.previewColumn(column,body.from!,body.to!,body.action);
            const id=randomUUID();
            if(summary.selected.length)pendingColumn={id,fact,commit};
            sendJson(res,200,{...summary,previewId:id});
            return;
          }
          if(body.op==='confirm_phone_column'||body.op==='confirm_fact_column'){
            if(body.revisionId===undefined||!pendingColumn||body.previewId!==pendingColumn.id||
               pendingColumn.fact!==(body.op==='confirm_fact_column'))
              throw Error('review_phone_range_invalid');
            const accept=pendingColumn.commit;
            pendingColumn=undefined;
            accept();
          }else{
            pendingColumn=undefined;
            dispatchDecision(body);
          }
          if (!["confirm", "confirm_group", "confirm_facts", "rename_code"].includes(body.op ?? "")) draft?.save();
          if(body.compact===true&&body.revisionId!==undefined&&
             ['confirm_group','confirm','confirm_facts','confirm_phone_column','confirm_fact_column'].includes(body.op??'')){
            sendJson(res,200,{...session.confirmationDelta(body.revisionId), draftNote:draft?.note});
            return;
          }
          sendJson(res, 200, stateView());
        }
      } catch (error) {
        // Decision/apply failures are named, not silent (fail-closed seam).
        // 票30: interception errors ride with their structured detail —
        // reasons, gate names, residual counts and frame indices/offsets
        // only; the surface never leaves the vault boundary.
        const detail = (error as { detail?: GateBlockDetail }).detail;
        sendJson(res, 422, detail
          ? { error: publicReviewError(error), reasons: detail.reasons, gates: detail.gates, residuals: detail.residuals, candidates: detail.candidates }
          : { error: publicReviewError(error) });
      }
      return;
    }
    sendJson(res, 404, { error: "review_not_found" });
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("review_server_address");
  }
  const closed = new Promise<void>((resolve) => {
    server.once("close", () => resolve());
  });
  const close = () => {
    sessionClosed = true;
    // Session close persists the code table so panel code edits survive even
    // without an apply (the decision archive is write-through already).
    if (options.ledgerPath !== undefined) session.saveLedger(options.ledgerPath);
    server.close();
    // A keep-alive panel connection must not hold the close (and the caller's
    // shutdown) open — drop attached sockets unconditionally.
    server.closeAllConnections();
  };
  return { url: `http://${host}:${address.port}`, port: address.port, get isClosed() { return sessionClosed; }, close, closed };
}
