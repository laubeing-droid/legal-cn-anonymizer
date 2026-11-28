// Ticket-23 CLI full command surface tests: the exit-code contract regression
// (0/1/2/3/4/5 — ledger D6), the rules change protocol (revision +
// add/update/remove/enable + blacklist/whitelist + spreadsheetHeaderSearchRows
// — ledger A13, protocol per the rules-CLI donor mechanism spec), the
// clipboard / paste-text entry (ledger D7) over a REAL OS clipboard, and the
// scrub/clip --rules wiring through the engine. All material is synthetic:
// invented phones/names/literals, temp dirs under the OS temp dir, invented
// rule ids — never real case data. Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import {
  applyRulesChange,
  compileCustomRules,
  createEngine,
  CUSTOM_RULES_SCHEMA,
  defaultRulesStorePath,
  emptyRulesStore,
  filterWhitelist,
  loadRulesStore,
  matterLedgerPath,
  RulesStoreError,
  saveRulesStore,
  scanBlacklist,
  scanCustomRules,
} from "../src/index.ts";
import { readClipboard, writeClipboard } from "../src/cli/clipboard.ts";

const here = import.meta.dirname;
const cliPath = join(here, "..", "src", "cli", "lca.ts");

// Synthetic surfaces (invented; the phone carries no real assignment, the
// blacklist/whitelist literals are invented names).
const PHONE = "13812345678";
const NAME_BLACK = "王小明";
const RAW_TEXT = `卷宗号AB123456，联系电话${PHONE}，${NAME_BLACK}到庭。`;
const RULE_PATTERN = "卷宗号[A-Z]{2}[0-9]{6}";
const PARTIAL_RULE = "卷宗号****456";
const PARTIAL_BLACK = "王****明";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

