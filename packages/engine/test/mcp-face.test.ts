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
import { test,after } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { createMcpCore, loadCanon, toolNames, type McpCore } from "../src/index.ts";
import {connectProductionMcp,sdkCall,reviewThroughHttp} from "../tools/mcp-production-fixture.ts";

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

const liveCores=new Set<McpCore>();
const liveSdk=new Map<Client,{vault:string;connection:Awaited<ReturnType<typeof connectProductionMcp>>}>();
async function makeReviewCore(vault:string):Promise<Client>{const connection=await connectProductionMcp(vault);liveSdk.set(connection.client,{vault,connection});return connection.client;}
async function disposeVault(vault:string){const closing:Promise<void>[]=[];for(const [client,value]of liveSdk)if(value.vault===vault){closing.push(value.connection.close());liveSdk.delete(client);}for(const core of liveCores)if(core.vaultRoot===vault){closing.push(core.close());liveCores.delete(core);}const settled=await Promise.allSettled(closing);rmSync(vault,{recursive:true,force:true});const failed=settled.find(result=>result.status==='rejected');if(failed?.status==='rejected')throw failed.reason;}

function makeCore(vault: string): McpCore {
  const core=createMcpCore({ vaultRoot: vault, ner: false });liveCores.add(core);return core;
}

interface CallResult {
  isError: boolean;
  payload: any;
  text: string;
}

async function call(core: McpCore|Client, name: string, args?: Record<string, unknown>): Promise<CallResult> {
  if(core instanceof Client)return sdkCall(core,name,args);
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

test("13 pii_* tools: exact de-branded set, schemas present", async () => {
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
    await disposeVault(vault);
  }
});

test("stdio server boots over the SDK wire: initialize negotiates, tools/list serves 13, ping answers", async () => {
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
    await disposeVault(vault);
  }
});

test("protocol over the SDK wire: unknown version falls to latest, notifications stay silent, errors named", async () => {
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
      JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "SYNTHETIC_PRIVATE_TOOL_SENTINEL" } }),
      // Malformed line: the SDK keeps serving; nothing lands on stdout.
      "SYNTHETIC_PRIVATE_PARSE_SENTINEL",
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
    assert.match(String(run.stderr), /mcp_protocol_error/);
    for(const marker of ['SYNTHETIC_PRIVATE_TOOL_SENTINEL','SYNTHETIC_PRIVATE_PARSE_SENTINEL',vault]){
      assert.equal((run.stdout+run.stderr).includes(marker),false);
    }
  } finally {
    await disposeVault(vault);
  }
});

// ── bidirectional interop: official SDK Client ↔ this server (ticket F14) ───

test("SDK official Client: actual NER + HTTP confirmation + signed delivery + named protocol errors", async () => {
 const vault=tempVault();let connection:Awaited<ReturnType<typeof connectProductionMcp>>|undefined;
 try{registerDoc(vault,TEXT);connection=await connectProductionMcp(vault);const client=connection.client;assert.equal(client.getServerVersion()?.name,'legal-cn-anonymizer');assert.equal((await client.listTools()).tools.length,13);
 const started=await sdkCall(client,'pii_start_redaction_for_review',{matterId:'sdk1',mode:'full'});assert.equal(started.isError,false);assertNoSurfaces(started.text);
 const premature=await sdkCall(client,'pii_receive_sanitized_document',{jobId:started.payload.jobId});assert.equal(premature.isError,true);
 const applied=await reviewThroughHttp(started.payload.reviewUrl);const adopted=await sdkCall(client,'pii_continue_review',{jobId:started.payload.jobId});assert.equal(adopted.payload.state,'sanitized');
 const checked=await sdkCall(client,'pii_check_delivery',{jobId:started.payload.jobId});assert.equal(checked.payload.status,'pass');assert.deepEqual(checked.payload.gates,{privacy:'pass',integrity:'pass',utility:'pass'});
 const received=await sdkCall(client,'pii_receive_sanitized_document',{jobId:started.payload.jobId});assert.equal(received.isError,false);assert.equal(received.payload.document.text,applied.text);assertNoSurfaces(received.payload.document.text);assert.equal(received.payload.document.sha256,sha256(applied.text));
 let thrown:any;try{await client.callTool({name:'pii_nope',arguments:{}})}catch(error){thrown=error}assert.equal(thrown?.code,-32602);
 }finally{await connection?.close();await disposeVault(vault)}
});

