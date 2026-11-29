// Ticket-21 MCP face tests (protocol wire migrated to the official SDK in
// ticket F14): the stdio server boots and negotiates over the
// @modelcontextprotocol/sdk wire, the 13 pii_* tool schemas are listed, and
// every tool runs against SYNTHETIC material only. The privacy discipline is
// asserted, not just documented: responses carry categories/counts/ids/
// hashes — never original surfaces, never vault paths; restore answers
// counts only; errors are named; rounds + submission hashes guard the
// backfill; the result slot is answered once per round and replaced only
// through a new job. Bidirectional interoperability is proven with the SDK's
// official Client + StdioClientTransport driving the full chain.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { createMcpCore, loadCanon, toolNames, type McpCore } from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const stdioEntry = join(here, "..", "src", "mcp", "stdio.ts");

// Synthetic surfaces (invented values; the id carries a valid GB 11643 check
// digit because the merged canon enforces the checksum).
const PHONE = "13812345678";
const ID = "110105199003074210";
const NAME = "林晓梅";
const CASE_NO = "（2026）海民初1024号";
const MONEY = "人民币四千五百元";
const DATE = "2024年3月15日";
const TEXT =
  `原告${NAME}诉某公司。联系电话${PHONE}，备用电话${PHONE}；证件号${ID}；` +
  `案号${CASE_NO}。租金${MONEY}，签约日期${DATE}。`;
// The human-reviewed submission: rules-visible surfaces masked, keep facts
// (case number / money / legal date) untouched. With ner:false the name is
// not rule-detectable — the NER class owns it in production.
const SUBMITTED =
  `原告${NAME}诉某公司。联系电话138****5678，备用电话138****5678；证件号110105********4210；` +
  `案号${CASE_NO}。租金${MONEY}，签约日期${DATE}。`;

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function tempVault(): string {
  return mkdtempSync(join(tmpdir(), "lca-mcp-"));
}

function registerDoc(vault: string, content: string, fileName = "输入文档.txt"): void {
  mkdirSync(join(vault, "mcp", "workspace"), { recursive: true });
  writeFileSync(join(vault, "mcp", "workspace", fileName), content, "utf8");
}

function makeCore(vault: string): McpCore {
  return createMcpCore({ vaultRoot: vault, ner: false });
}

interface CallResult {
  isError: boolean;
  payload: any;
  text: string;
}

async function call(core: McpCore, name: string, args?: Record<string, unknown>): Promise<CallResult> {
  const result = await core.callTool(name, args);
  return {
    isError: result.isError === true,
    payload: JSON.parse(result.content[0]!.text),
    text: result.content[0]!.text,
  };
}

/** No original surface anywhere in a response payload. */
function assertNoSurfaces(text: string): void {
  for (const surface of [PHONE, ID, NAME]) {
    assert.equal(text.includes(surface), false, `response leaked an original surface (${surface.slice(0, 3)}…)` );
  }
}

// ── tool list / protocol ────────────────────────────────────────────────────

