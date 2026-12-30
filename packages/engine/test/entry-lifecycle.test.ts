import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { serveStdio } from "../src/mcp/protocol.ts";
import type { McpCore } from "../src/mcp/tools.ts";

for (const alreadyClosed of [false, true]) {
  test(`MCP closes its transport/core when input is destroyed (already closed: ${alreadyClosed})`, { timeout: 3000 }, async () => {
    const input = new PassThrough(), output = new PassThrough();
    let closes = 0;
    const core = { listTools: () => [], close: async () => { closes++; } } as unknown as McpCore;
    if (alreadyClosed) input.destroy();
    const serving = serveStdio(core, input, output);
    if (!alreadyClosed) input.destroy();
    await serving;
    assert.equal(closes, 1);
    assert.equal(input.listenerCount("data"), 0);
    assert.equal(input.listenerCount("end"), 0);
    assert.equal(input.listenerCount("close"), 0);
  });
}

test("MCP propagates input and core cleanup failures", { timeout: 3000 }, async () => {
  for (const cleanupFails of [false, true]) {
    const input = new PassThrough(), output = new PassThrough();
    let closes = 0;
    const core = {
      listTools: () => [],
      close: async () => { closes++; if (cleanupFails) throw new Error("synthetic_cleanup_failed"); },
    } as unknown as McpCore;
    const serving = serveStdio(core, input, output);
    if (cleanupFails) input.end();
    else input.destroy(new Error("synthetic_input_failed"));
    await assert.rejects(serving, cleanupFails ? /synthetic_cleanup_failed/ : /synthetic_input_failed/);
    assert.equal(closes, 1);
    assert.equal(input.listenerCount("data"), 0);
  }
});

// IPC emits the registered JS signal in the actual child. Windows child.kill()
// terminates the process and cannot prove that a SIGINT/SIGTERM handler ran.
for (const entry of ["mcp/stdio.ts", "gateway/entry.ts"]) {
  for (const stop of ["EOF", "SIGINT", "SIGTERM", ...(entry.startsWith("mcp/") ? ["INPUT_ERROR"] : [])]) {
    test(`${entry}: ${stop} completes a real non-NER child without a kill`, { timeout: 15000 }, async () => {
      const vault = mkdtempSync(join(tmpdir(), "lca-entry-lifecycle-"));
      const source = pathToFileURL(join(import.meta.dirname, "../src", entry)).href;
      const bootstrap = `process.on('message', signal => signal === 'INPUT_ERROR' ? process.stdin.destroy(new Error('synthetic/private/input-path')) : process.emit(signal)); await import(${JSON.stringify(source)}); process.disconnect();`;
      const mcp = entry.startsWith("mcp/");
      const child = spawn(process.execPath, ["--input-type=module", "-e", bootstrap, "--", entry,
        ...(mcp ? ["--no-ner"] : ["--daemon", "--adapter", "mcp"])], {
        windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"],
        env: { ...process.env, LCA_VAULT_ROOT: vault },
      });
      let stdout = "", stderr = "", stopped = false;
      const stopChild = () => {
        if (stopped) return;
        stopped = true;
        if (stop === "EOF") child.stdin!.end();
        else child.send(stop);
      };
      child.stdout!.setEncoding("utf8"); child.stderr!.setEncoding("utf8");
      child.stdout!.on("data", (chunk: string) => {
        stdout += chunk;
        if (mcp && stdout.split("\n").slice(0, -1).some(line => line && JSON.parse(line).id === 2)) stopChild();
      });
      child.stderr!.on("data", (chunk: string) => {
        stderr += chunk;
        if (!mcp && stderr.includes("gateway_discovery_missing")) stopChild();
      });
      if (mcp) child.stdin!.write([
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "synthetic-lifecycle", version: "1" } } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ].map(message => JSON.stringify(message) + "\n").join(""));
      try {
        const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
          const deadline = setTimeout(() => { child.kill(); reject(new Error("entry_failed_to_close")); }, 10000);
          child.once("error", error => { clearTimeout(deadline); reject(error); });
          child.once("close", (code, signal) => { clearTimeout(deadline); resolve({ code, signal }); });
        });
        assert.equal(stopped, true);
        assert.deepEqual(result, { code: stop === "INPUT_ERROR" ? 1 : 0, signal: null }, stderr);
        assert.equal(child.killed, false);
        if (mcp) {
          const frames = stdout.trim().split("\n").map(line => JSON.parse(line));
          assert.equal(frames.find(frame => frame.id === 2)?.result.tools.length, 13);
          assert.ok(frames.every(frame => frame.jsonrpc === "2.0"));
          assert.equal(stderr, stop === "INPUT_ERROR" ? "mcp_protocol_error\nmcp runtime failure: mcp_runtime_failed\n" : "");
        } else assert.equal(stdout, "");
      } finally { rmSync(vault, { recursive: true, force: true }); }
    });
  }
}
