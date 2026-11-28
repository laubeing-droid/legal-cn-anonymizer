#!/usr/bin/env node
// Spawnable gateway connector entry (ticket 22): an independent process that
// attaches to the application gateway through the named pipe, performs the
// gateway_ping handshake with its declared adapter identity, reports the
// outcome as one JSON line on stdout, and exits. The AI side spawns this
// process (vault root comes from LCA_VAULT_ROOT or --vault); stdout carries
// only the handshake verdict — the sessionSecret is read from the vault
// discovery record and never printed.
//
// Usage:
//   node dist/gateway/entry.js --adapter mcp [--vault <dir>] [--discovery <path>]
//
// Exit codes: 0 = handshake ok, 1 = named failure (the JSON line carries the
// code, e.g. connector_mismatch / session_secret_mismatch / gateway_stale).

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
}

function parseArgs(argv: readonly string[]): EntryArgs {
  let adapter: string | undefined;
  let vaultRoot: string | undefined;
  let discoveryPath: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--adapter") adapter = argv[++index];
    else if (arg === "--vault") vaultRoot = argv[++index];
    else if (arg === "--discovery") discoveryPath = argv[++index];
  }
  if (!isGatewayAdapter(adapter)) {
    throw new GatewayError("connector_identity_missing", `--adapter must be one of cli|mcp|dsh, got: ${String(adapter)}`);
  }
  return { adapter, vaultRoot: vaultRoot ?? defaultVaultRoot(), discoveryPath };
}

try {
  const args = parseArgs(process.argv.slice(2));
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
  process.exit(0);
} catch (error) {
  const code = error instanceof GatewayError ? error.code : "connector_error";
  const message = error instanceof Error ? error.message : String(error);
  process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  process.exit(1);
}