test("13 pii_* tools: exact de-branded set, schemas present", () => {
  const vault = tempVault();
  try {
    const core = makeCore(vault);
    const tools = core.listTools();
    assert.equal(tools.length, 13);
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [...toolNames()].sort());
    for (const tool of tools) {
      assert.match(tool.name, /^pii_/);
      assert.ok(tool.description.length > 10, `${tool.name} needs a description`);
      assert.equal((tool.inputSchema as { type?: string }).type, "object");
      const schema = tool.inputSchema as { required?: string[]; properties?: Record<string, unknown> };
      assert.ok(typeof schema.properties === "object" && schema.properties !== null);
      for (const required of schema.required ?? []) {
        assert.ok(required in schema.properties!, `${tool.name}: required ${required} must be declared`);
      }
    }
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("stdio server boots over the SDK wire: initialize negotiates, tools/list serves 13, ping answers", () => {
  const vault = tempVault();
  try {
    const lines = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "synthetic-client", version: "0.0.0" } },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }),
      "",
    ].join("\n");
    const run = spawnSync(process.execPath, [stdioEntry, "--no-ner"], {
      input: lines,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, LCA_VAULT_ROOT: vault },
    });
    assert.equal(run.status, 0, `stdio server exited ${run.status}: ${run.stderr}`);
    const responses = run.stdout.split("\n").filter((line) => line.trim().length > 0).map((line) => JSON.parse(line));
    const init = responses.find((message) => message.id === 1);
    assert.equal(init?.result?.protocolVersion, "2025-06-18");
    assert.equal(init?.result?.serverInfo?.name, "legal-cn-anonymizer");
    assert.match(String(init?.result?.instructions), /categories/i);
    assert.deepEqual(init?.result?.capabilities, { tools: { listChanged: false } });
    const list = responses.find((message) => message.id === 2);
    assert.equal(list?.result?.tools?.length, 13);
    assert.ok(list?.result?.tools?.every((tool: { name: string }) => tool.name.startsWith("pii_")));
    const pong = responses.find((message) => message.id === 3);
    assert.deepEqual(pong?.result, {});
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("protocol over the SDK wire: unknown version falls to latest, notifications stay silent, errors named", () => {
  const vault = tempVault();
  try {
    const lines = [
      // A version we don't know: the SDK negotiates its own latest.
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: { name: "synthetic-client", version: "0.0.0" } },
      }),
      // A legacy supported version: echoed back (the handshake contract).
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "synthetic-client", version: "0.0.0" } },
      }),
      // Notifications never answer.
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      // Unknown method: named -32601.
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "no/such" }),
      // Unknown tool: named -32602, never an empty success.
      JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "pii_nope" } }),
      // Malformed line: the SDK keeps serving; nothing lands on stdout.
      "not json",
      "",
    ].join("\n");
    const run = spawnSync(process.execPath, [stdioEntry, "--no-ner"], {
      input: lines,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, LCA_VAULT_ROOT: vault },
    });
    assert.equal(run.status, 0, `stdio server exited ${run.status}: ${run.stderr}`);
    const responses = run.stdout.split("\n").filter((line) => line.trim().length > 0).map((line) => JSON.parse(line));
    const unknownVersion = responses.find((message) => message.id === 1);
    assert.ok(typeof unknownVersion?.result?.protocolVersion === "string");
    assert.notEqual(unknownVersion.result.protocolVersion, "1999-01-01");
    const legacy = responses.find((message) => message.id === 2);
    assert.equal(legacy?.result?.protocolVersion, "2024-11-05");
    // Only requests answered — the notification produced no line.
    assert.equal(responses.length, 4);
    const methodError = responses.find((message) => message.id === 3);
    assert.equal(methodError?.error?.code, -32601);
    const toolError = responses.find((message) => message.id === 4);
    assert.equal(toolError?.error?.code, -32602);
    assert.match(String(toolError?.error?.message), /unknown_tool/);
    // The malformed line surfaced on stderr, stdout stayed protocol-pure.
    assert.match(String(run.stderr), /mcp protocol error/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── bidirectional interop: official SDK Client ↔ this server (ticket F14) ───

test("SDK official Client interop: handshake, tool list, scrub → delivery check full chain", async () => {
  const vault = tempVault();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [stdioEntry, "--no-ner"],
    env: { LCA_VAULT_ROOT: vault },
  });
  const client = new Client({ name: "official-sdk-interop", version: "0.0.0" });
  try {
    registerDoc(vault, TEXT);
    await client.connect(transport); // initialize handshake over the wire
    assert.equal(client.getServerVersion()?.name, "legal-cn-anonymizer");

    const tools = await client.listTools();
    assert.equal(tools.tools.length, 13);
    assert.ok(tools.tools.every((tool) => tool.name.startsWith("pii_")));

    const capabilities = await client.callTool({ name: "pii_get_capabilities", arguments: {} });
    const capabilitiesPayload = JSON.parse(capabilities.content[0]!.text);
    assert.equal(capabilitiesPayload.server.name, "legal-cn-anonymizer");
    assert.equal(capabilitiesPayload.restore.responseCarriesCountsOnly, true);

    // Full chain: scrub the registered document → delivery check → receive.
    const started = await client.callTool({
      name: "pii_start_redaction",
      arguments: { matterId: "sdk1", mode: "partial" },
    });
    assert.notEqual(started.isError, true); // success carries no isError on the wire
    const startPayload = JSON.parse(started.content[0]!.text);
    assert.equal(startPayload.state, "sanitized");
    assert.equal(startPayload.counts.partialMask, 3);
    assert.equal(startPayload.byCategory.phone, 2);
    assert.equal(startPayload.deliveryAvailable, true);
    const jobId = startPayload.jobId;

    const checked = await client.callTool({ name: "pii_check_delivery", arguments: { jobId } });
    const checkPayload = JSON.parse(checked.content[0]!.text);
    assert.equal(checkPayload.status, "pass");
    assert.deepEqual(checkPayload.gates, { privacy: "pass", integrity: "pass", utility: "pass" });
    assert.equal(checkPayload.residuals.ruleResidual, 0);

    const received = await client.callTool({ name: "pii_receive_sanitized_document", arguments: { jobId } });
    const receivePayload = JSON.parse(received.content[0]!.text);
    assert.equal(receivePayload.state, "delivered");
    assert.equal(receivePayload.document.sha256, startPayload.outputSha256);
    assert.equal(receivePayload.document.text.includes(PHONE), false);
    assert.equal(receivePayload.document.text.includes(ID), false);

    // Unknown tool through the official client: the named protocol error
    // surfaces as a thrown McpError with code -32602.
    let thrown: unknown;
    try {
      await client.callTool({ name: "pii_nope", arguments: {} });
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof Error);
    assert.equal((thrown as { code?: number }).code, -32602);
    assert.match(String((thrown as Error).message), /unknown_tool/);
  } finally {
    await client.close().catch(() => {});
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── capability query: no private parameters ─────────────────────────────────

test("pii_get_capabilities: categories only, no vault/model/session material", async () => {
  const vault = tempVault();
  try {
    const core = makeCore(vault);
    const { payload, text } = await call(core, "pii_get_capabilities");
    assert.equal(payload.server.name, "legal-cn-anonymizer");
    assert.ok(Array.isArray(payload.categories) && payload.categories.length > 10);
    for (const category of payload.categories) {
      assert.ok(typeof category.key === "string" && typeof category.label === "string");
      assert.ok(["replace", "mask", "keep"].includes(category.track));
    }
    assert.deepEqual(payload.contextDiscipline.aiContextForbidden, [
      "party names",
      "document names",
      "file paths",
      "document content",
      "chat titles",
    ]);
    assert.equal(payload.restore.responseCarriesCountsOnly, true);
    assert.equal(payload.contextDiscipline.maskedClassesNotRestorable, true);
    // No private parameters: the absolute vault path never appears.
    assert.equal(text.includes(vault), false, "capability response leaked the vault path");
    assert.equal("vaultRoot" in payload, false);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── direct redaction → delivery → restore ───────────────────────────────────

test("pii_start_redaction (partial): sanitized counts by category, no surfaces out", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core = makeCore(vault);
    const { isError, payload, text } = await call(core, "pii_start_redaction", { matterId: "mcp1", mode: "partial" });
    assert.equal(isError, false);
    assert.equal(payload.state, "sanitized");
    assert.match(String(payload.jobId), /^job_[0-9a-f]{18}$/);
    assert.equal(payload.counts.partialMask, 3); // phone x2 + id
    assert.ok(payload.counts.keep >= 1); // keep-track facts stay (case number here)
    assert.equal(payload.byCategory.phone, 2);
    assert.equal(payload.byCategory.id_card, 1);
    assert.equal(payload.verify.status, "pass");
    assert.equal(payload.deliveryAvailable, true);
    assert.match(String(payload.outputSha256), /^[0-9a-f]{64}$/);
    assertNoSurfaces(text);
    // The deliverable on disk is sanitized (server-side check, local side).
    const sanitized = readFileSync(
      join(vault, "matters", "mcp1", "jobs", `${payload.jobId}.sanitized.txt`),
      "utf8",
    );
    assert.equal(sanitized.includes(PHONE), false);
    assert.equal(sanitized.includes(ID), false);
    assert.ok(sanitized.includes(CASE_NO), "keep-track facts stay");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("categories scope the reported counts; unknown/disabled categories are named errors", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core = makeCore(vault);
    const { payload } = await call(core, "pii_start_redaction", {
      matterId: "mcp1",
      mode: "partial",
      categories: ["phone"],
    });
    assert.deepEqual(Object.keys(payload.byCategory), ["phone"]);
    assert.equal(payload.byCategory.phone, 2);
    assert.equal(payload.counts.partialMask, 3, "sanitization itself is untouched by the report filter");

    const unknown = await call(core, "pii_start_redaction", { matterId: "mcp1", categories: ["banana_type"] });
    assert.equal(unknown.isError, true);
    assert.equal(unknown.payload.error.code, "category_unknown");

    const disabledKey = [...loadCanon().categories.values()].find((category) => !category.enabled)!.key;
    const disabled = await call(core, "pii_start_redaction", { matterId: "mcp1", categories: [disabledKey] });
    assert.equal(disabled.isError, true);
    assert.equal(disabled.payload.error.code, "category_disabled");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("pii_receive_sanitized_document: deliverable + hash binding, one receive per round", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core = makeCore(vault);
    const started = await call(core, "pii_start_redaction", { matterId: "mcp1", mode: "partial" });
    const jobId = started.payload.jobId;

    const received = await call(core, "pii_receive_sanitized_document", { jobId });
    assert.equal(received.isError, false);
    assert.equal(received.payload.state, "delivered");
    assert.equal(received.payload.roundId, 1);
    assert.equal(received.payload.document.sha256, started.payload.outputSha256);
    assert.equal(received.payload.document.text, readFileSync(join(vault, "matters", "mcp1", "jobs", `${jobId}.sanitized.txt`), "utf8"));
    assert.equal(received.payload.document.text.includes(PHONE), false);
    assert.equal(received.payload.document.text.includes(ID), false);
    // The wrapper fields carry counts/ids/hashes only (the deliverable text
    // itself is the sanitized payload — rules-visible surfaces are gone;
    // the NER-class name is undetectable with ner:false, so it stays).
    const wrapper = JSON.stringify({ ...received.payload, document: undefined });
    assertNoSurfaces(wrapper);

    // Anti-double-backfill: the slot answered once; replace = new job id.
    const again = await call(core, "pii_receive_sanitized_document", { jobId });
    assert.equal(again.isError, true);
    assert.equal(again.payload.error.code, "job_already_received");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("pii_check_delivery: three gates over the stored receipt", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core = makeCore(vault);
    const started = await call(core, "pii_start_redaction", { matterId: "mcp1", mode: "partial" });
    const checked = await call(core, "pii_check_delivery", { jobId: started.payload.jobId });
    assert.equal(checked.isError, false);
    assert.equal(checked.payload.status, "pass");
    assert.deepEqual(checked.payload.gates, { privacy: "pass", integrity: "pass", utility: "pass" });
    assert.equal(checked.payload.residuals.ruleResidual, 0);
    assert.equal(checked.payload.residuals.ledgerSurfaceResidual, 0);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("restore answers counts only; mask track is irreversible by declaration", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core = makeCore(vault);
    const maskedJob = await call(core, "pii_start_redaction", { matterId: "mcp1", mode: "partial" });
    const maskedRestore = await call(core, "pii_start_restoration", { jobId: maskedJob.payload.jobId });
    assert.equal(maskedRestore.isError, false);
    assert.equal(maskedRestore.payload.restored, 0, "mask track is not restorable");
    assert.deepEqual(maskedRestore.payload.irreversible, ["partialMask", "fullMask", "erase"]);
    assertNoSurfaces(maskedRestore.text);

    // Alias job: replace track, reversible through the shared code table.
    const aliasJob = await call(core, "pii_start_redaction", { matterId: "mcp2", mode: "alias" });
    const restore = await call(core, "pii_start_restoration", { jobId: aliasJob.payload.jobId });
    assert.equal(restore.isError, false);
    assert.equal(restore.payload.restored, 3); // phone x2 + id, one code each surface
    assert.equal(restore.payload.leftover, 0);
    assertNoSurfaces(restore.text);
    assert.equal(restore.text.includes("note"), true, "the counts-only note travels with the answer");

    // The restored content stays inside the vault boundary (server-side).
    const restoredPath = join(vault, "matters", "mcp2", "jobs", `${aliasJob.payload.jobId}.restored.txt`);
    assert.equal(existsSync(restoredPath), true);
    assert.equal(readFileSync(restoredPath, "utf8").includes(PHONE), true);

    const opened = await call(core, "pii_open_restore", { jobId: aliasJob.payload.jobId });
    assert.equal(opened.payload.state, "restored");
    assert.equal(opened.payload.restoredCount, 3);
    assert.equal(opened.payload.leftoverCount, 0);
    assert.equal(opened.text.includes(PHONE), false, "open_restore carries no content");
    assert.equal(opened.text.includes(vault), false, "no vault path in the answer");

    const completion = await call(core, "pii_check_restore_completion", { jobId: aliasJob.payload.jobId });
    assert.equal(completion.payload.restore.completed, true);
    assert.equal(completion.payload.restore.restoredCount, 3);

    const redo = await call(core, "pii_start_restoration", { jobId: aliasJob.payload.jobId });
    assert.equal(redo.isError, true);
    assert.equal(redo.payload.error.code, "restore_already_done");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("batch jobs on one matter share one restorable mapping (derived report reuses the pseudonym table)", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core = makeCore(vault);
    const first = await call(core, "pii_start_redaction", { matterId: "mcp2", mode: "alias" });
    const second = await call(core, "pii_start_redaction", { matterId: "mcp2", mode: "alias" });
    assert.notEqual(first.payload.jobId, second.payload.jobId);
    const firstText = readFileSync(join(vault, "matters", "mcp2", "jobs", `${first.payload.jobId}.sanitized.txt`), "utf8");
    const secondText = readFileSync(join(vault, "matters", "mcp2", "jobs", `${second.payload.jobId}.sanitized.txt`), "utf8");
    const code = firstText.match(/<[^<>]+>/)?.[0];
    assert.ok(code, "alias mode renders a code");
    assert.equal(secondText.includes(code), true, "the second job reuses the same pseudonym");
    const restore = await call(core, "pii_start_restoration", { jobId: second.payload.jobId });
    assert.equal(restore.payload.restored, 3, "the shared table restores the derived report");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── review flow: rounds + submission hash discipline ────────────────────────

test("review flow: panel opens, submission guards (hash/round/residual/utility), receive", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core = makeCore(vault);
    const started = await call(core, "pii_start_redaction_for_review", { matterId: "mcp3" });
    assert.equal(started.isError, false);
    const jobId = started.payload.jobId;
    assert.equal(started.payload.state, "reviewing");
    // phone x2 + id + case number + money + legal date (money/date are core
    // keep-track classification rows, default-on since ticket F2)
    assert.equal(started.payload.spanTotal, 6);
    assert.equal(started.payload.byType.phone, 2);
    assert.match(String(started.payload.reviewUrl), /^http:\/\/127\.0\.0\.1:\d+$/);
    assertNoSurfaces(started.text);

    const progress = await call(core, "pii_continue_review", { jobId });
    assert.equal(progress.payload.byStatus.active, 6);
    assert.equal(progress.payload.applied, false);
    assertNoSurfaces(progress.text);

    // round mismatch → named
    const badRound = await call(core, "pii_submit_reviewed_document", {
      jobId,
      roundId: 99,
      sanitizedText: SUBMITTED,
      contentSha256: sha256(SUBMITTED),
    });
    assert.equal(badRound.payload.error.code, "round_mismatch");
    // hash mismatch → named (anti-tamper)
    const badHash = await call(core, "pii_submit_reviewed_document", {
      jobId,
      roundId: 1,
      sanitizedText: SUBMITTED,
      contentSha256: sha256("其他内容"),
    });
    assert.equal(badHash.payload.error.code, "submission_hash_mismatch");
    // original surfaces in the submission → named rejection, counts only
    const leaky = await call(core, "pii_submit_reviewed_document", {
      jobId,
      roundId: 1,
      sanitizedText: TEXT,
      contentSha256: sha256(TEXT),
    });
    assert.equal(leaky.isError, true);
    assert.equal(leaky.payload.error.code, "submit_residual_detected");
    assert.equal(leaky.text.includes(PHONE), false, "the rejection carries counts, not surfaces");
    // facts altered (money dropped) → named
    const factDropped = await call(core, "pii_submit_reviewed_document", {
      jobId,
      roundId: 1,
      sanitizedText: SUBMITTED.replace(`租金${MONEY}，`, ""),
      contentSha256: sha256(SUBMITTED.replace(`租金${MONEY}，`, "")),
    });
    assert.equal(factDropped.payload.error.code, "submission_utility_invariant_failed");

    const accepted = await call(core, "pii_submit_reviewed_document", {
      jobId,
      roundId: 1,
      sanitizedText: SUBMITTED,
      contentSha256: sha256(SUBMITTED),
    });
    assert.equal(accepted.isError, false);
    assert.equal(accepted.payload.state, "sanitized");
    assert.equal(accepted.payload.outputSha256, sha256(SUBMITTED));
    assert.equal(accepted.payload.residualScan.ruleResidual, 0);
    // anti-double-backfill
    const again = await call(core, "pii_submit_reviewed_document", {
      jobId,
      roundId: 1,
      sanitizedText: SUBMITTED,
      contentSha256: sha256(SUBMITTED),
    });
    assert.equal(again.payload.error.code, "round_already_submitted");

    const checked = await call(core, "pii_check_delivery", { jobId });
    assert.equal(checked.payload.status, "pass");
    assert.equal(checked.payload.gates.integrity, "skipped_submission_path");
    assert.equal(checked.payload.gates.privacy, "pass");

    const received = await call(core, "pii_receive_sanitized_document", { jobId });
    assert.equal(received.payload.document.text, SUBMITTED);
    assert.equal(received.payload.state, "delivered");

    await core.close();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("panel-side apply is adopted by the job (continue picks it up)", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core = makeCore(vault);
    const started = await call(core, "pii_start_redaction_for_review", { matterId: "mcp4" });
    const jobId = started.payload.jobId;
    const reviewUrl = started.payload.reviewUrl as string;

    const applied = await fetch(`${reviewUrl}/api/apply`, {
      method: "POST",
      headers: { "x-lca-review": "1" },
      body: "{}",
    });
    assert.equal(applied.status, 200);

    const progress = await call(core, "pii_continue_review", { jobId });
    assert.equal(progress.payload.state, "sanitized", "the panel apply is adopted");
    assert.equal(progress.payload.applied, true);
    assert.match(String(progress.payload.outputSha256), /^[0-9a-f]{64}$/);

    const received = await call(core, "pii_receive_sanitized_document", { jobId });
    assert.equal(received.isError, false);
    assert.equal(received.payload.document.text.includes(PHONE), false);
    await core.close();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── saved settings / resume ─────────────────────────────────────────────────

test("pii_list_saved_settings: matter stats and workspace bookkeeping, counts only", async () => {
  const vault = tempVault();
  try {
    const core = makeCore(vault);
    const empty = await call(core, "pii_list_saved_settings");
    assert.deepEqual(empty.payload.matters, []);

    registerDoc(vault, TEXT);
    await call(core, "pii_start_redaction", { matterId: "mcp1", mode: "partial" });
    await call(core, "pii_start_redaction", { matterId: "mcp2", mode: "alias" });
    const listed = await call(core, "pii_list_saved_settings");
    const mcp1 = listed.payload.matters.find((matter: { matterId: string }) => matter.matterId === "mcp1");
    const mcp2 = listed.payload.matters.find((matter: { matterId: string }) => matter.matterId === "mcp2");
    assert.equal(mcp1.jobs, 1);
    assert.ok(mcp1.maskRecords >= 1);
    assert.ok(mcp2.codeEntries >= 2);
    assert.equal(listed.payload.workspace.documents, 1);
    assertNoSurfaces(listed.text);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("pii_resume_task: persisted jobs reload across processes; review re-opens; locks release", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core1 = makeCore(vault);
    const direct = await call(core1, "pii_start_redaction", { matterId: "mcp5", mode: "partial" });
    const review = await call(core1, "pii_start_redaction_for_review", { matterId: "mcp6" });
    const directId = direct.payload.jobId;
    const reviewId = review.payload.jobId;
    // The job record is metadata-only — no surfaces on disk in the record.
    const recordText = readFileSync(join(vault, "matters", "mcp6", "jobs", `${reviewId}.json`), "utf8");
    assertNoSurfaces(recordText);
    await core1.close();

    const core2 = makeCore(vault);
    const resumed = await call(core2, "pii_resume_task", { jobId: directId });
    assert.equal(resumed.isError, false);
    assert.equal(resumed.payload.state, "sanitized");
    assert.equal(resumed.payload.matterId, "mcp5");

    const resumedReview = await call(core2, "pii_resume_task", { jobId: reviewId });
    assert.equal(resumedReview.payload.state, "reviewing");
    assert.equal(resumedReview.payload.resumed, true);
    assert.match(String(resumedReview.payload.reviewUrl), /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.notEqual(resumedReview.payload.reviewUrl, review.payload.reviewUrl, "a fresh panel opens");
    await core2.close();

    // Locks release on close — the next process takes the matter cleanly.
    assert.equal(existsSync(join(vault, "matters", "mcp6", "lock.json")), false);
    const unknown = await call(core2, "pii_resume_task", { jobId: "job_000000000000000000" });
    assert.equal(unknown.isError, true);
    assert.equal(unknown.payload.error.code, "job_not_found");
    await core2.close();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── named errors: no silent degradation ─────────────────────────────────────

test("named errors: every missing precondition answers a code, never an empty success", async () => {
  const vault = tempVault();
  try {
    const core = makeCore(vault);
    // empty workspace
    let result = await call(core, "pii_start_redaction", { matterId: "m1" });
    assert.equal(result.payload.error.code, "workspace_empty");
    // two docs, no ref
    registerDoc(vault, "合成文本甲。", "甲.txt");
    registerDoc(vault, "合成文本乙。", "乙.txt");
    result = await call(core, "pii_start_redaction", { matterId: "m1" });
    assert.equal(result.payload.error.code, "workspace_ambiguous");
    // bogus ref
    result = await call(core, "pii_start_redaction", { matterId: "m1", documentRef: "doc_0123456789abcdef" });
    assert.equal(result.payload.error.code, "workspace_document_not_found");
    // bad mode
    result = await call(core, "pii_start_redaction", { matterId: "m1", documentRef: "doc_" + sha256("合成文本甲。").slice(0, 16), mode: "banana" });
    assert.equal(result.payload.error.code, "mode_unknown");
    // traversal matter id
    result = await call(core, "pii_start_redaction", { matterId: "../evil" });
    assert.equal(result.payload.error.code, "ledger_bad_matter_id");
    // unknown jobs
    for (const tool of ["pii_receive_sanitized_document", "pii_check_delivery", "pii_start_restoration", "pii_open_restore", "pii_check_restore_completion"]) {
      result = await call(core, tool, { jobId: "job_000000000000000000" });
      assert.equal(result.payload.error.code, "job_not_found", tool);
    }
    result = await call(core, "pii_continue_review", { jobId: "job_000000000000000000" });
    assert.equal(result.payload.error.code, "job_session_closed_use_resume");
    // missing argument
    result = await call(core, "pii_start_redaction", {});
    assert.equal(result.payload.error.code, "missing_argument");
    assert.equal(result.isError, true);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});
