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
import { writeFileSync } from "node:fs";
import { assessDelivery, type Engine } from "../engine.ts";
import type { Action } from "../modes.ts";
import { PANEL_HTML } from "./panel.ts";
import type { ReviewSession } from "./session.ts";
import { REVIEW_APPLY_SCHEMA } from "./types.ts";

const WRITE_GUARD_HEADER = "x-lca-review";
const MAX_BODY_BYTES = 1_000_000;

export interface ReviewServerOptions {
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
  const { session, engine } = options;

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      sendJson(res, 500, {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });

  const dispatchDecision = (body: DecodedBody): void => {
    switch (body.op) {
      case "confirm":
        session.confirm(Number(body.index));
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

  const apply = async (): Promise<unknown> => {
    if (session.applied) throw new Error("review_already_applied");
    const plan = session.buildPlan();
    const result = await engine.scrubText(session.text, { plan });
    const delivery = assessDelivery(result.receipt);
    if (delivery.status !== "ready") throw new Error(`delivery_${delivery.status}: ${delivery.reasons.join(",")}`);
    session.markApplied(result.receipt.counts, options.outPath);
    if (options.ledgerPath !== undefined) session.saveLedger(options.ledgerPath);
    writeFileSync(options.outPath, result.text, "utf8");
    return {
      schemaVersion: REVIEW_APPLY_SCHEMA,
      counts: result.receipt.counts,
      ledger: result.receipt.ledger,
      ner: result.receipt.ner,
      verify: result.receipt.verify,
      output: options.outPath,
      text: result.text,
    };
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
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
        sendJson(res, 200, { ok: true });
        server.close();
        return;
      }
      const body = JSON.parse(await readBody(req)) as DecodedBody;
      try {
        if (url === "/api/apply") {
          sendJson(res, 200, await apply());
        } else {
          dispatchDecision(body);
          sendJson(res, 200, session.snapshot());
        }
      } catch (error) {
        // Decision/apply failures are named, not silent (fail-closed seam).
        sendJson(res, 422, {
          error: error instanceof Error ? error.message : String(error),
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
    // Session close persists the code table so panel code edits survive even
    // without an apply (the decision archive is write-through already).
    if (options.ledgerPath !== undefined) session.saveLedger(options.ledgerPath);
    server.close();
    // A keep-alive panel connection must not hold the close (and the caller's
    // shutdown) open — drop attached sockets unconditionally.
    server.closeAllConnections();
  };
  return { url: `http://${host}:${address.port}`, port: address.port, close, closed };
}