test("ner:false direct rendering stays blocked and has no deliverable, restore or forged submission",async()=>{
 const vault=tempVault(),core=makeCore(vault);
 try{registerDoc(vault,TEXT);const started=await call(core,'pii_start_redaction',{matterId:'blocked',mode:'partial'});assert.equal(started.isError,false);assert.equal(started.payload.state,'blocked');assert.equal(started.payload.deliveryAvailable,false);assert.equal(started.payload.delivery.status,'blocked');assertNoSurfaces(started.text);
 assert.equal(existsSync(join(vault,'matters','blocked','jobs',`${started.payload.jobId}.sanitized.txt`)),false);
 const checked=await call(core,'pii_check_delivery',{jobId:started.payload.jobId});assert.equal(checked.payload.status,'blocked');
 for(const name of ['pii_receive_sanitized_document','pii_start_restoration']){const denied=await call(core,name,{jobId:started.payload.jobId});assert.equal(denied.isError,true);assertNoSurfaces(denied.text)}
 const review=await call(core,'pii_start_redaction_for_review',{matterId:'unsigned',mode:'full'});const forged=await call(core,'pii_submit_reviewed_document',{jobId:review.payload.jobId,sanitizedText:'fabricated reviewed output',contentSha256:sha256('fabricated reviewed output'),roundId:1});assert.equal(forged.payload.error.code,'review_approval_required');
 }finally{await disposeVault(vault)}
});

async function actualReviewedJob(core:McpCore|Client,matterId:string,mode='full'){
 const started=await call(core,'pii_start_redaction_for_review',{matterId,mode});assert.equal(started.isError,false);assert.equal(started.payload.state,'reviewing');const applied=await reviewThroughHttp(started.payload.reviewUrl);
 const adopted=await call(core,'pii_continue_review',{jobId:started.payload.jobId});assert.equal(adopted.payload.state,'sanitized');assert.equal(adopted.payload.applied,true);return{started,applied,adopted,jobId:started.payload.jobId as string};
}

test("actual signed review delivery preserves all three gates and answers once per round",async()=>{
 const vault=tempVault(),core=await makeReviewCore(vault);
 try{registerDoc(vault,TEXT);const job=await actualReviewedJob(core,'delivery');assertNoSurfaces(job.started.text);assertNoSurfaces(job.adopted.text);
 const check=await call(core,'pii_check_delivery',{jobId:job.jobId});assert.equal(check.payload.status,'pass');assert.deepEqual(check.payload.gates,{privacy:'pass',integrity:'pass',utility:'pass'});assert.equal(check.payload.residuals.ruleResidual,0);assert.equal(check.payload.residuals.ledgerSurfaceResidual,0);
 const received=await call(core,'pii_receive_sanitized_document',{jobId:job.jobId});assert.equal(received.isError,false);assert.equal(received.payload.state,'delivered');assert.equal(received.payload.roundId,1);assert.equal(received.payload.document.text,job.applied.text);assert.equal(received.payload.document.sha256,sha256(job.applied.text));assertNoSurfaces(received.payload.document.text);assertNoSurfaces(JSON.stringify({...received.payload,document:undefined}));
 const again=await call(core,'pii_receive_sanitized_document',{jobId:job.jobId});assert.equal(again.payload.error.code,'job_already_received');
 }finally{await disposeVault(vault)}
});

