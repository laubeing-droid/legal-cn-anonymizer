// Ticket-F17 tests (连接器常驻+MCP走管道): the whole pii_* MCP tool face
// rides the ticket-22 gateway named pipe behind the unchanged session/key
// gate. Covered here: the end-to-end full chain (official SDK Client →
// stdio → resident daemon child → named pipe → gateway handshake → local
// MCP tool call → result back), the handshake gate fronting the MCP traffic
// (identity mismatch / wrong secret, cross-process), key rotation with the
// MCP face mounted (stale secret rejected, fresh secret works, the
// already-authenticated connection keeps serving), and 断线重连 (the daemon
// re-dials a restarted gateway and the same stdio session keeps working).
// All material is synthetic: invented vault dirs under the OS temp dir,
// invented surfaces, no documents. Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { spawn, fork, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { once } from "node:events";
import { reviewThroughHttp, sdkCall } from "../tools/mcp-production-fixture.ts";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import {
  connectMcpOverPipe,
  createMcpCore,
  handshakeOnPipe,
  readDiscovery,
  startGateway,
  type GatewayHandle,
} from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const entryPath = join(here, "..", "src", "gateway", "entry.ts");

// Synthetic surfaces (invented values; the id carries a valid GB 11643 check
// digit because the merged canon enforces the checksum) — same fixtures as
// the ticket-21 face suite so the pipe run must produce the same numbers.
const PHONE = "13812345678";
const ID = "110105199003074210";
const CASE_NO = "（2026）海民初1024号";
const TEXT =
  `原告林晓梅诉某公司。联系电话${PHONE}，备用电话${PHONE}；证件号${ID}；` +
  `案号${CASE_NO}。租金人民币四千五百元，签约日期2024年3月15日。`;

function tempVault(): string {
  return mkdtempSync(join(tmpdir(), "lca-gateway-mcp-"));
}

function registerDoc(vault: string, content: string): void {
  mkdirSync(join(vault, "mcp", "workspace"), { recursive: true });
  writeFileSync(join(vault, "mcp", "workspace", "输入文档.txt"), content, "utf8");
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface EntryRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Spawn the one-shot connector entry as an independent process (the ticket-
 *  22 cross-process form, now against an MCP-faced gateway). Async on
 *  purpose: the gateway under test lives in THIS process. */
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

/** An MCP-faced gateway (startGateway + mcpCore): the ticket-F17 server
 *  form. The core stays test-owned and is closed by the caller. */
async function withMcpGateway<T>(
  vault: string,
  run: (gateway: GatewayHandle) => Promise<T>,
): Promise<T> {
  const core = createMcpCore({ vaultRoot: vault, ner: false });
  let gateway:GatewayHandle|undefined;
  try {
    gateway = await startGateway({ vaultRoot: vault, adapter: "mcp", mcpCore: core });
    return await run(gateway);
  } finally {
    try{await gateway?.close()}finally{await core.close()}
  }
}

/** The official SDK Client over the resident daemon child: the full chain
 *  crosses two boundaries — stdio (client ↔ daemon) and the named pipe
 *  (daemon ↔ gateway, after the gateway_ping handshake). */
async function connectThroughDaemon(
  vault: string,
  stderrChunks: { text: string },
): Promise<{ client: Client; close(): Promise<void> }> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entryPath, "--daemon", "--adapter", "mcp", "--vault", vault],
    stderr: "pipe",
  });
  transport.stderr!.setEncoding("utf8");
  transport.stderr!.on("data", (chunk: string) => {
    stderrChunks.text += chunk;
  });
  const client = new Client({ name: "f17-pipe-client", version: "0.0.0" });
  try{await client.connect(transport)}catch(error){await transport.close();throw error}
  return {
    client,
    close: async () => {
      await client.close();
    },
  };
}

function jsonPayload(content: Array<{ type: string; text: string }>): any {
  return JSON.parse(content[0]!.text);
}

async function startProductionHost(vault:string){
  const child=fork(join(here,'..','tools','mcp-gateway-production-host.ts'),[vault],{execPath:process.execPath,execArgv:[],stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
  const exited=once(child,'exit');let stderr='';child.stderr!.on('data',chunk=>{stderr+=String(chunk)});
  try{
    await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('gateway_host_start_timeout')),20000);child.once('message',message=>{clearTimeout(timer);assert.equal((message as any).ready,true);resolve()});child.once('error',error=>{clearTimeout(timer);reject(error)});child.once('exit',()=>{clearTimeout(timer);reject(new Error('gateway_host_exited_before_ready'))})});
  }catch(error){child.kill('SIGKILL');await exited;throw error}
  let closed=false;
  return{pid:child.pid!,stderr:()=>stderr,async close(){if(closed)return;closed=true;child.send('close');let timer:ReturnType<typeof setTimeout>|undefined;try{const result=await Promise.race([exited,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('gateway_host_shutdown_timeout'))},15000)})]);assert.equal(result[0],0,'real gateway host shuts down successfully')}finally{if(timer)clearTimeout(timer);await exited}}};
}

