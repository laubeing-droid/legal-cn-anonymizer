// Skeleton tests. Synthetic material only — never real case data.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { actionFor, isMode, MODES } from "../src/modes.ts";
import { createEngine } from "../src/engine.ts";
import { CodeLedger, letterSequence } from "../src/ledger/ledger.ts";
import { dedupeLongest, runRules } from "../src/rules/engine.ts";
import { applyReplacements, renderMask } from "../src/writeback/text.ts";
import { nullReviewSink, type ReviewSink } from "../src/review/hook.ts";
import { NerWorkerClient } from "../src/ner/client.ts";

const here = dirname(fileURLToPath(import.meta.url));

// Synthetic surfaces (invented values, same ones across the file).
// The synthetic id carries a valid GB 11643 check digit ('0') because the
// merged canon enforces the checksum (field universe: 正则+校验位).
const PHONE = "13812345678";
const ID = "110105199003074210";
const CASE_NO = "（2026）海民初1024号";
const TEXT = `联系电话${PHONE}。案号${CASE_NO}。证件号${ID}。`;

test("modes: isMode and MODES cover the four-mode slot", () => {
  assert.deepEqual([...MODES], ["alias", "partial", "full", "blank"]);
  for (const mode of MODES) assert.equal(isMode(mode), true);
  assert.equal(isMode(" Alias"), false);
  assert.equal(isMode("keep"), false);
});

test("modes: actionFor decision table (mode x track)", () => {
  assert.equal(actionFor("alias", "mask"), "code");
  assert.equal(actionFor("alias", "replace"), "code");
  assert.equal(actionFor("partial", "mask"), "partialMask");
  assert.equal(actionFor("full", "replace"), "fullMask");
  assert.equal(actionFor("blank", "mask"), "erase");
  for (const mode of MODES) {
    assert.equal(actionFor(mode, "keep"), "keep");
  }
});

test("ledger: per-type sequential alphabetical codes, one writing one code", () => {
  assert.equal(letterSequence(1), "A");
  assert.equal(letterSequence(26), "Z");
  assert.equal(letterSequence(27), "AA");
  const ledger = new CodeLedger();
  // Same writing -> same code (one writing = one unknown number).
  assert.equal(ledger.allocateFor({ surface: "13812345678", splitTag: null }, "电话号码").code, "<电话号码A>");
  assert.equal(ledger.allocateFor({ surface: "13812345678", splitTag: null }, "电话号码").code, "<电话号码A>");
  assert.equal(ledger.allocateFor({ surface: "13900000000", splitTag: null }, "电话号码").code, "<电话号码B>");
  assert.equal(ledger.allocateFor({ surface: "110105199003074210", splitTag: null }, "身份证号").code, "<身份证号A>");
  assert.equal(ledger.codeEntryCount, 3);
});

test("rules: canon scan finds phone/id/case spans, sorted and disjoint", () => {
  const spans = runRules(TEXT);
  assert.ok(spans.length >= 3, `expected >=3 spans, got ${spans.length}`);
  for (let i = 1; i < spans.length; i += 1) {
    assert.ok(spans[i - 1].end <= spans[i].start, "spans must be disjoint");
  }
  const types = spans.map((s) => s.type);
  assert.ok(types.includes("phone"));
  assert.ok(types.includes("id_card"));
  assert.ok(types.includes("case_no"));
  const caseSpan = spans.find((s) => s.type === "case_no")!;
  assert.ok(TEXT.slice(caseSpan.start, caseSpan.end).endsWith(CASE_NO));
  assert.equal(caseSpan.track, "keep");
  const idSpan = spans.find((s) => s.type === "id_card")!;
  assert.equal(TEXT.slice(idSpan.start, idSpan.end), ID);
});

test("rules: dedupeLongest keeps the longest non-overlapping match", () => {
  const spans = [
    { start: 0, end: 5 },
    { start: 0, end: 9 },
    { start: 20, end: 24 },
    { start: 21, end: 23 },
  ];
  const kept = dedupeLongest(spans);
  assert.deepEqual(kept, [
    { start: 0, end: 9 },
    { start: 20, end: 24 },
  ]);
});

test("engine: alias mode codes spans, keeps case numbers, honest receipt", async () => {
  // ner:false keeps these assertions rules-exact; the NER-wired path is
  // covered in test/ner-pipeline.test.ts.
  const result = await createEngine({ mode: "alias", ner: false }).scrubText(TEXT);
  assert.ok(result.text.includes("<手机号A>"), "canon label for the phone class");
  assert.ok(result.text.includes("<身份证号A>"));
  assert.ok(result.text.includes(CASE_NO), "leave-track span stays untouched");
  assert.ok(!result.text.includes(PHONE));
  assert.ok(!result.text.includes(ID));
  const receipt = result.receipt;
  assert.equal(receipt.schemaVersion, "sanitization-report-v1");
  assert.equal(receipt.mode, "alias");
  assert.deepEqual(receipt.ner, { available: false, reason: "disabled" });
  assert.equal(receipt.counts.code, 2);
  assert.equal(receipt.counts.keep, 1);
  // The receipt never carries original surfaces.
  const receiptJson = JSON.stringify(receipt);
  assert.ok(!receiptJson.includes(PHONE));
  assert.ok(!receiptJson.includes(ID));
});

