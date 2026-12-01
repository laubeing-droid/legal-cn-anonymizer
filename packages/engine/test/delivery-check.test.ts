// Ticket-7 delivery-contract tests: the sanitization-report-v1 receipt
// (three-tier provenance closed set), the delivery check gates (privacy /
// integrity / utility) with the residual zero-miss fixtures, page markers,
// the matter lock, and the CLI exit-code contract (0/1/2/3/4/5). Synthetic
// material only — never real case data.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import {
  acquireMatterLock,
  CONFIDENT_ENTROPY_MAX,
  createEngine,
  MatterBusyError,
  matterLockPath,
  matterLedgerPath,
  modelSpanTier,
  releaseMatterLock,
  verifyDelivery,
  type ScrubReceipt,
} from "../src/index.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";

const here = import.meta.dirname;
const cliPath = join(here, "..", "src", "cli", "lca.ts");

// Synthetic surfaces (invented values; the id carries a valid GB 11643 check
// digit because the merged canon enforces the checksum).
const PHONE = "13812345678";
const PHONE2 = "13900139000";
const ID = "110105199003074210";
const NAME = "张三";
const MONEY = "人民币四千五百元";
const MONEY_NUM = "4500元";
const DATE = "2024年3月15日";

const CLEAN_TEXT =
  `原告${NAME}与被告李四签订合同，联系电话${PHONE}，证件号${ID}，` +
  `约定租金${MONEY}（即${MONEY_NUM}），签约日期${DATE}，案号（2026）海民初1024号。`;

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "lca-delivery-"));
}

function runCli(args: readonly string[], input?: string, env?: Record<string, string>) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    input: input ?? "",
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, ...env },
  });
}

// ── receipt schema: sanitization-report-v1 + PC-7 closed set ────────────────

test("receipt: sanitization-report-v1 with the honest three-tier provenance closed set", async () => {
  const engine = createEngine({ mode: "alias" }); // rules + NER (real slot)
  try {
    const result = await engine.scrubText(CLEAN_TEXT);
    const receipt = result.receipt as ScrubReceipt;
    assert.equal(receipt.schemaVersion, "sanitization-report-v1");
    assert.ok(receipt.spans.length >= 3, `spans=${receipt.spans.length}`);
    const CLOSED = new Set(["ruleOverride", "modelConfirmed", "defaultMasked", "manual"]);
    assert.equal(receipt.spans.some(span=>span.provenance==='modelConfirmed'),false,'actual model without qualified identity-bound calibration cannot claim confidence');
    assert.ok(receipt.spans.some(span=>span.provenance==='defaultMasked'),'real model candidates remain protected');
    for (const span of receipt.spans) {
      assert.ok(CLOSED.has(span.provenance), `provenance ${span.provenance} outside the closed set`);
      if (span.provenance === "ruleOverride") {
        assert.ok(typeof span.ruleId === "string" && span.ruleId.length > 0, "ruleOverride carries its ruleId");
      }
      if (span.provenance === "modelConfirmed") {
        assert.ok(typeof span.score === "number" && Number.isFinite(span.score), "modelConfirmed carries modelScore");
        assert.ok(typeof span.entropy === "number" && Number.isFinite(span.entropy), "modelConfirmed carries entropy");
        assert.ok(span.entropy < CONFIDENT_ENTROPY_MAX, "modelConfirmed entropy inside the confident band");
      }
      if (span.provenance === "defaultMasked" && span.entropy !== undefined) {
        assert.ok(Number.isFinite(span.entropy) && span.entropy >= 0 && span.entropy <= 1, "uncalibrated entropy is reported without inventing confidence");
        assert.equal(span.action,'fullMask','alias hesitation produces actual irreversible masking');
        assert.ok((span.sourceSpans?.length??0)>0,'actual source offsets are retained');
      }
      // 遮=不可逆 / 换=可逆 type-level declaration, per action.
      if (span.action === "code") assert.equal(span.reversible, true);
      if (span.action === "partialMask" || span.action === "fullMask" || span.action === "erase") {
        assert.equal(span.reversible, false);
      }
      if (span.action === "keep") assert.equal(span.reversible, true);
    }
    // counts 与 spans 逐项一致
    for (const [action, count] of Object.entries(receipt.counts)) {
      const actual = receipt.spans.filter((s) => s.action === action).length;
      assert.equal(actual, count, `counts.${action}=${count} vs spans=${actual}`);
    }
    // output hash binding
    const { createHash } = await import("node:crypto");
    assert.equal(receipt.outputSha256, createHash("sha256").update(result.text, "utf8").digest("hex"));
    // the delivery check ran and passed on the clean fixture
    assert.equal(receipt.verify.status, "pass");
    assert.equal(receipt.verify.gates.privacy, "pass");
    assert.equal(receipt.verify.gates.integrity, "pass");
    assert.equal(receipt.verify.gates.utility, "pass");
    assert.equal(receipt.verify.coverage.heterogeneousNerVerifier, false);
    assert.ok(receipt.verify.coverage.reasons.length > 0, "coverage limitations are named");
  } finally {
    await engine.dispose();
  }
});

