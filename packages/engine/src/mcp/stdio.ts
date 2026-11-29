#!/usr/bin/env node
// Spawnable MCP entry (tickets 21 + F14): the stdio MCP server exposing the
// 12 pii_* tools over the official @modelcontextprotocol/sdk wire (Server +
// StdioServerTransport, newline-delimited JSON-RPC 2.0). Everything written
// by the server goes to stdout as protocol messages — the only stdout
// channel; the vault directory (LCA_VAULT_ROOT overrides) stays the
// containment boundary.
//
// Usage:
//   node dist/mcp/stdio.js [--no-ner]
//
// Register documents for the AI side by dropping UTF-8 .txt files into
// <vault>/mcp/workspace/ — the tools address them by opaque content-hash
// handles only (names/paths never enter AI context). Exit 0 on stdin close.

import { createMcpCore } from "./tools.ts";
import { serveStdio } from "./protocol.ts";

const noNer = process.argv.includes("--no-ner");
const core = createMcpCore({ ner: !noNer });

let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  void core.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  await serveStdio(core, process.stdin, process.stdout);
  process.exit(0);
} catch (error) {
  process.stderr.write(
    `mcp runtime failure: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  await core.close().catch(() => {});
  process.exit(1);
}