test('real gateway: actual NER and HTTP signature survive host restart; same SDK daemon receives exact signed output',async()=>{
 const vault=tempVault(),stderr={text:''};let first:Awaited<ReturnType<typeof startProductionHost>>|undefined,second:typeof first,session:Awaited<ReturnType<typeof connectThroughDaemon>>|undefined;
 try{
  const ordinaryParagraph='案件应当依法审理并作出裁判。';
  registerDoc(vault,TEXT+'\n'+ordinaryParagraph.repeat(5000));first=await startProductionHost(vault);session=await connectThroughDaemon(vault,stderr);
  const started=await sdkCall(session.client,'pii_start_redaction_for_review',{matterId:'gateway-production',mode:'full'});assert.equal(started.isError,false);const jobId=started.payload.jobId;
  await reviewThroughHttp(started.payload.reviewUrl);
  const jobDir=join(vault,'matters','gateway-production','jobs'),outputPath=join(jobDir,`${jobId}.sanitized.txt`),output=readFileSync(outputPath),mtime=statSync(outputPath).mtimeMs;
  assert.equal(JSON.parse(readFileSync(join(jobDir,`${jobId}.json`),'utf8')).state,'reviewing','restart before MCP adopts the actual signed publication');
  const firstPid=first.pid;await first.close();first=undefined;await wait(700);second=await startProductionHost(vault);assert.notEqual(second.pid,firstPid);
  const resumed=await sdkCall(session.client,'pii_resume_task',{jobId});assert.equal(resumed.isError,false);assert.equal(resumed.payload.state,'sanitized');
  const received=await sdkCall(session.client,'pii_receive_sanitized_document',{jobId});assert.equal(received.isError,false);assert.equal(Buffer.from(received.payload.document.text).equals(output),true);
  assert.ok(output.byteLength>200000,'actual signed document response spans named-pipe chunks');assert.equal(received.payload.document.text.endsWith(ordinaryParagraph.repeat(5000)),true);
  for(const value of [PHONE,ID,'林晓梅'])assert.equal(received.payload.document.text.includes(value),false);
  for(const value of ['四千五百元','2024年3月15日'])assert.equal(received.payload.document.text.includes(value),true);
  assert.equal(statSync(outputPath).mtimeMs,mtime);assert.equal((await sdkCall(session.client,'pii_receive_sanitized_document',{jobId})).payload.error.code,'job_already_received');
  assert.match(stderr.text,/pipe closed; reconnecting/);assert.equal(stderr.text.includes(readDiscovery(vault,'mcp').sessionSecret),false);
  for(const value of [PHONE,ID,'林晓梅'])assert.equal(stderr.text.includes(value),false);
  console.log(JSON.stringify({actualGatewayHostProcesses:2,actualNer:true,actualHttpReview:true,actualLocalSignature:true,sameOfficialSdkSessionAfterRestart:true,exactPublishedBytes:true,publicationNotRewritten:true}));
 }finally{try{await session?.close()}finally{try{await first?.close()}finally{try{await second?.close()}finally{rmSync(vault,{recursive:true,force:true})}}}}
});

// ── end-to-end: the full text-scrub chain over the pipe ─────────────────────