test("legacy raw-entropy helper is not a production calibration certificate", () => {
  assert.equal(modelSpanTier(0), "modelConfirmed");
  assert.equal(modelSpanTier(0.24), "modelConfirmed");
  assert.equal(modelSpanTier(CONFIDENT_ENTROPY_MAX), "defaultMasked");
  assert.equal(modelSpanTier(0.5), "defaultMasked");
  assert.equal(modelSpanTier(0.9), "defaultMasked");
  assert.equal(modelSpanTier(undefined), "defaultMasked");
  assert.equal(modelSpanTier(Number.NaN), "defaultMasked");
  assert.equal(modelSpanTier(-1), "defaultMasked");
});

// ── delivery check gates: residual zero-miss fixtures ───────────────────────

test("verify: clean scrub passes all gates (engine, rules-only determinism)", async () => {
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await engine.scrubText(CLEAN_TEXT);
    const report = result.receipt.verify;
    assert.equal(report.status, "pass");
    assert.equal(report.residuals.ruleResidual, 0);
    assert.equal(report.residuals.ledgerSurfaceResidual, 0);
    assert.equal(report.residuals.renderDrift, false);
    assert.equal(report.residuals.moneyInvariantFailures, 0);
    assert.equal(report.residuals.legalDateInvariantFailures, 0);
  } finally {
    await engine.dispose();
  }
});

test("verify: planted rule residue and ledger surfaces are never missed", async () => {
  const ledger = new CodeLedger();
  const engine = createEngine({ mode: "partial", ner: false, ledger });
  let output = "";
  let receipt: ScrubReceipt;
  try {
    const result = await engine.scrubText(CLEAN_TEXT);
    output = result.text;
    receipt = result.receipt;
  } finally {
    await engine.dispose();
  }
  // 1) a raw rule-class surface (the second phone, never scrubbed) leaks in.
  const withPhoneLeak = output + `，备用电话${PHONE2}。`;
  const leakReport = verifyDelivery({ inputText: CLEAN_TEXT, outputText: withPhoneLeak, spans: receipt.spans, ledger });
  assert.equal(leakReport.gates.privacy, "fail");
  assert.ok(leakReport.residuals.ruleResidual >= 1, `ruleResidual=${leakReport.residuals.ruleResidual}`);
  // 2) a ledger-known writing (the original phone) leaks in verbatim.
  const withLedgerLeak = output + ` 旧号码${PHONE}`;
  const ledgerLeak = verifyDelivery({ inputText: CLEAN_TEXT, outputText: withLedgerLeak, spans: receipt.spans, ledger });
  assert.equal(ledgerLeak.gates.privacy, "fail");
  assert.ok(ledgerLeak.residuals.ledgerSurfaceResidual >= 1, `ledgerSurfaceResidual=${ledgerLeak.residuals.ledgerSurfaceResidual}`);
  // 3) both planted at once — zero-miss means both counters fire.
  const both = verifyDelivery({
    inputText: CLEAN_TEXT,
    outputText: output + `，备用电话${PHONE2}，旧号码${PHONE}`,
    spans: receipt.spans,
    ledger,
  });
  assert.ok(both.residuals.ruleResidual >= 1 && both.residuals.ledgerSurfaceResidual >= 1);
});

