// Ticket-22 AI collaboration gateway tests: named-pipe handshake, adapter
// identity mismatch rejection at initialize, session-secret key rotation,
// pid liveness of the discovery record, and the fail-closed start rules —
// every flow runs over a REAL pipe between real processes (the connector
// entry is spawned as an independent process). All material is synthetic:
// invented vault dirs under the OS temp dir, invented secrets, no documents.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createConnection } from "node:net";
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { PassThrough } from 'node:stream';
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  GATEWAY_DISCOVERY_SCHEMA,
  GATEWAY_PROTOCOL_VERSION,
  GatewayError,
  assertDiscoveryAlive,
  connectGateway,
  discoveryPath,
  handshakeOnPipe,
  pipeAddress,
  pidAlive,
  readDiscovery,
  runConnectorDaemon,
  startGateway,
  writeDiscovery,
  type GatewayDiscovery,
  type GatewayHandle,
} from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const entryPath = join(here, "..", "src", "gateway", "entry.ts");

function tempVault(): string {
  return mkdtempSync(join(tmpdir(), "lca-gateway-"));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface EntryRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Spawn the connector entry as an independent process and wait for its
 *  verdict. Async on purpose: the gateway under test lives in THIS process,
 *  and a blocking spawnSync would freeze its event loop mid-handshake. */
function spawnEntry(args: readonly string[]): Promise<EntryRun> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(process.execPath, [entryPath, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout!.setEncoding("utf8");
    child.stderr!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr!.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("connector entry did not exit within 60s"));
    }, 60_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

async function withGateway<T>(
  vault: string,
  adapter: "cli" | "mcp" | "dsh",
  run: (gateway: GatewayHandle) => Promise<T>,
): Promise<T> {
  const gateway = await startGateway({ vaultRoot: vault, adapter });
  try {
    return await run(gateway);
  } finally {
    await gateway.close();
  }
}

/** An assuredly dead pid: spawn a child that exits immediately. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", "process.exit(0)"], { timeout: 30_000 });
  assert.equal(child.status, 0);
  return child.pid;
}

function rawDiscovery(vault: string, adapter: "cli" | "mcp" | "dsh", pid: number, pipeName: string, secret: string): GatewayDiscovery {
  return {
    schema: GATEWAY_DISCOVERY_SCHEMA,
    pipeName,
    sessionSecret: secret,
    pid,
    adapter,
    startedAt: new Date().toISOString(),
  };
}

async function expectGatewayError(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof GatewayError, `expected GatewayError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

// ── discovery record + pid liveness ─────────────────────────────────────────

test("discovery record: safe pipe name, 64-hex secret, own pid, lives under the vault", async () => {
  const vault = tempVault();
  try {
    await withGateway(vault, "mcp", async (gateway) => {
      const record = readDiscovery(vault, "mcp");
      assert.equal(record.schema, GATEWAY_DISCOVERY_SCHEMA);
      assert.equal(record.adapter, "mcp");
      assert.match(record.sessionSecret, /^[0-9a-f]{64}$/);
      assert.equal(record.pid, process.pid);
      assert.match(record.pipeName, /^legal-cn-anonymizer-gw-mcp-\d+-[0-9a-f]{6}$/);
      assert.equal(record.pipeName, gateway.pipeName);
      assert.ok(gateway.discoveryPath.startsWith(vault), "discovery stays inside the vault boundary");
      assertDiscoveryAlive(record); // own pid is alive
    });
    // Close removes the record.
    await expectGatewayError((async () => { readDiscovery(vault, "mcp"); })(), "gateway_discovery_missing");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("pid liveness: exited pid is stale (gateway_stale), running pid is alive", async () => {
  const dead = deadPid();
  assert.equal(pidAlive(dead), false, "the exited child pid must read as dead");
  assert.equal(pidAlive(process.pid), true);
  const vault = tempVault();
  try {
    writeDiscovery(vault, rawDiscovery(vault, "cli", dead, "lca-gw-stale-probe", "ab".repeat(32)));
    const record = readDiscovery(vault, "cli");
    await expectGatewayError((async () => { assertDiscoveryAlive(record); })(), "gateway_stale");
    // A connector trusting a stale record is stopped before any pipe dial.
    await expectGatewayError(connectGateway({ vaultRoot: vault, adapter: "cli" }), "gateway_stale");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("discovery validation: missing and malformed records are named", async () => {
  const vault = tempVault();
  try {
    await expectGatewayError((async () => { readDiscovery(vault, "dsh"); })(), "gateway_discovery_missing");
    const file = discoveryPath(vault, "dsh");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{ not json", "utf8");
    await expectGatewayError((async () => { readDiscovery(vault, "dsh"); })(), "gateway_discovery_invalid");
    // Wrong secret shape → invalid.
    writeDiscovery(vault, rawDiscovery(vault, "cli", process.pid, "lca-gw-bad-secret", "zz".repeat(32)));
    await expectGatewayError((async () => { readDiscovery(vault, "cli"); })(), "gateway_discovery_invalid");
    const marker='SYNTHETIC_PRIVATE_INPUT_PATH',out=new PassThrough(),diagnostics=new PassThrough();let notes='';diagnostics.on('data',chunk=>{notes+=String(chunk)});
    const daemon=runConnectorDaemon({vaultRoot:join(vault,marker),adapter:'mcp',stdin:createReadStream(join(vault,marker)),stdout:out,stderr:diagnostics,reconnectDelayMs:10});
    try{await daemon.closed;assert.match(notes,/connector_input_error/);assert.equal(notes.includes(marker),false);assert.equal(notes.includes(vault),false);}
    finally{daemon.abort();out.destroy();diagnostics.destroy()}
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── acceptance 1: pipe handshake ────────────────────────────────────────────

test("pipe handshake: connector attaches, handshakes, and speaks the post-handshake surface", async () => {
  const vault = tempVault();
  try {
    await withGateway(vault, "mcp", async (gateway) => {
      const connection = await connectGateway({ vaultRoot: vault, adapter: "mcp" });
      try {
        assert.equal(connection.hello.protocol, GATEWAY_PROTOCOL_VERSION);
        assert.equal(connection.hello.adapter, "mcp");
        assert.equal(connection.hello.gatewayPid, process.pid);
        // The secret is credential material: never echoed in the hello.
        const secret = connection.discovery.sessionSecret;
        assert.equal(JSON.stringify(connection.hello).includes(secret), false);

        const ping = await connection.request("gateway_ping");
        assert.equal(ping.protocol, GATEWAY_PROTOCOL_VERSION);
        const status = await connection.request("gateway_status");
        assert.equal(status.adapter, "mcp");
        await expectGatewayError(connection.request("no_such_method"), "method_not_found");
        const marker='SYNTHETIC_PRIVATE_METHOD_SENTINEL';
        await assert.rejects(connection.request(marker),error=>error instanceof Error&&(error as {code?:string}).code==='method_not_found'&&!error.message.includes(marker));

        const serverStatus = gateway.status();
        assert.equal(serverStatus.handshakesOk, 1, "one credential handshake; keepalives do not re-count");
        assert.equal(serverStatus.handshakesRejected, 0);
        assert.ok(serverStatus.connections >= 1);
      } finally {
        connection.close();
      }
      await wait(50); // let the server observe the close
    });
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── acceptance 2: identity mismatch rejected at initialize ──────────────────

test("identity mismatch: another adapter's config is rejected at the handshake (server-side gate)", async () => {
  const vault = tempVault();
  try {
    await withGateway(vault, "mcp", async (gateway) => {
      const mcpRecord = readDiscovery(vault, "mcp");
      const rejectedBefore = gateway.status().handshakesRejected;

      // A cli-declared connector that picked up the mcp adapter's config.
      await expectGatewayError(
        connectGateway({ vaultRoot: vault, adapter: "cli", discoveryPath: gateway.discoveryPath }),
        "connector_mismatch",
      );

      // Raw wrong-secret handshakes: arbitrary and short secrets both named.
      await expectGatewayError(
        handshakeOnPipe(mcpRecord.pipeName, { sessionSecret: "ff".repeat(32), adapter: "mcp" }),
        "session_secret_mismatch",
      );
      await expectGatewayError(
        handshakeOnPipe(mcpRecord.pipeName, { sessionSecret: "abc", adapter: "mcp" }),
        "session_secret_mismatch",
      );

      // The first message MUST be the handshake: a non-ping request dies.
      await expectGatewayError(
        new Promise<never>((_resolve, reject) => {
          const socket = createConnection(pipeAddress(mcpRecord.pipeName));
          socket.setEncoding("utf8");
          socket.on("connect", () => socket.write(`${JSON.stringify({ id: 1, method: "gateway_status" })}\n`));
          socket.on("data", (chunk: string) => {
            try {
              const reply = JSON.parse(chunk) as { error?: { code?: string } };
              reject(new GatewayError(reply.error?.code ?? "no_code", "expected rejection"));
            } finally {
              socket.destroy();
            }
          });
          socket.on("error", reject);
        }),
        "gateway_handshake_required",
      );

      const after = gateway.status();
      assert.equal(after.handshakesRejected, rejectedBefore + 4, "server counted every rejection");
      assert.equal(after.handshakesOk, 0, "no identity/secret ever passed");
    });
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── acceptance 3: session-secret key rotation ───────────────────────────────

test("key rotation: the old secret dies at the handshake, the new secret attaches", async () => {
  const vault = tempVault();
  try {
    await withGateway(vault, "mcp", async (gateway) => {
      const oldRecord = readDiscovery(vault, "mcp");
      assert.equal(gateway.status().rotations, 0);

      gateway.rotate();

      const newRecord = readDiscovery(vault, "mcp");
      assert.notEqual(newRecord.sessionSecret, oldRecord.sessionSecret);
      assert.match(newRecord.sessionSecret, /^[0-9a-f]{64}$/);
      assert.equal(newRecord.pipeName, oldRecord.pipeName, "rotation swaps the secret, not the pipe");
      assert.equal(gateway.status().rotations, 1);

      // Stale copy of the pre-rotation config → rejected.
      await expectGatewayError(
        handshakeOnPipe(oldRecord.pipeName, { sessionSecret: oldRecord.sessionSecret, adapter: "mcp" }),
        "session_secret_mismatch",
      );
      // A fresh connector reads the rotated record and attaches.
      const connection = await connectGateway({ vaultRoot: vault, adapter: "mcp" });
      try {
        assert.equal(connection.hello.protocol, GATEWAY_PROTOCOL_VERSION);
        assert.equal(gateway.status().handshakesOk, 1);
      } finally {
        connection.close();
      }
    });
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── cross-process connector (the mechanism spawns an independent process) ───

test("connector entry as an independent process: handshake ok cross-process, mismatch exits named", async () => {
  const vault = tempVault();
  try {
    await withGateway(vault, "mcp", async (gateway) => {
      const ok = await spawnEntry(["--adapter", "mcp", "--vault", vault]);
      assert.equal(ok.status, 0, `entry exited ${ok.status}: ${ok.stderr}`);
      const verdict = JSON.parse(ok.stdout.trim()) as { ok: boolean; gatewayPid?: number; adapter?: string };
      assert.equal(verdict.ok, true);
      assert.equal(verdict.adapter, "mcp");
      assert.equal(verdict.gatewayPid, process.pid, "the handshake reached the in-test gateway");

      // The spawned stdout line never carries the session secret.
      const secret = readDiscovery(vault, "mcp").sessionSecret;
      assert.equal(ok.stdout.includes(secret), false);

      // Cross-process identity mismatch: a cli process holding the mcp config.
      const rejectedBefore = gateway.status().handshakesRejected;
      const bad = await spawnEntry(["--adapter", "cli", "--vault", vault, "--discovery", gateway.discoveryPath]);
      assert.equal(bad.status, 1, `mismatched entry must exit 1, got ${bad.status}`);
      const badVerdict = JSON.parse(bad.stdout.trim()) as { ok: boolean; error?: { code?: string } };
      assert.equal(badVerdict.ok, false);
      assert.equal(badVerdict.error?.code, "connector_mismatch");
      assert.equal(gateway.status().handshakesRejected, rejectedBefore + 1);
      const marker='SYNTHETIC_PRIVATE_OPTION_PATH';
      for(const args of [['--adapter',marker,'--vault',vault],['--adapter','mcp','--vault',join(vault,marker)]]){
        const failed=await spawnEntry(args);assert.equal(failed.status,1);assert.equal((failed.stdout+failed.stderr).includes(marker),false);assert.equal((failed.stdout+failed.stderr).includes(vault),false);
      }
    });
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── fail-closed lifecycle rules ─────────────────────────────────────────────

test("lifecycle: a live same-adapter gateway refuses a second start; adapters coexist; stale start is replaced", async () => {
  const vault = tempVault();
  const first = await startGateway({ vaultRoot: vault, adapter: "mcp" });
  try {
    // Same adapter, live pid → named refusal (no takeover).
    await expectGatewayError(startGateway({ vaultRoot: vault, adapter: "mcp" }), "gateway_already_running");
    // Different adapter publishes its own record beside the first.
    const dsh = await startGateway({ vaultRoot: vault, adapter: "dsh" });
    try {
      assert.equal(readDiscovery(vault, "dsh").adapter, "dsh");
      assert.equal(readDiscovery(vault, "mcp").adapter, "mcp");
    } finally {
      await dsh.close();
    }
  } finally {
    await first.close();
  }

  // Dead-pid record → a new gateway for the adapter replaces it and serves.
  writeDiscovery(vault, rawDiscovery(vault, "cli", deadPid(), "lca-gw-dead-session", "cd".repeat(32)));
  const revived = await startGateway({ vaultRoot: vault, adapter: "cli" });
  try {
    assert.equal(readDiscovery(vault, "cli").pid, process.pid);
    const connection = await connectGateway({ vaultRoot: vault, adapter: "cli" });
    connection.close();
  } finally {
    await revived.close();
  }
});

test("secret hygiene: the discovery file is the only place the secret appears", async () => {
  const vault = tempVault();
  try {
    await withGateway(vault, "dsh", async (gateway) => {
      const secret = readDiscovery(vault, "dsh").sessionSecret;
      const onDisk = readFileSync(gateway.discoveryPath, "utf8");
      assert.equal(onDisk.includes(secret), true, "the vault record stores the secret");
      assert.equal(JSON.stringify(gateway.status()).includes(secret), false, "status carries no secret");
      const connection = await connectGateway({ vaultRoot: vault, adapter: "dsh" });
      try {
        const status = await connection.request("gateway_status");
        assert.equal(JSON.stringify(status).includes(secret), false);
        assert.equal(JSON.stringify(connection.hello).includes(secret), false);
      } finally {
        connection.close();
      }
    });
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});