test("pipe daemon preserves delivery blocking when its actual NER is disabled", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    await withMcpGateway(vault, async (gateway) => {
      const stderr = { text: "" };
      const session = await connectThroughDaemon(vault, stderr);
      try {
        // The daemon reached the gateway through the ticket-22 gate: exactly
        // one credential handshake for this session.
        assert.equal(gateway.status().handshakesOk, 1);
        assert.equal(gateway.status().handshakesRejected, 0);

        // The whole face is on the pipe: same 13 pii_* tools as stdio.
        const tools = await session.client.listTools();
        assert.equal(tools.tools.length, 13);
        assert.ok(tools.tools.every((tool) => tool.name.startsWith("pii_")));

        const privateMarker='SYNTHETIC_PRIVATE_PARAMETER_SENTINEL';
        await assert.rejects(session.client.callTool({name:privateMarker,arguments:{}}),error=>error instanceof Error&&error.message.includes('unknown_tool')&&!error.message.includes(privateMarker));
        for(const arguments_ of [{matterId:'private-mode',mode:privateMarker},{matterId:privateMarker+'/'},{matterId:'private-category',categories:[privateMarker]},{matterId:'private-reference',documentRef:privateMarker}]){
          const rejected=await sdkCall(session.client,'pii_start_redaction',arguments_);assert.equal(rejected.isError,true);assert.equal(rejected.text.includes(privateMarker),false);
        }
        mkdirSync(join(vault,'matters','broken-ledger'),{recursive:true});writeFileSync(join(vault,'matters','broken-ledger','code-table.json'),privateMarker);
        const corrupt=await sdkCall(session.client,'pii_start_redaction',{matterId:'broken-ledger'});assert.equal(corrupt.isError,true);assert.equal(corrupt.text.includes(privateMarker),false);assert.equal(corrupt.text.includes(vault),false);

        // Full chain: start redaction → delivery check → receive. A pipe
        // request becomes a local MCP tool call; the result travels back.
        const started = await session.client.callTool({
          name: "pii_start_redaction",
          arguments: { matterId: "pipe1", mode: "partial" },
        });
        assert.notEqual(started.isError, true);
        const startPayload = jsonPayload(started.content);
        assert.equal(startPayload.state, "blocked");
        assert.equal(startPayload.counts.partialMask, 3);
        assert.equal(startPayload.byCategory.phone, 2);
        assert.equal(startPayload.deliveryAvailable, false);
        assert.ok(startPayload.delivery.reasons.includes("ner_disabled"));
        const jobId = startPayload.jobId;

        const checked = await session.client.callTool({ name: "pii_check_delivery", arguments: { jobId } });
        const checkPayload = jsonPayload(checked.content);
        assert.equal(checkPayload.status, "blocked");
        assert.deepEqual(checkPayload.gates, { privacy: "pass", integrity: "pass", utility: "pass" });

        const received = await session.client.callTool({
          name: "pii_receive_sanitized_document",
          arguments: { jobId },
        });
        const receivePayload = jsonPayload(received.content);
        assert.equal(received.isError, true);
        assert.equal(receivePayload.error.code, "delivery_blocked");
        assert.equal("document" in receivePayload, false);

        // Privacy discipline on the transport: no original surface and no
        // session secret anywhere in the daemon's diagnostics.
        const secret = readDiscovery(vault, "mcp").sessionSecret;
        assert.equal(stderr.text.includes(secret), false);
        for (const surface of [PHONE, ID]) {
          assert.equal(stderr.text.includes(surface), false);
        }
      } finally {
        await session.close();
      }
      await wait(100); // let the gateway observe the disconnect
      assert.ok(gateway.status().connections >= 1);
    });
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── the handshake gate still fronts the MCP face (ticket-22 regression) ─────

test("gate fronting MCP: cross-process mismatch and wrong secret are rejected, no MCP flows", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    await withMcpGateway(vault, async (gateway) => {
      const rejectedBefore = gateway.status().handshakesRejected;

      // Cross-process identity mismatch: a cli-declared connector process
      // holding the mcp adapter's discovery config — torn down at the
      // handshake, before any MCP line is forwarded.
      const bad = await spawnEntry(["--adapter", "cli", "--vault", vault, "--discovery", gateway.discoveryPath]);
      assert.equal(bad.status, 1, `mismatched entry must exit 1, got ${bad.status}`);
      const verdict = JSON.parse(bad.stdout.trim()) as { ok: boolean; error?: { code?: string } };
      assert.equal(verdict.ok, false);
      assert.equal(verdict.error?.code, "connector_mismatch");

      // Wrong secret: arbitrary-length and wrong-value both named.
      const record = readDiscovery(vault, "mcp");
      await assert.rejects(
        handshakeOnPipe(record.pipeName, { sessionSecret: "ff".repeat(32), adapter: "mcp" }),
        (error: unknown) => (error as { code?: string }).code === "session_secret_mismatch",
      );

      const after = gateway.status();
      assert.equal(after.handshakesRejected, rejectedBefore + 2);
      assert.equal(after.handshakesOk, 0, "no credential ever passed");
    });
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── key rotation with the MCP face mounted ──────────────────────────────────

test("key rotation over the pipe: stale secret rejected, fresh secret works, live session keeps serving", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    await withMcpGateway(vault, async (gateway) => {
      // First client: handshake + full scrub chain over the pipe.
      let firstClient:Client|undefined,secondClient:Client|undefined;
      try{
      const first = await connectMcpOverPipe({ vaultRoot: vault, adapter: "mcp" });
      firstClient = new Client({ name: "pre-rotation", version: "0.0.0" });
      await firstClient.connect(first.transport);
      const before = await firstClient.callTool({
        name: "pii_start_redaction",
        arguments: { matterId: "rot1", mode: "partial" },
      });
      assert.notEqual(before.isError, true);
      assert.equal(jsonPayload(before.content).state, "blocked");

      // Rotate: the discovery record gets a fresh secret.
      const oldSecret = first.discovery.sessionSecret;
      gateway.rotate();
      const rotated = readDiscovery(vault, "mcp");
      assert.notEqual(rotated.sessionSecret, oldSecret);
      assert.equal(gateway.status().rotations, 1);

      // A stale copy of the pre-rotation config dies at the handshake.
      await assert.rejects(
        handshakeOnPipe(rotated.pipeName, { sessionSecret: oldSecret, adapter: "mcp" }),
        (error: unknown) => (error as { code?: string }).code === "session_secret_mismatch",
      );

      // The already-authenticated connection keeps serving (the connection
      // itself is the capability — same semantics as ticket 22).
      const still = await firstClient.callTool({ name: "pii_get_capabilities", arguments: {} });
      assert.notEqual(still.isError, true);

      // A fresh connector reads the rotated record and runs the chain again.
      const second = await connectMcpOverPipe({ vaultRoot: vault, adapter: "mcp" });
      secondClient = new Client({ name: "post-rotation", version: "0.0.0" });
      await secondClient.connect(second.transport);
      const after = await secondClient.callTool({
        name: "pii_start_redaction",
        arguments: { matterId: "rot2", mode: "partial" },
      });
      assert.notEqual(after.isError, true);
      assert.equal(jsonPayload(after.content).state, "blocked");

      assert.equal(gateway.status().handshakesOk, 2);
      assert.equal(gateway.status().handshakesRejected, 1);
      }finally{try{await firstClient?.close()}finally{await secondClient?.close()}}
    });
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── 断线重连: the daemon survives a gateway restart ─────────────────────────

test("reconnect: gateway restart under a live daemon session — same stdio session keeps working", async () => {
  const vault = tempVault();
  const stderr = { text: "" };
  let session: { client: Client; close(): Promise<void> } | undefined;
  let firstGateway: GatewayHandle | undefined;
  let secondGateway: GatewayHandle | undefined;
  let secondCore: Awaited<ReturnType<typeof createMcpCore>> | undefined;
  let firstCore: Awaited<ReturnType<typeof createMcpCore>> | undefined;
  try {
    registerDoc(vault, TEXT);
    firstCore = createMcpCore({ vaultRoot: vault, ner: false });
    firstGateway = await startGateway({ vaultRoot: vault, adapter: "mcp", mcpCore: firstCore });

    session = await connectThroughDaemon(vault, stderr);
    const firstRun = await session.client.callTool({
      name: "pii_start_redaction",
      arguments: { matterId: "reconn1", mode: "partial" },
    });
    assert.notEqual(firstRun.isError, true);
    const firstPipe = readDiscovery(vault, "mcp").pipeName;

    // The pipe drops: gateway closes (discovery record removed with it).
    await firstGateway.close();
    await firstCore.close();
    await wait(700); // the daemon notices, logs, and keeps retrying

    // A NEW gateway for the same adapter: fresh pid, pipe name, secret.
    secondCore = createMcpCore({ vaultRoot: vault, ner: false });
    secondGateway = await startGateway({ vaultRoot: vault, adapter: "mcp", mcpCore: secondCore });
    const secondPipe = readDiscovery(vault, "mcp").pipeName;
    assert.notEqual(secondPipe, firstPipe, "the restart binds a fresh pipe");

    // The SAME stdio session (no client restart) works again — the daemon
    // re-read the discovery record, re-handshaked, and flushed the queue.
    const secondRun = await session.client.callTool({
      name: "pii_start_redaction",
      arguments: { matterId: "reconn2", mode: "partial" },
    });
    assert.notEqual(secondRun.isError, true);
    const payload = jsonPayload(secondRun.content);
    assert.equal(payload.state, "blocked");
    assert.equal(payload.byCategory.phone, 2);

    // Reconnect evidence, named on stderr: failed attempts + the new pipe.
    assert.match(stderr.text, /pipe closed; reconnecting/);
    assert.match(stderr.text, /connect failed: gateway_discovery_missing/);
    assert.match(stderr.text, new RegExp(secondPipe));
    assert.ok(secondGateway.status().handshakesOk >= 1, "the daemon re-handshaked the new gateway");
  } finally {
    const failures:unknown[]=[];
    for(const cleanup of [()=>session?.close(),()=>firstGateway?.close(),()=>secondGateway?.close(),()=>firstCore?.close(),()=>secondCore?.close()]){
      try{await cleanup()}catch(error){failures.push(error)}
    }
    rmSync(vault,{recursive:true,force:true});
    if(failures.length)throw new AggregateError(failures,'gateway_reconnect_cleanup_failed');
  }
});
