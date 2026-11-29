// AI collaboration gateway (ticket 22), application side: a named-pipe
// server that independent connector processes attach to. Every connection
// must open with a gateway_ping handshake carrying the 64-hex sessionSecret
// and its adapter identity; the identity is checked against the adapter the
// gateway session is bound to (one adapter's config under another identity =
// "connector_mismatch", rejected at initialize and the connection is torn
// down). Key rotation rewrites the discovery record with a fresh secret; new
// handshakes then require it. The secret is never echoed back or logged, and
// the discovery record stays inside the vault.
//
// Ticket F17 (连接器常驻+MCP走管道): with `mcpCore` set, the whole pii_* MCP
// tool face rides the pipe — every handshaken connection gets a per-session
// official SDK Server, and every non-gateway line on that connection is an
// MCP JSON-RPC message dispatched to the local core (pipe request → local
// MCP tool call → result back over the pipe). The handshake gate is
// unchanged and still fronts the MCP traffic: no secret, no MCP.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { existsSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { VERSION } from "../index.ts";
import {
  GATEWAY_DISCOVERY_SCHEMA,
  GATEWAY_PROTOCOL_VERSION,
  GatewayError,
  isPipeNameShape,
  pidAlive,
  readDiscovery,
  writeDiscovery,
  type GatewayAdapter,
  type GatewayDiscovery,
} from "./discovery.ts";
import { attachMcpFace, type GatewayPipeServerTransport } from "./mcppipe.ts";
import type { McpCore } from "../mcp/tools.ts";

export interface GatewayOptions {
  vaultRoot: string;
  /** The adapter identity this gateway session is bound to. */
  adapter: GatewayAdapter;
  /** Override the generated pipe name (must be a safe name). */
  pipeName?: string;
  /** Serve the MCP pii_* tool face over the pipe behind the handshake gate
   *  (ticket F17). The core stays owned by the caller; the gateway tears
   *  down its per-connection SDK sessions at close but never closes the
   *  core. */
  mcpCore?: McpCore;
}

export interface GatewayStatus {
  protocol: string;
  adapter: GatewayAdapter;
  gatewayPid: number;
  uptimeMs: number;
  connections: number;
  handshakesOk: number;
  handshakesRejected: number;
  rotations: number;
}

export interface GatewayHandle {
  discoveryPath: string;
  pipeName: string;
  adapter: GatewayAdapter;
  /** Server-side counters — the rejection evidence for the mismatch gate. */
  status(): GatewayStatus;
  /** Replace the session secret with a fresh 64-hex value and rewrite the
   *  discovery record. New handshakes then require the new secret; already
   *  authenticated connections keep serving. */
  rotate(): void;
  /** Closes every connection and the server, then removes the discovery
   *  record (only if it is still ours). */
  close(): Promise<void>;
  closed: Promise<void>;
}

/** Pipe address for a gateway name: the Windows named-pipe namespace on
 *  win32, a unix-domain socket under the temp dir elsewhere. */
export function pipeAddress(pipeName: string): string {
  return process.platform === "win32" ? `\\\\.\\pipe\\${pipeName}` : join(tmpdir(), pipeName);
}

/** Split an incoming text stream into complete newline-delimited lines,
 *  keeping the trailing partial line buffered. */
