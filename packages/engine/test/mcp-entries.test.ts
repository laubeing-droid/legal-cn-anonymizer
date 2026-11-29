// Ticket-F16 MCP entry surface (业主裁决 61=要): the stdio MCP service is
// reachable through BOTH packaged entries —
//   ① the spawn-type CLI entry: `lca mcp` spawns the service as a child with
//     inherited stdio (a full wire handshake proves it boots);
//   ② the direct import entry: exports["./mcp"] resolves inside the package
//     (self-reference) and points at the shipped dist/mcp/stdio.js face.
// The wire behavior of the service itself is covered by mcp-face.test.ts
// (same source file both faces point at). Synthetic material only;
// hermetic vault per test. Run: npm test (node --test).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

const here = import.meta.dirname;
const lcaEntry = join(here, "..", "src", "cli", "lca.ts");
const pkgRoot = join(here, "..");

const tempRoots: string[] = [];
after(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

function freshVault(): string {
  const dir = mkdtempSync(join(tmpdir(), "lca-mcp-entry-"));
  tempRoots.push(dir);
  return dir;
}

function handshakeLines(): string {
  return [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "entry-probe", version: "0.0.0" } },
    }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }),
    "",
  ].join("\n");
}

test("entry ① lca mcp: the CLI spawns the stdio service and serves the full wire", () => {
  const vault = freshVault();
  const run = spawnSync(process.execPath, [lcaEntry, "mcp", "--no-ner"], {
    input: handshakeLines(),
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, LCA_VAULT_ROOT: vault },
  });
  assert.equal(run.status, 0, `lca mcp exited ${run.status}: ${run.stderr}`);
  const responses = run.stdout
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
  const init = responses.find((message) => message.id === 1);
  assert.equal(init?.result?.serverInfo?.name, "legal-cn-anonymizer");
  assert.match(String(init?.result?.instructions), /categories/i);
  const list = responses.find((message) => message.id === 2);
  assert.equal(list?.result?.tools?.length, 13);
  assert.ok(list?.result?.tools?.every((tool: { name: string }) => tool.name.startsWith("pii_")));
  const pong = responses.find((message) => message.id === 3);
  assert.deepEqual(pong?.result, {});
  // stdout stays protocol-only: nothing but JSON-RPC frames on the wire.
  assert.equal(responses.length, 3);
});

test("entry ① lca mcp: a stray sub-command and an unknown flag are usage errors (exit 2)", () => {
  for (const argv of [["mcp", "scrub"], ["mcp", "--nope"]]) {
    const run = spawnSync(process.execPath, [lcaEntry, ...argv], {
      input: "",
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, LCA_VAULT_ROOT: freshVault() },
    });
    assert.equal(run.status, 2, `lca ${argv.join(" ")} exited ${run.status}`);
    assert.match(run.stderr, /usage error/);
  }
});

test("entry ② exports ./mcp: declared in package.json and self-reference resolves to the dist face", () => {
  const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8")) as {
    name: string;
    exports: Record<string, string>;
  };
  assert.equal(pkg.exports["./mcp"], "./dist/mcp/stdio.js");
  // Self-reference inside the package resolves the export specifier for real
  // (node resolves it through this package's own exports map).
  const resolved = import.meta.resolve(`${pkg.name}/mcp`);
  assert.ok(resolved.endsWith("/dist/mcp/stdio.js"), `resolved=${resolved}`);
  // The source twin both faces point at is on disk; the dist face exists once
  // built (the release-face machine run verify:dualform proves the shipped
  // member + the installed `lca mcp` end to end).
  assert.ok(existsSync(join(pkgRoot, "src", "mcp", "stdio.ts")));
  assert.ok(
    existsSync(fileURLToPath(resolved)),
    `dist face missing (run npm run build): ${resolved}`,
  );
});
