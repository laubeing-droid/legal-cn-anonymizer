// MCP stdio protocol (ticket 21): JSON-RPC 2.0 over stdio, one message per
// line, no embedded newlines (the MCP stdio transport framing). The surface
// is deliberately minimal — initialize / tools/list / tools/call / ping —
// hand-rolled so the privacy face carries no extra dependency chain; the
// tool set is fully de-branded (pii_*) and identical over any MCP client.

import type { Readable, Writable } from "node:stream";
import { VERSION } from "../index.ts";
import type { McpCore } from "./tools.ts";

export const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"] as const;
export const LATEST_PROTOCOL_VERSION = "2025-06-18";

export const SERVER_INSTRUCTIONS =
  "Task targets are CATEGORIES only: never send party names, document names, file paths, " +
  "document content or chat titles. Errors are named, never silent degradation. Restore " +
  "answers carry counts only; masked classes are not restorable. Jobs on one matter share " +
  "one restorable project mapping (derived reports reuse the original pseudonym table). " +
  "Every backfill is round-scoped (jobId + roundId) with a submission hash check; a result " +
  "slot is replaced only through a new job identifier.";

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function resultMessage(id: unknown, result: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result });
}

function errorMessage(id: unknown, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

/** Version negotiation: echo the client's version when we support it, else
 *  answer with our latest (the MCP handshake contract). */
export function negotiateProtocolVersion(requested: unknown): string {
  if (typeof requested === "string" && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return LATEST_PROTOCOL_VERSION;
}

/** Handle one protocol line. Returns the response line, or null for
 *  notifications / blank lines. */
export async function handleProtocolMessage(core: McpCore, raw: string): Promise<string | null> {
  const line = raw.trim();
  if (line.length === 0) return null;
  let message: JsonRpcMessage;
  try {
    message = JSON.parse(line) as JsonRpcMessage;
  } catch {
    return errorMessage(null, -32700, "parse_error: not JSON");
  }
  if (typeof message !== "object" || message === null || typeof message.method !== "string") {
    return errorMessage(message?.id ?? null, -32600, "invalid_request: missing method");
  }
  const method = message.method;

  if (method.startsWith("notifications/")) {
    return null; // notifications never answer
  }

  switch (method) {
    case "initialize": {
      const params = (message.params ?? {}) as { protocolVersion?: unknown };
      return resultMessage(message.id, {
        protocolVersion: negotiateProtocolVersion(params.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "legal-cn-anonymizer", version: VERSION },
        instructions: SERVER_INSTRUCTIONS,
      });
    }
    case "ping":
      return resultMessage(message.id, {});
    case "tools/list":
      return resultMessage(message.id, {
        tools: core.listTools().map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      });
    case "tools/call": {
      const params = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
      if (typeof params.name !== "string") {
        return errorMessage(message.id, -32602, "invalid_params: tools/call requires a tool name");
      }
      const known = core.listTools().some((candidate) => candidate.name === params.name);
      if (!known) {
        // Unknown tool: a named protocol error, never an empty success.
        return errorMessage(message.id, -32602, `invalid_params: unknown_tool ${params.name}`);
      }
      const args =
        params.arguments !== undefined && typeof params.arguments === "object" && params.arguments !== null
          ? (params.arguments as Record<string, unknown>)
          : undefined;
      try {
        const result = await core.callTool(params.name, args);
        return resultMessage(message.id, result);
      } catch (error) {
        // The core turns tool failures into named results; this is the
        // last-resort net for a dispatcher-level fault.
        return errorMessage(
          message.id,
          -32603,
          `internal_error: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    default:
      return errorMessage(message.id, -32601, `method_not_found: ${method}`);
  }
}

/** Serve the core over a stdio-like pair: newline-delimited JSON-RPC in,
 *  newline-delimited responses out, written with back-pressure (each write
 *  is acknowledged before the next). Resolves after the input closes and the
 *  core is shut down (panels closed, engines disposed, locks released). */
export async function serveStdio(core: McpCore, input: Readable, output: Writable): Promise<void> {
  const { createInterface } = await import("node:readline");
  const reader = createInterface({ input, crlfDelay: Infinity });
  const write = (chunk: string): Promise<void> =>
    new Promise<void>((resolve) => output.write(chunk, "utf8", () => resolve()));
  for await (const line of reader) {
    const response = await handleProtocolMessage(core, line);
    if (response !== null) await write(`${response}\n`);
  }
  await core.close();
}
