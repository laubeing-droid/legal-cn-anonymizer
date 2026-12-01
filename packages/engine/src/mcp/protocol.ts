// MCP stdio protocol (ticket 21 surface, ticket F14 wire): the wire layer is
// the official @modelcontextprotocol/sdk — Server + StdioServerTransport. The
// tool face (13 pii_* tools) and the privacy discipline live in tools.ts
// untouched; this file is the single protocol point bridging initialize /
// tools/list / tools/call onto McpCore with the same names, schemas, result
// envelopes and named errors as before. Version negotiation, notifications,
// ping and newline-delimited framing are owned by the SDK Protocol base, so
// any MCP client — official or third-party — interoperates over this wire.

import type { Readable, Writable } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { VERSION } from "../identity.ts";
import type { McpCore } from "./tools.ts";

export const SERVER_INSTRUCTIONS =
  "Task targets are CATEGORIES only: never send party names, document names, file paths, " +
  "document content or chat titles. Errors are named, never silent degradation. Restore " +
  "answers carry counts only; masked classes are not restorable. Jobs on one matter share " +
  "one restorable project mapping (derived reports reuse the original pseudonym table). " +
  "Every backfill is round-scoped (jobId + roundId) with a submission hash check; a result " +
  "slot is replaced only through a new job identifier.";

/** The stdio MCP server: the official SDK Server wired onto the core. The
 *  initialize answer carries the same serverInfo, capabilities (tools, no
 *  list changes) and privacy instructions as the original face. */
export function createProtocolServer(core: McpCore): Server {
  const server = new Server(
    { name: "legal-cn-anonymizer", version: VERSION },
    {
      capabilities: { tools: { listChanged: false } },
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: core.listTools().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const { name } = request.params;
    const known = core.listTools().some((candidate) => candidate.name === name);
    if (!known) {
      // Unknown tool: a named protocol error, never an empty success.
      throw new McpError(ErrorCode.InvalidParams, "invalid_params: unknown_tool");
    }
    const args =
      request.params.arguments !== undefined &&
      typeof request.params.arguments === "object" &&
      request.params.arguments !== null
        ? (request.params.arguments as Record<string, unknown>)
        : undefined;
    try {
      // Same envelope as the original face: content blocks + isError, handed
      // to the SDK as its own CallToolResult shape (validated by the SDK).
      const result = await core.callTool(name, args);
      return {
        content: result.content,
        ...(result.isError !== undefined && { isError: result.isError }),
      };
    } catch {
      // The core turns tool failures into named results; this is the
      // last-resort net for a dispatcher-level fault.
      throw new McpError(
        ErrorCode.InternalError,
        "internal_error",
      );
    }
  });

  return server;
}

/** Serve the core over stdio through the official SDK transport: newline
 *  delimited JSON-RPC in/out with back-pressure-aware writes. Resolves after
 *  the input closes and the core is shut down (panels closed, engines
 *  disposed, locks released) — the same lifetime contract as the original
 *  entry. Protocol-level faults surface on stderr; stdout stays protocol-only. */
export async function serveStdio(
  core: McpCore,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): Promise<void> {
  const server = createProtocolServer(core);
  server.onerror = () => { process.stderr.write("mcp_protocol_error\n"); };
  const transport = new StdioServerTransport(input, output);
  const ended = Promise.withResolvers<void>();
  input.once("end", ended.resolve);
  input.once("close", ended.resolve);
  input.once("error", ended.reject);
  server.onclose = ended.resolve;
  try {
    if (input.readableEnded || input.destroyed) ended.resolve();
    await Promise.all([server.connect(transport), ended.promise]);
  } finally {
    input.off("end", ended.resolve);
    input.off("close", ended.resolve);
    input.off("error", ended.reject);
    try { await server.close(); }
    finally { await core.close(); }
  }
}