test("verify: utility gate catches altered money and dates; integrity gate catches drift", async () => {
  const ledger = new CodeLedger();
  const engine = createEngine({ mode: "partial", ner: false, ledger });
  let output = "";
  let receipt: ScrubReceipt;
  try {
    const result = await engine.scrubText(CLEAN_TEXT);
    output = result.text;
    receipt = result.receipt;
  } finally {
    await engine.dispose();
  }
  // money altered: 4500元 -> 9000元
  const moneyMutated = output.replace(MONEY_NUM, "9000元");
  assert.notEqual(moneyMutated, output);
  const moneyReport = verifyDelivery({ inputText: CLEAN_TEXT, outputText: moneyMutated, spans: receipt.spans, ledger });
  assert.equal(moneyReport.gates.utility, "fail");
  assert.ok(moneyReport.residuals.moneyInvariantFailures >= 1);
  // date dropped
  const dateDropped = output.replace(DATE, "日期略");
  const dateReport = verifyDelivery({ inputText: CLEAN_TEXT, outputText: dateDropped, spans: receipt.spans, ledger });
  assert.equal(dateReport.gates.utility, "fail");
  assert.ok(dateReport.residuals.legalDateInvariantFailures >= 1);
  // one character dropped from the deliverable -> render drift
  const drifted = output.slice(0, -1);
  const driftReport = verifyDelivery({ inputText: CLEAN_TEXT, outputText: drifted, spans: receipt.spans, ledger });
  assert.equal(driftReport.gates.integrity, "fail");
  assert.equal(driftReport.residuals.renderDrift, true);
});

// ── page markers (页码标识) ──────────────────────────────────────────────────

test("receipt: page markers from declared seams (页码标识)", async () => {
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const page1 = "第一页内容，联系电话13812345678。".repeat(3);
    const page2 = "第二页内容，证件号110105199003074210。".repeat(3);
    const text = page1 + page2;
    const seam = page1.length;
    const result = await engine.scrubText(text, { pageSeams: [seam] });
    assert.deepEqual(result.receipt.pageMap, { seams: [seam], pages: 2 });
    for (const span of result.receipt.spans) {
      const expectedPage = span.start < seam ? 1 : 2;
      assert.equal(span.page, expectedPage, `span [${span.start},${span.end}) page=${span.page}`);
    }
  } finally {
    await engine.dispose();
  }
});

// ── matter lock ──────────────────────────────────────────────────────────────

