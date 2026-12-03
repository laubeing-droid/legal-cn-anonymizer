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

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { publishNewFileSync } from "../storage.ts";
import { defaultVaultRoot } from "../dist/vault.ts";
import { saveReviewApproval, verifyReviewApproval } from "./approval.ts";
import { assessDelivery, type Engine, type RenderPlan } from "../engine.ts";
import type { Action } from "../modes.ts";
import { PANEL_HTML } from "./panel.ts";
import type { ReviewSession } from "./session.ts";
import { REVIEW_APPLY_SCHEMA } from "./types.ts";

const WRITE_GUARD_HEADER = "x-lca-review";
const MAX_BODY_BYTES = 1_000_000;

// HTTP errors may contain submitted values or parser excerpts. Expose only
// these stable codes; the local panel receives the original through state.
function publicReviewError(error:unknown):string {
 const code=error instanceof Error?error.message.split(':',1)[0]!:'';
 return new Set(['review_unknown_op','review_bad_action','review_unknown_type','review_bad_span_index','review_bad_patch_range','review_unknown_group','review_confirmation_required','review_applied','review_already_exempt','review_not_exempt','review_already_dropped','review_undo_empty','review_redo_empty','review_apply_busy','review_already_applied','review_session_closed','review_body_too_large','review_semantic_findings_require_resolution','delivery_blocked']).has(code)?code:'review_request_failed';
}

export interface ReviewServerOptions {
  inputBytes?: Uint8Array;
  renderDocument?: (plan:RenderPlan)=>Promise<{bytes:Uint8Array;writeback:unknown}>;
  vaultRoot?: string;
  session: ReviewSession;
  engine: Engine;
  /** Where the sanitized output is written at apply. */
  outPath: string;
  /** Matter code-table path (saved at apply and at session close). */
  ledgerPath?: string;
  port?: number;
  host?: string;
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
  index?: unknown;
  action?: unknown;
  start?: unknown;
  end?: unknown;
  type?: unknown;
  code?: unknown;
  display?: unknown;
  /** Ticket 29 confirm_group: the entity identity (writing + role). */
  surface?: unknown;
  role?: unknown;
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
  const host = options.host ?? "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("review_loopback_required");
  const { session, engine } = options;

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
      case "exempt":
        session.exempt(Number(body.index));
        return;
      case "unexempt":
        session.unexempt(Number(body.index));
        return;
      case "drop":
        session.drop(Number(body.index));
        return;
      case "annotate":
        session.annotate(Number(body.index), String(body.action) as Action);
        return;
      case "patch_add":
        session.patchAdd({
          start: Number(body.start),
          end: Number(body.end),
          type: String(body.type),
          action: String(body.action) as Action,
        });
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
  const apply = async (): Promise<unknown> => {
    if (applying) throw new Error("review_apply_busy");
    if (session.applied) throw new Error("review_already_applied");
    session.assertReviewComplete();
    applying = true;
    try {
    const plan = session.buildPlan();
    const result = await engine.scrubText(session.text, { plan });
    const delivery = assessDelivery(result.receipt);
    if (delivery.status === "blocked") throw new Error(`delivery_blocked: ${delivery.reasons.join(",")}`);
    if ((result.receipt.verify.semantic?.residualCount ?? 0) > 0) throw new Error("review_semantic_findings_require_resolution");
    const vaultRoot = options.vaultRoot ?? defaultVaultRoot();
    const document = await options.renderDocument?.(plan);
    if (sessionClosed) throw new Error("review_session_closed");
    const approvalInput = options.inputBytes ?? session.text;
    const approvalOutput = document?.bytes ?? result.text;
    if (options.ledgerPath !== undefined) session.saveLedger(options.ledgerPath);
    saveReviewApproval(vaultRoot, approvalInput, approvalOutput, plan, session.matterId, result.receipt.verify);
    verifyReviewApproval(vaultRoot, approvalInput, approvalOutput, plan, session.matterId);
    publishNewFileSync(options.outPath, approvalOutput);
    session.markApplied(result.receipt.counts, options.outPath);
    return {
      schemaVersion: REVIEW_APPLY_SCHEMA,
      counts: result.receipt.counts,
      ledger: result.receipt.ledger,
      ner: result.receipt.ner,
      verify: result.receipt.verify,
      output: options.outPath,
      text: result.text,
      ...(document ? { writeback: document.writeback } : {}),
      reviewState: { applied: session.applied, eventCount: session.snapshot().eventCount, events: session.snapshot().events },
    };
    } finally { applying = false; }
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestHost = req.headers.host ?? "";
    const name = new URL(`http://${requestHost}`).hostname;
    if (!["127.0.0.1", "localhost", "[::1]"].includes(name) || (req.headers.origin !== undefined && req.headers.origin !== `http://${requestHost}`)) {
      sendJson(res, 403, { error: "review_origin_rejected" });
      return;
    }
    const url = req.url ?? "/";
    if (req.method === "GET" && (url === "/" || url === "/index.html")) {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(PANEL_HTML);
      return;
    }
    if (req.method === "GET" && url === "/api/state") {
      sendJson(res, 200, session.snapshot());
      return;
    }
    if (req.method === "POST" && (url === "/api/decision" || url === "/api/apply" || url === "/api/shutdown")) {
      if (req.headers[WRITE_GUARD_HEADER] !== "1") {
        sendJson(res, 403, { error: "review_write_origin_guard" });
        return;
      }
      if (url === "/api/shutdown") {
        if (applying) { sendJson(res, 422, { error: "review_apply_busy" }); return; }
        sessionClosed = true;
        sendJson(res, 200, { ok: true });
        server.close();
        return;
      }
      try {
        const body = JSON.parse(await readBody(req)) as DecodedBody;
        if (url === "/api/apply") {
          sendJson(res, 200, await apply());
        } else {
          if (applying) throw new Error("review_apply_busy");
          dispatchDecision(body);
          sendJson(res, 200, session.snapshot());
        }
      } catch (error) {
        // Decision/apply failures are named, not silent (fail-closed seam).
        sendJson(res, 422, {
          error: publicReviewError(error),
        });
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