export function createLineSplitter(): (chunk: string) => string[] {
  let buffer = "";
  return (chunk: string): string[] => {
    buffer += chunk;
    const lines: string[] = [];
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      lines.push(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
    return lines;
  };
}

interface GatewayMessage {
  id?: unknown;
  method?: unknown;
  params?: Record<string, unknown>;
}

function okMessage(id: unknown, result: unknown): string {
  return `${JSON.stringify({ id, ok: true, result })}\n`;
}

function errorMessage(id: unknown, code: string, message: string): string {
  return `${JSON.stringify({ id, ok: false, error: { code, message } })}\n`;
}

/** Constant-time secret comparison once the shape gate has passed. */
function secretMatches(presented: string, current: string): boolean {
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(current, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function freshSessionSecret(): string {
  return randomBytes(32).toString("hex");
}

/** Start the gateway for one adapter identity: bind the named pipe, publish
 *  the discovery record (pipeName + sessionSecret + pid) under the vault,
 *  and enforce the handshake on every connection. A live discovery record
 *  for the same adapter is fail-closed ("gateway_already_running") — no
 *  silent takeover; a stale one (dead pid) is replaced. */
export async function startGateway(options: GatewayOptions): Promise<GatewayHandle> {
  const { vaultRoot, adapter, mcpCore } = options;
  const pipeName = options.pipeName ?? `legal-cn-anonymizer-gw-${adapter}-${process.pid}-${randomBytes(3).toString("hex")}`;
  if (!isPipeNameShape(pipeName)) {
    throw new GatewayError("gateway_invalid_pipe_name", `pipe name is not a safe name: ${pipeName}`);
  }

  // Live gateway for the same adapter → named refusal, never a takeover.
  const discoveryFile = join(vaultRoot, "gateway", `discovery-${adapter}.json`);
  if (existsSync(discoveryFile)) {
    try {
      const existing = readDiscovery(vaultRoot, adapter);
      if (pidAlive(existing.pid)) {
        throw new GatewayError(
          "gateway_already_running",
          `a gateway for adapter ${adapter} is already running (pid ${existing.pid})`,
        );
      }
    } catch (error) {
      // Missing/invalid/stale records are replaced; a live-session refusal
      // propagates.
      if (error instanceof GatewayError && error.code === "gateway_already_running") throw error;
    }
  }

  let record: GatewayDiscovery = {
    schema: GATEWAY_DISCOVERY_SCHEMA,
    pipeName,
    sessionSecret: freshSessionSecret(),
    pid: process.pid,
    adapter,
    startedAt: new Date().toISOString(),
  };

  const server: Server = createServer((socket) => acceptConnection(socket));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(pipeAddress(pipeName), () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const discoveryPath = writeDiscovery(vaultRoot, record);

  const sockets = new Set<Socket>();
  const startedAtMs = Date.now();
  const stats = { connections: 0, handshakesOk: 0, handshakesRejected: 0, rotations: 0 };
  let closedResolve: (() => void) | undefined;
  const closed = new Promise<void>((resolve) => {
    closedResolve = resolve;
  });

  function acceptConnection(socket: Socket): void {
    stats.connections += 1;
    sockets.add(socket);
    socket.setEncoding("utf8");
    let handshaken = false;
    let mcpTransport: GatewayPipeServerTransport | undefined;
    const split = createLineSplitter();

    /** Send a fatal error reply and tear the connection down only after the
     *  bytes have flushed — an immediate destroy() could drop the reply. */
    const replyThenClose = (id: unknown, code: string, message: string): void => {
      socket.write(errorMessage(id, code, message), "utf8", () => socket.destroy());
    };

    /** Handle one handshake ping: the identity gate first, then the secret
     *  gate. After the handshake the same method is the keepalive — the
     *  connection itself is the capability, credentials were proven once.
     *  Returns false when the connection was torn down. */
    const handlePing = (id: unknown, message: GatewayMessage): boolean => {
      if (handshaken) {
        socket.write(okMessage(id, { protocol: GATEWAY_PROTOCOL_VERSION, adapter }));
        return true;
      }
      const params = message.params ?? {};
      if (params.adapter !== adapter) {
        // The identity gate: a connector presenting another adapter's
        // discovery config declares its own identity — mismatch, reject.
        stats.handshakesRejected += 1;
        replyThenClose(id, "connector_mismatch", `this gateway session is bound to adapter ${adapter}`);
        return false;
      }
      const presented = params.sessionSecret;
      if (
        typeof presented !== "string" ||
        !/^[0-9a-f]{64}$/.test(presented) ||
        !secretMatches(presented, record.sessionSecret)
      ) {
        stats.handshakesRejected += 1;
        replyThenClose(id, "session_secret_mismatch", "handshake rejected: wrong session secret");
        return false;
      }
      stats.handshakesOk += 1;
      handshaken = true;
      // Ticket F17: with the MCP face mounted, this handshaken connection
      // now carries the MCP JSON-RPC wire (per-session SDK Server, shared
      // core) — every non-gateway line from here on is MCP traffic.
      if (mcpCore !== undefined) {
        mcpTransport = attachMcpFace(mcpCore, socket);
      }
      socket.write(
        okMessage(id, {
          protocol: GATEWAY_PROTOCOL_VERSION,
          adapter,
          gatewayPid: process.pid,
          gatewayVersion: VERSION,
        }),
      );
      return true;
    };

    /** Handle one protocol line; returns false when the connection was torn
     *  down (every pre-handshake failure is fatal, fail-closed). */
    const handleLine = (line: string): boolean => {
      let message: GatewayMessage;
      try {
        message = JSON.parse(line) as GatewayMessage;
      } catch {
        replyThenClose(null, "invalid_json", "line is not JSON");
        return false;
      }
      const id = typeof message.id === "string" || typeof message.id === "number" ? message.id : null;

      if (message.method !== "gateway_ping" && !handshaken) {
        stats.handshakesRejected += 1;
        replyThenClose(id, "gateway_handshake_required", "the first message must be gateway_ping");
        return false;
      }
      if (message.method === "gateway_ping") {
        return handlePing(id, message);
      }
      if (message.method === "gateway_status") {
        socket.write(okMessage(id, status()));
        return true;
      }
      if (mcpTransport !== undefined) {
        // Post-handshake MCP JSON-RPC: pipe request → local MCP tool call →
        // result back over this pipe (the transport filters on the jsonrpc
        // wire shape; SDK-level errors are named JSON-RPC errors).
        mcpTransport.feedLine(line);
        return true;
      }
      socket.write(errorMessage(id, "method_not_found", `unknown method: ${String(message.method)}`));
      return true;
    };

    socket.on("data", (chunk: string) => {
      for (const line of split(chunk)) {
        if (line.trim().length === 0) continue;
        if (!handleLine(line)) return;
      }
    });
    const drop = (): void => {
      sockets.delete(socket);
      // The per-session MCP teardown rides the transport's socket-close path;
      // an explicit close here also covers gateway.close() destroying sockets.
      mcpTransport?.close().catch(() => {});
    };
    socket.on("close", drop);
    socket.on("error", drop);
  }

  function status(): GatewayStatus {
    return {
      protocol: GATEWAY_PROTOCOL_VERSION,
      adapter,
      gatewayPid: process.pid,
      uptimeMs: Date.now() - startedAtMs,
      connections: stats.connections,
      handshakesOk: stats.handshakesOk,
      handshakesRejected: stats.handshakesRejected,
      rotations: stats.rotations,
    };
  }

  const handle: GatewayHandle = {
    discoveryPath,
    pipeName,
    adapter,
    status,
    rotate(): void {
      record = { ...record, sessionSecret: freshSessionSecret() };
      stats.rotations += 1;
      writeDiscovery(vaultRoot, record);
    },
    close(): Promise<void> {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      return new Promise<void>((resolve) => {
        server.close(() => {
          // Remove the discovery record only if it is still ours (a later
          // gateway for the same adapter owns the file otherwise).
          try {
            const current = readDiscovery(vaultRoot, adapter);
            if (current.pid === process.pid) rmSync(discoveryPath, { force: true });
          } catch {
            rmSync(discoveryPath, { force: true });
          }
          cleanupPipeAddress(pipeName);
          closedResolve?.();
          resolve();
        });
      });
    },
    closed,
  };
  return handle;
}

/** POSIX sockets leave a filesystem entry behind; Windows named pipes do
 *  not. */
function cleanupPipeAddress(pipeName: string): void {
  if (process.platform === "win32") return;
  try {
    unlinkSync(pipeAddress(pipeName));
  } catch {
    // already gone
  }
}
