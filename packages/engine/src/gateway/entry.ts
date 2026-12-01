#!/usr/bin/env node
// Spawnable gateway connector entry (ticket 22): an independent process that
// attaches to the application gateway through the named pipe, performs the
// gateway_ping handshake with its declared adapter identity, reports the
// outcome as one JSON line on stdout, and exits. The AI side spawns this
// process (vault root comes from LCA_VAULT_ROOT or --vault); stdout carries
// only the handshake verdict — the sessionSecret is read from the vault
// discovery record and never printed.
//
// Ticket F17 (连接器常驻+MCP走管道) adds the resident mode:
//   node dist/gateway/entry.js --daemon --adapter mcp [--vault <dir>]
//        [--discovery <path>] [--timeout-ms <n>] [--queue-timeout-ms <n>]
// The daemon is an stdio↔pipe relay: the AI side speaks the official MCP
// stdio wire to it, it handshakes over the pipe (same ticket-22 session/key
// gate) and forwards every line, so a pipe request becomes a local MCP tool
// call and the result travels back over the pipe. It stays resident and
// reconnects on pipe loss (each attempt re-reads the discovery record, so
// gateway restarts and key rotations are picked up). stdout carries MCP
// protocol messages ONLY; diagnostics go to stderr; stdin close exits 0.
//
// Exit codes: 0 = handshake ok / daemon ended cleanly, 1 = named failure
// (the JSON line carries the code, e.g. connector_mismatch /
// session_secret_mismatch / gateway_stale).

import {
  GatewayError,
  isGatewayAdapter,
  type GatewayAdapter,
} from "./discovery.ts";
import { connectGateway } from "./connector.ts";
import { defaultVaultRoot } from "../dist/vault.ts";

interface EntryArgs {
  adapter: GatewayAdapter;
  vaultRoot: string;
  discoveryPath?: string;
  daemon: boolean;
  timeoutMs?: number;
  queueTimeoutMs?: number;
}

function parseArgs(argv: readonly string[]): EntryArgs {
  let adapter: string | undefined;
  let vaultRoot: string | undefined;
  let discoveryPath: string | undefined;
  let daemon = false;
  let timeoutMs: number | undefined;
  let queueTimeoutMs: number | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--adapter") adapter = argv[++index];
    else if (arg === "--vault") vaultRoot = argv[++index];
    else if (arg === "--discovery") discoveryPath = argv[++index];
    else if (arg === "--daemon") daemon = true;
    else if (arg === "--timeout-ms") {
      const value = Number(argv[++index]);
      if (!Number.isInteger(value) || value <= 0) {
        throw new GatewayError("connector_bad_option", `--timeout-ms must be a positive integer, got: ${String(argv[index])}`);
      }
      timeoutMs = value;
    } else if (arg === "--queue-timeout-ms") {
      const value = Number(argv[++index]);
      if (!Number.isInteger(value) || value <= 0) {
        throw new GatewayError("connector_bad_option", `--queue-timeout-ms must be a positive integer, got: ${String(argv[index])}`);
      }
      queueTimeoutMs = value;
    }
  }
  if (!isGatewayAdapter(adapter)) {
    throw new GatewayError("connector_identity_missing", `--adapter must be one of cli|mcp|dsh, got: ${String(adapter)}`);
  }
  return { adapter, vaultRoot: vaultRoot ?? defaultVaultRoot(), discoveryPath, daemon, timeoutMs, queueTimeoutMs };
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.daemon) {
    // Resident mode: stdout is the MCP protocol channel from the first byte
    // (the spawn-type AI entry inverts its stream roles); the verdict line
    // convention below would corrupt the MCP stream, so diagnostics go to
    // stderr and readiness is simply "initialize answers".
    const { runConnectorDaemon } = await import("./daemon.ts");
    const handle = runConnectorDaemon({
      adapter: args.adapter,
      vaultRoot: args.vaultRoot,
      ...(args.discoveryPath !== undefined ? { discoveryPath: args.discoveryPath } : {}),
      ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      ...(args.queueTimeoutMs !== undefined ? { queueTimeoutMs: args.queueTimeoutMs } : {}),
      stdin: process.stdin,
      stdout: process.stdout,
      stderr: process.stderr,
    });
    const onSignal = (): void => handle.abort();
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    try {
      await handle.closed;
      process.exitCode = 0;
    } finally {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  } else {
    const connection = await connectGateway({
      vaultRoot: args.vaultRoot,
      adapter: args.adapter,
      discoveryPath: args.discoveryPath,
    });
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        adapter: args.adapter,
        protocol: connection.hello.protocol,
        gatewayPid: connection.hello.gatewayPid,
        pipeName: connection.discovery.pipeName,
      })}\n`,
    );
    connection.close();
    process.exitCode = 0;
  }
} catch (error) {
  const code = error instanceof GatewayError ? error.code : "connector_error";
  process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message: code } })}\n`);
  process.exitCode = 1;
}