test("engine: partial/full/blank modes mask without a ledger", async () => {
  const partial = await createEngine({ mode: "partial", ner: false }).scrubText(TEXT);
  assert.ok(partial.text.includes("138****5678"));
  assert.ok(partial.text.includes("110105********4210"));
  assert.equal(partial.receipt.counts.partialMask, 2);

  const full = await createEngine({ mode: "full", ner: false }).scrubText(TEXT);
  assert.ok(full.text.includes("*".repeat(PHONE.length)));
  assert.ok(!full.text.includes(PHONE));
  assert.equal(full.receipt.counts.fullMask, 2);

  const blank = await createEngine({ mode: "blank", ner: false }).scrubText(TEXT);
  assert.ok(!blank.text.includes(PHONE));
  assert.ok(blank.text.includes(CASE_NO));
  assert.equal(blank.receipt.counts.erase, 2);
});

test("engine: review sink hook receives detected spans", async () => {
  const seen: number[][] = [];
  const sink: ReviewSink = {
    onSpans(spans) {
      seen.push(spans.map((s) => s.start));
    },
  };
  await createEngine({ mode: "partial", reviewSink: sink, ner: false }).scrubText(TEXT);
  assert.equal(seen.length, 1);
  assert.ok(seen[0]!.length >= 3);
  // Default sink is a no-op and never throws.
  await assert.doesNotReject(async () => {
    await createEngine({ mode: "partial", reviewSink: nullReviewSink, ner: false }).scrubText(TEXT);
  });
});

test("writeback: replacements apply on disjoint sorted spans; masks are pure", () => {
  assert.equal(applyReplacements("abcdef", [{ start: 1, end: 3, type: "t", action: "erase", replacement: "" }]), "adef");
  assert.throws(() =>
    applyReplacements("abcdef", [
      { start: 3, end: 5, type: "t", action: "erase", replacement: "" },
      { start: 1, end: 4, type: "t", action: "erase", replacement: "" },
    ]),
  );
  assert.equal(renderMask("partialMask", "phone", "13812345678"), "138****5678");
  assert.equal(renderMask("fullMask", "phone", "13812345678"), "*".repeat(11));
  assert.equal(renderMask("erase", "phone", "13812345678"), "");
  assert.equal(renderMask("keep", "phone", "13812345678"), "13812345678");
  assert.throws(() => renderMask("code", "phone", "13812345678"), /mask_render_for_code_action/);
});

test("ner-worker: ping round-trip and real inference (ticket-3 wiring)", async () => {
  const client = new NerWorkerClient();
  try {
    await client.ping();
    const result = await client.infer("原告张三诉被告李四离婚纠纷一案。");
    assert.equal(result.ok, true, result.ok ? "" : `${result.code}: ${result.message}`);
    if (result.ok) {
      assert.ok(result.spans.length >= 2, `spans=${JSON.stringify(result.spans)}`);
      assert.ok(result.spans.every((s) => s.type === "PER" || s.type === "ORG" || s.type === "address"));
      assert.ok(result.meta.modelSource === "vault" || result.meta.modelSource === "master");
      assert.ok(result.meta.pass2 !== null, "second pass ran");
    }
  } finally {
    await client.dispose();
  }
});

test("cli: scrub --mode partial end to end (subprocess)", () => {
  const cliPath = join(here, "..", "src", "cli", "lca.ts");
  const run = spawnSync(
    process.execPath,
    [cliPath, "scrub", "--mode", "partial"],
    { input: TEXT, encoding: "utf8", timeout: 120_000 },
  );
  assert.equal(run.status, 0, `stderr: ${run.stderr}`);
  assert.ok(run.stdout!.includes("138****5678"));
  assert.ok(run.stdout!.includes(CASE_NO));
  const receipt = JSON.parse(run.stderr!.trim()) as {
    schemaVersion: string;
    counts: Record<string, number>;
    ner: { available: boolean };
    verify: { status: string };
  };
  assert.equal(receipt.schemaVersion, "sanitization-report-v1");
  assert.ok(receipt.counts.partialMask >= 2, `counts=${JSON.stringify(receipt.counts)}`);
  assert.equal(receipt.ner.available, true, "CLI runs the NER-wired engine by default");
  assert.equal(receipt.verify.status, "pass", "delivery check passes on a clean scrub");
});

test("cli: bad usage exits 2 with help on stderr", () => {
  const cliPath = join(here, "..", "src", "cli", "lca.ts");
  const run = spawnSync(process.execPath, [cliPath, "scrub", "--mode", "nope"], {
    input: "x",
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(run.status, 2);
  assert.ok(run.stderr!.includes("usage error"));
});