test("real reviewed masks stay irreversible and real reviewed aliases restore locally with counts-only responses",async()=>{
 const vault=tempVault(),core=await makeReviewCore(vault);
 try{registerDoc(vault,TEXT);const masked=await actualReviewedJob(core,'masked','full'),maskedRestore=await call(core,'pii_start_restoration',{jobId:masked.jobId});assert.equal(maskedRestore.isError,false);assert.equal(maskedRestore.payload.restored,0);assert.deepEqual(maskedRestore.payload.irreversible,['partialMask','fullMask','erase']);assertNoSurfaces(maskedRestore.text);
 const alias=await actualReviewedJob(core,'alias','alias'),restored=await call(core,'pii_start_restoration',{jobId:alias.jobId});assert.equal(restored.isError,false);assert.ok(restored.payload.restored>=3);assert.equal(restored.payload.leftover,0);assertNoSurfaces(restored.text);assert.equal(readFileSync(join(vault,'matters','alias','jobs',`${alias.jobId}.restored.txt`),'utf8')===TEXT,true,'all original synthetic text restored exactly');
 const opened=await call(core,'pii_open_restore',{jobId:alias.jobId});assert.equal(opened.payload.state,'restored');assert.equal(opened.payload.restoredCount,restored.payload.restored);assert.equal(opened.text.includes(vault),false);assertNoSurfaces(opened.text);
 const completed=await call(core,'pii_check_restore_completion',{jobId:alias.jobId});assert.equal(completed.payload.restore.completed,true);assert.equal(completed.payload.restore.restoredCount,restored.payload.restored);assert.equal((await call(core,'pii_start_restoration',{jobId:alias.jobId})).payload.error.code,'restore_already_done');
 }finally{await disposeVault(vault)}
});

test("real reviewed batch jobs share the same restorable mapping",async()=>{
 const vault=tempVault(),core=await makeReviewCore(vault);
 try{registerDoc(vault,TEXT);const first=await actualReviewedJob(core,'batch','alias'),second=await actualReviewedJob(core,'batch','alias');assert.notEqual(first.jobId,second.jobId);assert.equal(first.applied.text,second.applied.text);const code=first.applied.text.match(/<[^<>]+>/)?.[0];assert.ok(code);assert.ok(second.applied.text.includes(code));const restored=await call(core,'pii_start_restoration',{jobId:second.jobId});assert.equal(restored.isError,false);assert.equal(readFileSync(join(vault,'matters','batch','jobs',`${second.jobId}.restored.txt`),'utf8')===TEXT,true,'shared ledger restores all original synthetic text');
 }finally{await disposeVault(vault)}
});

test("real signed review submission rejects unsigned/round/hash/bytes/fact changes and accepts only approved bytes",async()=>{
 const vault=tempVault(),core=await makeReviewCore(vault);
 try{registerDoc(vault,TEXT);const started=await call(core,'pii_start_redaction_for_review',{matterId:'submitted',mode:'full'}),jobId=started.payload.jobId;assert.equal(started.isError,false);assert.equal(started.payload.byType.phone,2);assertNoSurfaces(started.text);
 const progress=await call(core,'pii_continue_review',{jobId});assert.equal(progress.payload.applied,false);assert.ok(progress.payload.byStatus.active>0);
 const unsigned=await call(core,'pii_submit_reviewed_document',{jobId,roundId:1,sanitizedText:'fabricated',contentSha256:sha256('fabricated')});assert.equal(unsigned.payload.error.code,'review_approval_required');
 const applyBeforeConfirmation=await fetch(started.payload.reviewUrl+'/api/apply',{method:'POST',headers:{'x-lca-review':'1'},body:'{}'});await applyBeforeConfirmation.arrayBuffer();assert.equal(applyBeforeConfirmation.status,422);
 const applied=await reviewThroughHttp(started.payload.reviewUrl);const output=applied.text;
 const wrongRound=await call(core,'pii_submit_reviewed_document',{jobId,roundId:99,sanitizedText:output,contentSha256:sha256(output)});assert.equal(wrongRound.payload.error.code,'round_mismatch');
 for(const changed of [TEXT,output+'tamper',output.replace(MONEY,'')]){const denied=await call(core,'pii_submit_reviewed_document',{jobId,roundId:1,sanitizedText:changed,contentSha256:sha256(changed)});assert.equal(denied.payload.error.code,'submission_approval_mismatch');assertNoSurfaces(denied.text)}
 const wrongHash=await call(core,'pii_submit_reviewed_document',{jobId,roundId:1,sanitizedText:output,contentSha256:sha256('different')});assert.equal(wrongHash.payload.error.code,'submission_approval_mismatch');
 const accepted=await call(core,'pii_submit_reviewed_document',{jobId,roundId:1,sanitizedText:output,contentSha256:sha256(output)});assert.equal(accepted.isError,false);assert.equal(accepted.payload.state,'sanitized');assert.equal(accepted.payload.outputSha256,sha256(output));
 const duplicate=await call(core,'pii_submit_reviewed_document',{jobId,roundId:1,sanitizedText:output,contentSha256:sha256(output)});assert.equal(duplicate.payload.error.code,'round_already_submitted');
 const check=await call(core,'pii_check_delivery',{jobId});assert.equal(check.payload.gates.integrity,'pass');const received=await call(core,'pii_receive_sanitized_document',{jobId});assert.equal(received.payload.document.text,output);assertNoSurfaces(output);
 }finally{await disposeVault(vault)}
});

