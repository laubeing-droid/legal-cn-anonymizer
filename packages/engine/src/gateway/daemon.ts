// Resident gateway connector daemon (ticket F17, 连接器常驻+MCP走管道): the
// spawnable connector entry running in resident (--daemon) mode. It is an
// stdio↔pipe relay — the AI side speaks the official MCP stdio wire to this
// process, and every line is forwarded over the ticket-22 gateway named pipe
// (gateway_ping handshake with the adapter identity + sessionSecret first;
// the pipe request becomes a local MCP tool call at the gateway and the
// result travels back over the same pipe). stdout carries MCP protocol
// messages ONLY; every diagnostic line goes to stderr.
//
// Resident + reconnect (常驻/断线重连): when the pipe drops (gateway exit,
// restart, key rotation with a fresh discovery record), the daemon re-reads
// the adapter's discovery record and re-dials with a fixed pause between
// attempts, for as long as its stdio side is open. MCP requests that arrive
// while disconnected are queued and flushed on reconnect; a request queued
// longer than queueTimeoutMs is answered with a NAMED JSON-RPC error
// (gateway_unreachable) — never a silent stall, never a fabricated result.

import type { Readable, Writable } from "node:stream";
import type { Socket } from "node:net";
import {
  GatewayError,
  assertDiscoveryAlive,
  readDiscovery,
  type GatewayAdapter,
} from "./discovery.ts";
import { handshakeOnPipe } from "./connector.ts";
import { createLineSplitter } from "./gateway.ts";

export interface ConnectorDaemonOptions {
  adapter: GatewayAdapter;
  vaultRoot: string;
  /** Override the discovery record to read (tests / non-default layouts). */
  discoveryPath?: string;
  /** Per-attempt dial + handshake deadline in ms (default 5000). */
  timeoutMs?: number;
  /** Pause between reconnect attempts in ms (default 250). */
  reconnectDelayMs?: number;
  /** A request queued while disconnected is answered with the named
   *  gateway_unreachable error after this many ms (default 30000). */
  queueTimeoutMs?: number;
  stdin: Readable;
  /** MCP protocol messages only — never diagnostics. */
  stdout: Writable;
  stderr: Writable;
}

export interface ConnectorDaemonHandle {
  /** Resolves after the stdio side ended or abort() was called and the
   *  relay tore down. */
  closed: Promise<void>;
  /** Graceful stop (SIGINT/SIGTERM or embedder shutdown). */
  abort(): void;
}

interface QueuedLine {
  line: string;
  id: string | number | null;
  queuedAt: number;
}

const PARSE_ERROR = -32700;
const SERVER_ERROR = -32000;

function rpcError(id: string | number | null, code: number, message: string): string {
  return `${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`;
}

/** Run the resident relay until the stdio side ends or abort() fires.
 *  The first dial failures are NOT fatal — a resident daemon keeps retrying
 *  (each attempt re-reads the discovery record, so gateway restarts and key
 *  rotations are picked up); every failed attempt is one named stderr line. */