test("matter lock: busy on a live holder, takeover of a stale lock, clean release", () => {
  const vault = tempDir();
  try {
    const path = acquireMatterLock(vault, "lock-m1");
    assert.ok(existsSync(path));
    // A second acquire in this process hits the live self-pid holder.
    assert.throws(() => acquireMatterLock(vault, "lock-m1"), MatterBusyError);
    releaseMatterLock(path);
    assert.equal(existsSync(path), false);
    // Stale lock (dead pid) is taken over.
    writeFileSync(path, `${JSON.stringify({ schemaVersion: "matter-lock-v1", matterId: "lock-m1", pid: 999_999_999, acquiredAt: "2020-01-01T00:00:00Z" })}\n`, "utf8");
    const retaken = acquireMatterLock(vault, "lock-m1");
    assert.equal(retaken, path);
    releaseMatterLock(retaken);
    // Foreign live pid: the lock file names a live process -> busy.
    writeFileSync(path, `${JSON.stringify({ schemaVersion: "matter-lock-v1", matterId: "lock-m1", pid: process.pid, acquiredAt: "2020-01-01T00:00:00Z" })}\n`, "utf8");
    assert.throws(() => acquireMatterLock(vault, "lock-m1"), /matter_busy/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── CLI exit-code contract ───────────────────────────────────────────────────

test("cli: disabled NER withholds a correctly masked private draft before sending", async () => {
  const run = runCli(["scrub", "--no-ner"], CLEAN_TEXT);
  assert.equal(run.status, 5, `stderr: ${run.stderr}`);
  assert.equal(run.stdout, "");assert.match(run.stderr,/ner_disabled/);
  const engine=createEngine({ner:false,mode:'partial'});
  const draft=await engine.scrubText(CLEAN_TEXT);await engine.dispose();
  assert.ok(draft.text.includes("138****5678"));
  const receipt = draft.receipt;
  assert.equal(receipt.schemaVersion, "sanitization-report-v1");
  assert.ok(receipt.counts.partialMask >= 2, `counts=${JSON.stringify(receipt.counts)}`);
  assert.ok(!draft.text.includes("<"), "default light tier masks, it does not alias");
});

test("cli: alias draft remains reversible while an unreviewed public output is withheld", async () => {
  const run = runCli(["scrub", "--mode", "alias", "--no-ner"], CLEAN_TEXT);
  assert.equal(run.status, 5, `stderr: ${run.stderr}`);assert.equal(run.stdout, "");
  const engine=createEngine({ner:false,mode:'alias'});try{const draft=await engine.scrubText(CLEAN_TEXT);assert.ok(draft.text.includes('<'));assert.equal(draft.ledger.restore(draft.text).text===CLEAN_TEXT,true);}finally{await engine.dispose();}
});

test("cli: restore without a matter record exits 3 (unauthorized)", () => {
  const vault = tempDir();
  try {
    const run = runCli(["restore", "--matter", "ghost"], "x", { LCA_VAULT_ROOT: vault });
    assert.equal(run.status, 3, `stderr: ${run.stderr}`);
    assert.ok(run.stderr!.includes("matter_not_found"));
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("cli: an invalid matter id exits 3 (unauthorized matter namespace)", () => {
  const vault = tempDir();
  try {
    const run = runCli(["scrub", "--matter", "../escape"], "x", { LCA_VAULT_ROOT: vault });
    assert.equal(run.status, 3, `stderr: ${run.stderr}`);
    assert.ok(run.stderr!.includes("ledger_bad_matter_id"));
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("cli: scrub --matter exits 4 while another live process holds the record", () => {
  const vault = tempDir();
  try {
    mkdirSync(join(vault, "matters", "busy-m1"), { recursive: true });
    const lockPath = matterLockPath(vault, "busy-m1");
    mkdirSync(dirname(lockPath), { recursive: true });
    // This test process is alive -> the holder pid is live -> busy.
    writeFileSync(lockPath, `${JSON.stringify({ schemaVersion: "matter-lock-v1", matterId: "busy-m1", pid: process.pid, acquiredAt: "2020-01-01T00:00:00Z" })}\n`, "utf8");
    const run = runCli(["scrub", "--matter", "busy-m1", "--no-ner"], CLEAN_TEXT, { LCA_VAULT_ROOT: vault });
    assert.equal(run.status, 4, `stderr: ${run.stderr}`);
    assert.ok(run.stderr!.includes("matter_busy"));
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("cli: stale lock is taken over and released even when model prerequisites block delivery", () => {
  const vault = tempDir();
  try {
    mkdirSync(join(vault, "matters", "stale-m1"), { recursive: true });
    const lockPath = matterLockPath(vault, "stale-m1");
    mkdirSync(dirname(lockPath), { recursive: true });
    writeFileSync(lockPath, `${JSON.stringify({ schemaVersion: "matter-lock-v1", matterId: "stale-m1", pid: 999_999_999, acquiredAt: "2020-01-01T00:00:00Z" })}\n`, "utf8");
    const run = runCli(["scrub", "--matter", "stale-m1", "--no-ner"], CLEAN_TEXT, { LCA_VAULT_ROOT: vault });
    assert.equal(run.status, 5, `stderr: ${run.stderr}`);assert.equal(run.stdout, "");
    assert.equal(existsSync(lockPath), false, "lock released after the run");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("cli: ner backend failure exits 5 and withholds all result text", () => {
  const vault = tempDir();
  const brokenModel = tempDir();
  try {
    // A corrupt manifest makes the worker fail at model resolution — not the
    // model_unavailable first-run scenario but a broken backend run.
    writeFileSync(join(brokenModel, "manifest.json"), "{ this is not json", "utf8");
    const run = runCli(
      ["scrub", "--model-dir", brokenModel],
      "联系电话13812345678。",
      { LCA_VAULT_ROOT: vault },
    );
    assert.equal(run.status, 5, `stderr: ${run.stderr}`);
    assert.match(run.stderr!, /ner_inference_failed|runtime_dependency_absent/);assert.equal(run.stdout, "");
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(brokenModel, { recursive: true, force: true });
  }
});

test("cli: model files missing is a hard failure (exit 5, named model_unavailable + offline/channel pointer — ticket F11)", () => {
  const vault = tempDir();
  try {
    // No vault release and no local model copy: a run prerequisite not met.
    // The production rework requires the unavailable model and all public
    // output channels to fail closed, with the offline installation pointer.
    const run = runCli(
      ["scrub", "--model-dir", join(vault, "no-such-model")],
      "联系电话13812345678。",
      { LCA_VAULT_ROOT: vault },
    );
    assert.equal(run.status, 5, `stderr: ${run.stderr}`);
    assert.ok(run.stderr!.includes("model_unavailable"), `stderr: ${run.stderr}`);
    assert.ok(run.stderr!.includes("离线整包"), `offline-bundle pointer: ${run.stderr}`);
    assert.ok(run.stderr!.includes("渠道"), `release-channel pointer: ${run.stderr}`);
    assert.equal(run.stdout, "", "missing model never publishes the private rules-only draft");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("cli: a detector downgrade is caught by the residual net and model prerequisite (no output)", async () => {
  const vault = tempDir();
  const matter = "block-m1";
  try {
    // Run 1 (NER on): the name is detected and registered in the matter
    // ledger. Run 2 (--no-ner, a detector downgrade): the rules layer cannot
    // see the name, the deliverable would carry it — the ledger-surface
    // residual check must catch the leak and block the delivery.
    const ledger=new CodeLedger(matter),engine=createEngine({mode:'alias',ledger});
    try{const first=await engine.scrubText(CLEAN_TEXT);assert.equal(first.receipt.ner.available,true);ledger.save(matterLedgerPath(vault,matter));}finally{await engine.dispose();}
    const second = runCli(
      ["scrub", "--matter", matter, "--no-ner", "--out", join(vault, "out2.txt")],
      CLEAN_TEXT,
      { LCA_VAULT_ROOT: vault },
    );
    assert.equal(second.status, 5, `second stderr: ${second.stderr}`);
    assert.match(second.stderr!, /ner_disabled/);assert.match(second.stderr!, /verification_failed/);
    assert.equal(existsSync(join(vault, "out2.txt")), false, "a blocked deliverable is never written");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("cli: page markers remain in private receipts while unreviewed stdout stays empty", async () => {
  const page1 = "第一页电话13812345678。".repeat(4);
  const text = page1 + "第二页证件号110105199003074210。";
  const run = runCli(["scrub", "--no-ner", "--seams", String(page1.length)], text);
  assert.equal(run.status, 5, `stderr: ${run.stderr}`);assert.equal(run.stdout, "");
  const engine=createEngine({ner:false,mode:'partial'});const draft=await engine.scrubText(text,{pageSeams:[page1.length]});await engine.dispose();const receipt=draft.receipt;
  assert.deepEqual(receipt.pageMap, { seams: [page1.length], pages: 2 });
  const phoneSpan = receipt.spans.find((s) => s.action === "partialMask" && s.start < page1.length);
  const idSpan = receipt.spans.find((s) => s.action === "partialMask" && s.start >= page1.length);
  assert.equal(phoneSpan?.page, 1);
  assert.equal(idSpan?.page, 2);
});

test("cli: usage errors exit 2 (unknown command / bad mode / bad seams)", () => {
  assert.equal(runCli(["frobnicate"]).status, 2);
  assert.equal(runCli(["scrub", "--mode", "nope"]).status, 2);
  assert.equal(runCli(["scrub", "--seams", "12,x3"]).status, 2);
});