test("unsigned review resumes across processes, stays undeliverable and releases its matter lock",async()=>{
 const vault=tempVault();
 try{registerDoc(vault,TEXT);const one=makeCore(vault),review=await call(one,'pii_start_redaction_for_review',{matterId:'resume'});const record=readFileSync(join(vault,'matters','resume','jobs',`${review.payload.jobId}.json`),'utf8');assertNoSurfaces(record);await one.close();const two=makeCore(vault),resumed=await call(two,'pii_resume_task',{jobId:review.payload.jobId});assert.equal(resumed.payload.state,'reviewing');assert.equal(resumed.payload.resumed,true);assert.notEqual(resumed.payload.reviewUrl,review.payload.reviewUrl);assert.equal((await call(two,'pii_receive_sanitized_document',{jobId:review.payload.jobId})).isError,true);await two.close();
 const three=makeCore(vault),again=await call(three,'pii_resume_task',{jobId:review.payload.jobId});assert.equal(again.payload.state,'reviewing');assert.equal((await call(three,'pii_resume_task',{jobId:'job_000000000000000000'})).payload.error.code,'job_not_found');
 }finally{await disposeVault(vault)}
});

test("same matter concurrent review starts admit one session and reject the other as busy",async()=>{
 const vault=tempVault(),core=makeCore(vault);try{registerDoc(vault,TEXT);const replies=await Promise.all([1,2].map(()=>call(core,'pii_start_redaction_for_review',{matterId:'concurrent'})));assert.equal(replies.filter(reply=>!reply.isError).length,1);assert.equal(replies.find(reply=>reply.isError)!.payload.error.code,'matter_busy');assert.equal(core.openReviewJobs().length,1);}finally{await disposeVault(vault)}
});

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
    await disposeVault(vault);
  }
});

// ── direct redaction → delivery → restore ───────────────────────────────────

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
    await disposeVault(vault);
  }
});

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
    await disposeVault(vault);
  }
});

test("close drains an accepted review before releasing its panel and matter lock", async () => {
  const vault = tempVault();
  try {
    registerDoc(vault, TEXT);
    const core = makeCore(vault);
    const pending = call(core, "pii_start_redaction_for_review", { matterId: "drain" });
    await core.close();
    const review = await pending;
    assert.equal(review.isError, false);
    assert.deepEqual(core.openReviewJobs(), []);
    assert.equal(existsSync(join(vault, ".locks", "drain.json")), false);
    assert.equal((await call(core, "pii_list_saved_settings")).payload.error.code, "mcp_closing");
    const next = makeCore(vault);
    assert.equal((await call(next, "pii_continue_review", { jobId: review.payload.jobId })).payload.error.code, "job_session_closed_use_resume");
    assert.equal((await call(next, "pii_resume_task", { jobId: review.payload.jobId })).payload.state, "reviewing");
  } finally { await disposeVault(vault); }
});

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
    assert.equal(result.payload.error.code, "job_not_found");
    // missing argument
    result = await call(core, "pii_start_redaction", {});
    assert.equal(result.payload.error.code, "missing_argument");
    assert.equal(result.isError, true);
  } finally {
    await disposeVault(vault);
  }
});

after(()=>{assert.equal(liveCores.size,0);assert.equal(liveSdk.size,0);assert.equal((process as any)._getActiveHandles().some((handle:any)=>handle.constructor.name==='Server'&&handle.listening),false);console.log(JSON.stringify({mcpTestResources:{trackedCores:liveCores.size,trackedSdk:liveSdk.size,handles:(process as any)._getActiveHandles().map((handle:any)=>({kind:handle.constructor.name,pid:handle.pid,exitCode:handle.exitCode,signalCode:handle.signalCode,killed:handle.killed,listening:handle.listening,localPort:handle.localPort,remotePort:handle.remotePort,hasRef:typeof handle.hasRef==='function'?handle.hasRef():undefined}))}}));});