export function runConnectorDaemon(options: ConnectorDaemonOptions): ConnectorDaemonHandle {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const reconnectDelayMs = options.reconnectDelayMs ?? 250;
  const queueTimeoutMs = options.queueTimeoutMs ?? 30_000;

  const queue: QueuedLine[] = [];
  let stopped = false;
  let socket: Socket | null = null;
  let socketGone: (() => void) | undefined;

  const note = (line: string): void => {
    options.stderr.write(`lca-gateway-daemon: ${line}\n`);
  };

  const rpcIdOf = (message: { id?: unknown }): string | number | null =>
    typeof message.id === "string" || typeof message.id === "number" ? message.id : null;

  /** stdin side (the AI client's MCP stream): one JSON-RPC line at a time.
   *  Unparseable input is answered named (parse error) — the relay never
   *  forwards garbage to the gateway. While disconnected the line queues
   *  for the next connection; stale entries get the named error. */
  const handleStdinLine = (line: string): void => {
    let message: { id?: unknown };
    try {
      message = JSON.parse(line);
    } catch {
      options.stdout.write(rpcError(null, PARSE_ERROR, "parse_error: line is not JSON"));
      return;
    }
    if (socket !== null) {
      socket.write(`${line}\n`, "utf8");
      return;
    }
    queue.push({ line, id: rpcIdOf(message), queuedAt: Date.now() });
  };

  /** Named-error sweeper: a request that waited out queueTimeoutMs while
   *  no pipe was up is failed honestly instead of stalling the client. */
  const sweeper = setInterval(() => {
    if (stopped || socket !== null) return;
    const now = Date.now();
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (now - queue[index]!.queuedAt <= queueTimeoutMs) continue;
      const stale = queue.splice(index, 1)[0]!;
      options.stdout.write(
        rpcError(stale.id, SERVER_ERROR, "gateway_unreachable: no gateway pipe (still retrying)"),
      );
    }
  }, 500);
  sweeper.unref();

  let resolveClosed: (() => void) | undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const finish = (): void => {
    if (stopped) return;
    stopped = true;
    clearInterval(sweeper);
    if (socket !== null) socket.destroy();
    socket = null;
    queue.length = 0;
    options.stdin.destroy();
    resolveClosed?.();
  };

  /** One reconnect attempt: fresh discovery read (picks up pid changes and
   *  rotated secrets), pid liveness, dial, gateway_ping handshake. The
   *  socket is raw — this relay owns its line stream from here. */
  const attempt = async (): Promise<void> => {
    const discovery = readDiscovery(options.vaultRoot, options.adapter, options.discoveryPath);
    assertDiscoveryAlive(discovery);
    const established = await handshakeOnPipe(
      discovery.pipeName,
      { sessionSecret: discovery.sessionSecret, adapter: options.adapter },
      timeoutMs,
    );
    if (stopped) {
      established.socket.destroy();
      return;
    }
    socket = established.socket;
    note(
      `connected adapter=${options.adapter} pipe=${discovery.pipeName} ` +
        `gatewayPid=${established.hello.gatewayPid}`,
    );
    // 断线重连的另一半：断线期间排队的 MCP 请求按原序补发。
    for (const entry of queue.splice(0, queue.length)) {
      socket!.write(`${entry.line}\n`, "utf8");
    }
    await new Promise<void>((resolve) => {
      socketGone = resolve;
      const split = createLineSplitter();
      socket!.setEncoding("utf8");
      socket!.on("data", (chunk: string) => {
        for (const line of split(chunk)) {
          if (line.trim().length === 0) continue;
          options.stdout.write(`${line}\n`);
        }
      });
      const drop = (): void => {
        if (socketGone === undefined) return;
        socketGone();
        socketGone = undefined;
        socket = null;
        note("pipe closed; reconnecting");
      };
      socket!.on("close", drop);
      socket!.on("error", drop);
    });
  };

  void (async (): Promise<void> => {
    while (!stopped) {
      try {
        await attempt();
      } catch (error) {
        const code = error instanceof GatewayError ? error.code : "connector_error";
        note(`connect failed: ${code} — ${error instanceof Error ? error.message : String(error)}`);
      }
      if (stopped) break;
      await new Promise<void>((resolve) => setTimeout(resolve, reconnectDelayMs));
    }
  })();

  const stdinSplit = createLineSplitter();
  let stdinBuffer = "";
  options.stdin.setEncoding("utf8");
  options.stdin.on("data", (chunk: string) => {
    stdinBuffer += chunk;
    for (;;) {
      const index = stdinBuffer.indexOf("\n");
      if (index < 0) break;
      const line = stdinBuffer.slice(0, index).trim();
      stdinBuffer = stdinBuffer.slice(index + 1);
      if (line.length === 0) continue;
      handleStdinLine(line);
    }
  });
  options.stdin.on("end", finish);
  options.stdin.on("close", finish);
  options.stdin.on("error", (error: Error) => {
    note(`stdin error: ${error.message}`);
    finish();
  });

  return {
    closed,
    abort(): void {
      finish();
    },
  };
}