const tempRoots: string[] = [];
after(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

function freshRoot(prefix: string): string {
  const dir = tempDir(prefix);
  tempRoots.push(dir);
  return dir;
}

interface CliRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: readonly string[], input?: string, env?: Record<string, string>): CliRun {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    input: input ?? "",
    encoding: "utf8",
    timeout: 180_000,
    env: { ...process.env, ...env },
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function writeRulesStore(dir: string, doc?: Record<string, unknown>): string {
  const path = join(dir, "custom-rules.json");
  writeFileSync(
    path,
    JSON.stringify(
      doc ?? {
        schemaVersion: CUSTOM_RULES_SCHEMA,
        revision: 0,
        rules: [],
        blacklist: [],
        whitelist: [],
      },
      null,
      2,
    ),
    "utf8",
  );
  return path;
}

function lastStderrLine(run: CliRun): string {
  return run.stderr.trim().split("\n").at(-1)!;
}

// ─── A. exit-code contract regression (ledger D6: 0/1/2/3/4/5) ──────────────

test("cli contract: exit 0 — scrub with --rules (custom rule + blacklist + whitelist, NER off)", () => {
  const dir = freshRoot("lca-cli23-a0-");
  const rulesPath = writeRulesStore(dir, {
    schemaVersion: CUSTOM_RULES_SCHEMA,
    revision: 1,
    rules: [{ id: "dossier", pattern: RULE_PATTERN, label: "卷宗号" }],
    blacklist: [NAME_BLACK],
    whitelist: [PHONE],
    spreadsheetHeaderSearchRows: [1],
  });
  const run = runCli(["scrub", "--rules", rulesPath, "--no-ner", "--mode", "partial"], RAW_TEXT);
  assert.equal(run.status, 0, `stderr: ${run.stderr}`);
  assert.ok(run.stdout.includes(PARTIAL_RULE), `custom rule masked: ${run.stdout}`);
  assert.ok(run.stdout.includes(PARTIAL_BLACK), `blacklist masked: ${run.stdout}`);
  assert.ok(run.stdout.includes(PHONE), "whitelist-exact phone stays (authored exemption)");
  const receipt = JSON.parse(lastStderrLine(run)) as {
    schemaVersion: string;
    verify: { status: string; residuals: { whitelistResidual: number } };
    spans: Array<{ ruleId?: string }>;
  };
  assert.equal(receipt.schemaVersion, "sanitization-report-v1");
  assert.equal(receipt.verify.status, "pass");
  assert.equal(receipt.verify.residuals.whitelistResidual, 1);
  assert.ok(receipt.spans.some((s) => s.ruleId === "dossier"), "custom rule span carries its rule id");
  assert.ok(receipt.spans.some((s) => s.ruleId === "blacklist"), "blacklist span carries the blacklist rule id");
});

test("cli contract: exit 1 — runtime failure (--in file missing)", () => {
  const dir = freshRoot("lca-cli23-a1-");
  const missing = join(dir, "no-such-input.txt");
  const run = runCli(["scrub", "--no-ner", "--in", missing], "");
  assert.equal(run.status, 1);
  assert.ok(run.stderr.includes("runtime failure"), run.stderr);
});

test("cli contract: exit 2 — usage errors (unknown command / rules protocol violations)", () => {
  const dir = freshRoot("lca-cli23-a2-");
  const rulesPath = writeRulesStore(dir, {
    schemaVersion: CUSTOM_RULES_SCHEMA,
    revision: 1,
    rules: [{ id: "dossier", pattern: RULE_PATTERN }],
    blacklist: [],
    whitelist: [],
  });

  const unknownCommand = runCli(["frobnicate"], "");
  assert.equal(unknownCommand.status, 2);

  const noArgs = runCli([], "");
  assert.equal(noArgs.status, 2);

  // revision conflict: store is at 1, document expects 0
  const conflict = runCli(
    ["rules", "apply", "--rules", rulesPath],
    JSON.stringify({ revision: 0, add: [{ id: "x1", pattern: "ABC[0-9]{3}" }] }),
  );
  assert.equal(conflict.status, 2);
  assert.ok(conflict.stderr.includes("rules_revision_conflict"), conflict.stderr);

  // malformed JSON
  const malformed = runCli(["rules", "apply", "--rules", rulesPath], "{not json");
  assert.equal(malformed.status, 2);
  assert.ok(malformed.stderr.includes("not valid JSON"), malformed.stderr);

  // add with an existing id
  const duplicate = runCli(
    ["rules", "apply", "--rules", rulesPath],
    JSON.stringify({ add: [{ id: "dossier", pattern: "X[0-9]{2}" }] }),
  );
  assert.equal(duplicate.status, 2);
  assert.ok(duplicate.stderr.includes("rules_add_exists"), duplicate.stderr);

  // update/remove/enable of a missing id
  for (const [code, body] of [
    ["rules_update_missing", { update: [{ id: "ghost", pattern: "X[0-9]{2}" }] }],
    ["rules_remove_missing", { remove: ["ghost"] }],
    ["rules_enable_missing", { enable: ["ghost"] }],
  ] as const) {
    const run = runCli(["rules", "apply", "--rules", rulesPath], JSON.stringify(body));
    assert.equal(run.status, 2, code);
    assert.ok(run.stderr.includes(code), `${code}: ${run.stderr}`);
  }

  // pattern that fails the canon dialect (variable-length lookbehind)
  const badPattern = runCli(
    ["rules", "apply", "--rules", rulesPath],
    JSON.stringify({ add: [{ id: "badlook", pattern: "(?<=a+)b" }] }),
  );
  assert.equal(badPattern.status, 2);
  assert.ok(badPattern.stderr.includes("rules_bad_rule"), badPattern.stderr);

  // unknown change key
  const unknownKey = runCli(["rules", "apply", "--rules", rulesPath], JSON.stringify({ destroy: true }));
  assert.equal(unknownKey.status, 2);
  assert.ok(unknownKey.stderr.includes("rules_bad_document"), unknownKey.stderr);

  // unknown sub-command
  const badSub = runCli(["rules", "destroy"], "");
  assert.equal(badSub.status, 2);
});

test("cli contract: exit 3 — unauthorized (clip --restore with an unknown matter)", () => {
  const dir = freshRoot("lca-cli23-a3-");
  const run = runCli(["clip", "--restore", "--matter", "no-such-matter"], "", {
    LCA_VAULT_ROOT: dir,
  });
  assert.equal(run.status, 3, `stderr: ${run.stderr}`);
  assert.ok(run.stderr.includes("matter_not_found"), run.stderr);
});

test("cli contract: exit 3 — unauthorized (bad matter id namespace)", () => {
  const dir = freshRoot("lca-cli23-a3b-");
  const run = runCli(["scrub", "--matter", "../escape"], "text", { LCA_VAULT_ROOT: dir });
  assert.equal(run.status, 3);
  assert.ok(run.stderr.includes("ledger_bad_matter_id"), run.stderr);
});

test("cli contract: exit 4 — busy (matter record locked by a live pid)", () => {
  const dir = freshRoot("lca-cli23-a4-");
  const matterDir = dirname(matterLedgerPath(dir, "m-busy"));
  mkdirSync(matterDir, { recursive: true });
  // A lock whose pid IS alive (this test process) makes the record busy.
  writeFileSync(
    join(matterDir, "lock.json"),
    JSON.stringify({
      schemaVersion: "matter-lock-v1",
      matterId: "m-busy",
      pid: process.pid,
      acquiredAt: new Date().toISOString(),
    }),
    "utf8",
  );
  const run = runCli(["scrub", "--no-ner", "--matter", "m-busy"], PHONE, { LCA_VAULT_ROOT: dir });
  assert.equal(run.status, 4, `stderr: ${run.stderr}`);
  assert.ok(run.stderr.includes("matter_busy"), run.stderr);
});

test("cli contract: exit 5 — backend unavailable (worker inference fails on a hash-consistent garbage model)", () => {
  const dir = freshRoot("lca-cli23-a5-");
  const modelDir = join(dir, "fake-model");
  mkdirSync(modelDir, { recursive: true });
  const onnx = Buffer.from("definitely not an onnx protobuf model");
  const vocab = Buffer.from("fake\nvocab\nlines\n");
  const manifest = {
    modelReleaseTag: "test-garbage",
    files: {
      "model_int8pc.onnx": { sha256: createHash("sha256").update(onnx).digest("hex"), bytes: onnx.length },
      "vocab.txt": { sha256: createHash("sha256").update(vocab).digest("hex"), bytes: vocab.length },
    },
    labels: { id2label: { "0": "O", "1": "B-PER" } },
  };
  writeFileSync(join(modelDir, "model_int8pc.onnx"), onnx);
  writeFileSync(join(modelDir, "vocab.txt"), vocab);
  writeFileSync(join(modelDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  const run = runCli(["scrub", "--model-dir", modelDir], PHONE, { LCA_VAULT_ROOT: join(dir, "empty-vault") });
  assert.equal(run.status, 5, `stderr: ${run.stderr}`);
  assert.ok(run.stderr.includes("backend unavailable"), run.stderr);
  assert.ok(run.stderr.includes("ner_inference_failed"), run.stderr);
});

// ─── B. rules change protocol, in-process (ledger A13) ──────────────────────

test("rules protocol: revision + add/update/remove/enable full lifecycle", () => {
  let store = emptyRulesStore();

  const add = applyRulesChange(store, {
    add: [{ id: "r1", pattern: RULE_PATTERN, label: "卷宗号", track: "mask" }],
    blacklist: { add: [NAME_BLACK, NAME_BLACK] }, // duplicate literal dedupes
    whitelist: { add: [PHONE] },
    spreadsheetHeaderSearchRows: [1, 1, 2],
  });
  store = add.store;
  assert.equal(store.revision, 1);
  assert.deepEqual(add.summary.added, ["r1"]);
  assert.equal(store.blacklist.length, 1);
  assert.equal(store.whitelist.length, 1);
  assert.deepEqual(store.spreadsheetHeaderSearchRows, [1, 2]);

  // compiled scan picks the rule + blacklist up
  const compiled = compileCustomRules(store);
  const hits = scanCustomRules(RAW_TEXT, compiled);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.ruleId, "r1");
  assert.equal(hits[0]!.type, "custom");
  assert.equal(RAW_TEXT.slice(hits[0]!.start, hits[0]!.end), "卷宗号AB123456");
  const black = scanBlacklist(RAW_TEXT, compiled);
  assert.equal(black.length, 1);
  assert.equal(RAW_TEXT.slice(black[0]!.start, black[0]!.end), NAME_BLACK);

  // whitelist exemption is exact-surface
  assert.equal(filterWhitelist(hits, RAW_TEXT, compiled).length, 1); // rule span is not whitelisted
  const phoneSpan = { start: RAW_TEXT.indexOf(PHONE), end: RAW_TEXT.indexOf(PHONE) + PHONE.length };
  assert.deepEqual(filterWhitelist([phoneSpan], RAW_TEXT, compiled), []);

  // update replaces the pattern fields; disabled rules never scan
  const upd = applyRulesChange(store, {
    revision: 1,
    update: [{ id: "r1", pattern: RULE_PATTERN, enabled: false }],
  });
  store = upd.store;
  assert.equal(store.revision, 2);
  assert.equal(compileCustomRules(store).rules[0]!.enabled, false);
  assert.equal(scanCustomRules(RAW_TEXT, compileCustomRules(store)).length, 0);

  const en = applyRulesChange(store, { enable: ["r1"] });
  store = en.store;
  assert.equal(store.revision, 3);
  assert.equal(compileCustomRules(store).rules[0]!.enabled, true);
  assert.deepEqual(en.summary.enabled, ["r1"]);

  const rem = applyRulesChange(store, {
    revision: store.revision,
    remove: ["r1"],
    blacklist: { remove: [NAME_BLACK] },
    whitelist: { remove: [PHONE] },
  });
  store = rem.store;
  assert.equal(store.revision, 4);
  assert.equal(store.rules.length, 0);
  assert.equal(store.blacklist.length, 0);
  assert.equal(store.whitelist.length, 0);
});

test("rules protocol: fail-closed violations", () => {
  const store = emptyRulesStore();
  const conflicts: Array<[string, unknown, string]> = [
    ["revision mismatch", { revision: 9 }, "rules_revision_conflict"],
    ["duplicate add in one document", { add: [{ id: "a", pattern: "x" }, { id: "a", pattern: "y" }] }, "rules_add_exists"],
    ["update missing", { update: [{ id: "ghost", pattern: "x" }] }, "rules_update_missing"],
    ["remove missing", { remove: ["ghost"] }, "rules_remove_missing"],
    ["enable missing", { enable: ["ghost"] }, "rules_enable_missing"],
    ["bad pattern", { add: [{ id: "b", pattern: "(?<=a+)b" }] }, "rules_bad_rule"],
    ["uncompilable pattern", { add: [{ id: "c", pattern: "[unclosed" }] }, "rules_bad_rule"],
    ["bad track", { add: [{ id: "d", pattern: "x", track: "keep" }] }, "rules_bad_rule"],
    ["bad id", { add: [{ id: "../x", pattern: "x" }] }, "rules_bad_rule"],
    ["unknown key", { nuke: true }, "rules_bad_document"],
    ["list conflict", { blacklist: { add: ["同一条"] }, whitelist: { add: ["同一条"] } }, "rules_list_conflict"],
    ["blacklist not object", { blacklist: ["a"] }, "rules_bad_document"],
    ["bad header rows", { spreadsheetHeaderSearchRows: [0, -1] }, "rules_bad_document"],
  ];
  for (const [name, doc, code] of conflicts) {
    assert.throws(
      () => applyRulesChange(store, doc),
      (error: unknown) => error instanceof RulesStoreError && error.message.startsWith(code),
      name,
    );
  }
  // rejected documents never mutate the store
  assert.equal(store.revision, 0);
  assert.equal(store.rules.length, 0);
});

test("rules store: load/save round trip, missing file = fresh store, default path helper", () => {
  const dir = freshRoot("lca-cli23-b3-");
  const path = join(dir, "nested", "store.json");
  const store = emptyRulesStore();
  saveRulesStore(path, store);
  assert.equal(loadRulesStore(path).revision, 0);
  assert.equal(loadRulesStore(join(dir, "missing.json")).revision, 0);
  assert.ok(defaultRulesStorePath(join(dir, "vault")).endsWith("custom-rules.json"));
  // corrupt store fails closed with a named error
  const corrupt = join(dir, "corrupt.json");
  writeFileSync(corrupt, "{oops", "utf8");
  assert.throws(() => loadRulesStore(corrupt), (error: unknown) => error instanceof RulesStoreError);
  const wrongSchema = join(dir, "wrong.json");
  writeFileSync(wrongSchema, JSON.stringify({ schemaVersion: "something-else", revision: 0 }), "utf8");
  assert.throws(() => loadRulesStore(wrongSchema), (error: unknown) => error instanceof RulesStoreError);
});

// ─── C. rules lifecycle over the real CLI + persisted store ─────────────────

test("cli rules: apply -> list -> scrub reflect -> enable/disable -> remove", () => {
  const dir = freshRoot("lca-cli23-c1-");
  const rulesPath = writeRulesStore(dir);

  const add = runCli(
    ["rules", "apply", "--rules", rulesPath],
    JSON.stringify({
      revision: 0,
      add: [{ id: "dossier", pattern: RULE_PATTERN, label: "卷宗号" }],
      spreadsheetHeaderSearchRows: [1],
    }),
  );
  assert.equal(add.status, 0, add.stderr);
  const addResult = JSON.parse(add.stdout) as {
    schemaVersion: string;
    revision: number;
    applied: { added: string[]; headerRowsSet: boolean };
  };
  assert.equal(addResult.schemaVersion, "rules-change-result-v0");
  assert.equal(addResult.revision, 1);
  assert.deepEqual(addResult.applied.added, ["dossier"]);
  assert.equal(addResult.applied.headerRowsSet, true);

  const listed = JSON.parse(runCli(["rules", "list", "--rules", rulesPath], "").stdout) as {
    schemaVersion: string;
    revision: number;
    rules: Array<{ id: string; pattern: string }>;
    spreadsheetHeaderSearchRows?: number[];
  };
  assert.equal(listed.schemaVersion, CUSTOM_RULES_SCHEMA);
  assert.equal(listed.revision, 1);
  assert.equal(listed.rules[0]!.id, "dossier");
  assert.deepEqual(listed.spreadsheetHeaderSearchRows, [1]);

  const hit = runCli(["scrub", "--rules", rulesPath, "--no-ner", "--mode", "partial"], "卷宗号AB123456。");
  assert.equal(hit.status, 0, hit.stderr);
  assert.ok(hit.stdout.includes(PARTIAL_RULE), hit.stdout);

  // an update record is a full record: pattern + enabled
  const disable = runCli(
    ["rules", "apply", "--rules", rulesPath],
    JSON.stringify({ revision: 1, update: [{ id: "dossier", pattern: RULE_PATTERN, enabled: false }] }),
  );
  assert.equal(disable.status, 0, disable.stderr);
  const miss = runCli(["scrub", "--rules", rulesPath, "--no-ner", "--mode", "partial"], "卷宗号AB123456。");
  assert.equal(miss.status, 0);
  assert.equal(miss.stdout.trim(), "卷宗号AB123456。"); // disabled rule never scans
  const receipt = JSON.parse(lastStderrLine(miss)) as { spans: unknown[] };
  assert.equal(receipt.spans.length, 0);

  const reenable = runCli(["rules", "apply", "--rules", rulesPath], JSON.stringify({ enable: ["dossier"] }));
  assert.equal(reenable.status, 0, reenable.stderr);

  const remove = runCli(
    ["rules", "apply", "--rules", rulesPath],
    JSON.stringify({ revision: 3, remove: ["dossier"] }),
  );
  assert.equal(remove.status, 0, remove.stderr);
  const empty = JSON.parse(runCli(["rules", "list", "--rules", rulesPath], "").stdout) as {
    revision: number;
    rules: unknown[];
  };
  assert.equal(empty.revision, 4);
  assert.equal(empty.rules.length, 0);
});

// ─── D. clip command over a REAL OS clipboard (ledger D7) ───────────────────

test("cli clip: paste-text entry (--text) sanitizes into the clipboard", () => {
  const dir = freshRoot("lca-cli23-d1-");
  writeClipboard(`剪贴板旧内容${PHONE}`); // the old surface gets replaced
  const rulesPath = writeRulesStore(dir, {
    schemaVersion: CUSTOM_RULES_SCHEMA,
    revision: 1,
    rules: [{ id: "dossier", pattern: RULE_PATTERN }],
    blacklist: [NAME_BLACK],
    whitelist: [PHONE],
  });
  const run = runCli(["clip", "--text", RAW_TEXT, "--rules", rulesPath], "");
  assert.equal(run.status, 0, `stderr: ${run.stderr}`);
  const summary = JSON.parse(run.stdout.trim().split("\n").at(-1)!) as {
    schemaVersion: string;
    source: string;
    clipboard: string;
  };
  assert.equal(summary.schemaVersion, "clip-receipt-v0");
  assert.equal(summary.source, "text");
  assert.equal(summary.clipboard, "written");
  const clipboard = readClipboard();
  assert.ok(clipboard.includes(PARTIAL_RULE), `clipboard sanitized: ${clipboard}`);
  assert.ok(clipboard.includes(PARTIAL_BLACK), `blacklist masked in clipboard: ${clipboard}`);
  assert.ok(!clipboard.includes(RAW_TEXT), "raw text gone from the clipboard");
  assert.ok(clipboard.includes(PHONE), "whitelist-exact phone stays");
});

test("cli clip: clipboard source round trip (--print mirrors stdout, receipt on stderr)", () => {
  const dir = freshRoot("lca-cli23-d2-");
  writeClipboard(RAW_TEXT);
  const rulesPath = writeRulesStore(dir, {
    schemaVersion: CUSTOM_RULES_SCHEMA,
    revision: 1,
    rules: [{ id: "dossier", pattern: RULE_PATTERN }],
    blacklist: [NAME_BLACK],
    whitelist: [],
  });
  const run = runCli(["clip", "--print", "--no-ner", "--rules", rulesPath], "");
  assert.equal(run.status, 0, `stderr: ${run.stderr}`);
  const sanitized = `卷宗号****456，联系电话138****5678，王****明到庭。\n`;
  assert.equal(run.stdout, sanitized);
  const receipt = JSON.parse(lastStderrLine(run)) as { schemaVersion: string };
  assert.equal(receipt.schemaVersion, "sanitization-report-v1");
  assert.equal(readClipboard(), sanitized.trimEnd());
});

test("cli clip: --restore runs the matter code table backwards into the clipboard", () => {
  const dir = freshRoot("lca-cli23-d3-");
  const env = { LCA_VAULT_ROOT: dir };
  const plain = `联系电话${PHONE}。`;
  const scrub = runCli(["scrub", "--matter", "m-clip", "--mode", "alias"], plain, env);
  assert.equal(scrub.status, 0, scrub.stderr);
  const sanitized = scrub.stdout.trim();
  assert.ok(sanitized.includes("<手机号A>"), sanitized);

  writeClipboard(sanitized);
  const restore = runCli(["clip", "--restore", "--matter", "m-clip"], "", env);
  assert.equal(restore.status, 0, restore.stderr);
  const summary = JSON.parse(restore.stdout.trim().split("\n").at(-1)!) as {
    schemaVersion: string;
    restored: number;
    clipboard: string;
  };
  assert.equal(summary.schemaVersion, "clip-restore-v0");
  assert.ok(summary.restored >= 1);
  assert.equal(summary.clipboard, "written");
  assert.ok(readClipboard().includes(PHONE), `restored clipboard: ${readClipboard()}`);
});

test("cli clip: a blocked delivery never touches the clipboard (exit 1)", () => {
  const dir = freshRoot("lca-cli23-d4-");
  const env = { LCA_VAULT_ROOT: dir };
  // Run 1 books the phone as a mask record in the matter ledger.
  const first = runCli(["clip", "--text", `联系电话${PHONE}。`, "--mode", "partial", "--no-ner", "--matter", "m-block"], "", env);
  assert.equal(first.status, 0, first.stderr);
  const firstClipboard = readClipboard();

  // Run 2 whitelists the phone: the detection is exempt, the surface stays —
  // the persisted mask record makes it a ledger-surface residual, so the
  // delivery check blocks and the clipboard must NOT be rewritten.
  const rulesPath = writeRulesStore(dir, {
    schemaVersion: CUSTOM_RULES_SCHEMA,
    revision: 1,
    rules: [],
    blacklist: [],
    whitelist: [PHONE],
  });
  const second = runCli(
    ["clip", "--text", `联系电话${PHONE}。`, "--mode", "partial", "--no-ner", "--matter", "m-block", "--rules", rulesPath],
    "",
    env,
  );
  assert.equal(second.status, 1, `stderr: ${second.stderr}`);
  assert.ok(second.stderr.includes("delivery check blocked"), second.stderr);
  assert.equal(readClipboard(), firstClipboard, "blocked clip never rewrote the clipboard");
});

test("cli clip: clipboard-tool failure is a named runtime error (exit 1)", () => {
  // PATH-stripped env: node spawns fine (absolute execPath), powershell/pbcopy
  // are not found -> ClipboardError -> named runtime failure, exit 1.
  const run = runCli(["clip", "--text", PHONE, "--no-ner"], "", { PATH: "" });
  assert.equal(run.status, 1, `stderr: ${run.stderr}`);
  assert.ok(run.stderr.includes("clipboard_tool_failed"), run.stderr);
});

test("cli clip: --restore argument conflicts are usage errors (exit 2)", () => {
  const textConflict = runCli(["clip", "--restore", "--text", PHONE, "--matter", "m"], "");
  assert.equal(textConflict.status, 2);
  const noMatter = runCli(["clip", "--restore"], "");
  assert.equal(noMatter.status, 2);
  assert.ok(noMatter.stderr.includes("requires --matter"), noMatter.stderr);
});

// ─── E. engine-level integration (no CLI): rules + ledger coexist ───────────

test("engine custom rules: replace-track rule books codes, verify stays green", async () => {
  const dir = freshRoot("lca-cli23-e1-");
  const rulesPath = writeRulesStore(dir, {
    schemaVersion: CUSTOM_RULES_SCHEMA,
    revision: 1,
    rules: [{ id: "dossier", pattern: RULE_PATTERN, track: "replace", label: "卷宗号" }],
    blacklist: [NAME_BLACK],
    whitelist: [],
  });
  const engine = createEngine({
    mode: "alias",
    ner: false,
    customRules: compileCustomRules(loadRulesStore(rulesPath)),
  });
  try {
    const result = await engine.scrubText(RAW_TEXT);
    assert.ok(result.text.includes("<卷宗号A>"), `replace-track custom span renders a code: ${result.text}`);
    const span = result.receipt.spans.find((s) => s.ruleId === "dossier");
    assert.ok(span !== undefined, "receipt carries the custom span");
    assert.equal(span!.action, "code");
    assert.equal(span!.reversible, true);
    assert.equal(result.receipt.verify.status, "pass");
    assert.ok(result.receipt.counts.code >= 2); // dossier + phone (canon alias)
  } finally {
    await engine.dispose();
  }
});
