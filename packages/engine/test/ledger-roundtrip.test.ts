import { signedCliText } from "./reviewed-cli.ts";
// Ticket-5 acceptance: the project code table (station-4 ledger seam).
// Scrub -> restore round-trip identity, property-test style over seeded
// random synthetic documents (synthetic material only — never real case
// data).
//
// The four ledger properties asserted here (surface round trip fwd∘bwd,
// injective/no-collision UNIQUE, homonym split by tag, ledger key closure)
// are the machine-pinned conclusions of the math-verification suite
// (workspace 数学验证: Lean 4.30.0 SingleLedger.lean, 17 theorems, 0 sorryAx;
// TS property tests 24/24 green). This file asserts the production ledger
// satisfies those pinned property shapes — it does not re-derive the
// mathematics.
//
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import {
  CodeLedger,
  letterSequence,
  matterLedgerPath,
  surfaceKeyId,
  type SurfaceKey,
} from "../src/ledger/ledger.ts";
import { createEngine, roleTagFor } from "../src/engine.ts";
import { loadCanon } from "../src/rules/canon.ts";

const here = dirname(fileURLToPath(import.meta.url));

// ─── deterministic PRNG (Mulberry32, same pattern as the math suite) ────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rand: () => number, items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)]!;
}

interface RunPropertyOptions {
  trials: number;
  seed: number;
}

function runProperty(
  name: string,
  options: RunPropertyOptions,
  body: (rand: () => number, trial: number) => void,
): void {
  for (let trial = 0; trial < options.trials; trial += 1) {
    const rand = mulberry32(options.seed + trial);
    try {
      body(rand, trial);
    } catch (error) {
      throw new Error(
        `property ${name} failed at trial ${trial} (seed ${options.seed + trial}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

// ─── synthetic corpus pools (invented values) ───────────────────────────────

const NAME_POOL = ["张伟", "林晓梅", "陈晓东", "王芳", "李国强", "赵敏", "孙立"];
const ORG_POOL = ["宏图科技有限公司", "星河贸易有限公司", "恒安物流有限公司"];
const PHONE_POOL = ["13812345678", "13998765432", "15066778899"];
const FILLER_POOL = [
  "本院经审理查明，",
  "双方签订合同约定，",
  "依照法律规定，",
  "本案争议焦点为",
  "经质证，",
  "原告诉称，",
  "上述事实有证据在卷佐证。",
  "判决如下。",
];
const ROLE_TAG_POOL: readonly string[] = [null, "原告", "被告", "律师", "证人"];
const PREFIX_POOL = ["人物", "电话号码", "身份证号", "机构名", "银行"];

// ─── A. deterministic fixtures ──────────────────────────────────────────────

test("A1 · full name + short name are two writings, two codes, both restore (机器不自动并)", () => {
  const ledger = new CodeLedger("fixture-1");
  const full = ledger.allocateFor({ surface: "北京宏图科技有限公司", splitTag: null }, "机构名").code;
  const short = ledger.allocateFor({ surface: "宏图公司", splitTag: null }, "机构名").code;
  assert.notEqual(full, short);
  assert.equal(ledger.bwd(full)!.surface, "北京宏图科技有限公司");
  assert.equal(ledger.bwd(short)!.surface, "宏图公司");
  const doc = `北京宏图科技有限公司（以下简称宏图公司）与星河贸易有限公司签订合同。`
    .replace("北京宏图科技有限公司", full)
    .replace("宏图公司", short)
    .replace("星河贸易有限公司", ledger.allocateFor({ surface: "星河贸易有限公司", splitTag: null }, "机构名").code);
  const restored = ledger.restore(doc);
  assert.equal(restored.text, "北京宏图科技有限公司（以下简称宏图公司）与星河贸易有限公司签订合同。");
  assert.equal(restored.restored, 3);
  assert.deepEqual(restored.leftover, []);
});

test("A2 · role-override prefixes: 原告A/被告A split homonyms, 律师A from context, 银行A from org label", () => {
  const ledger = new CodeLedger();
  const plaintiff = ledger.allocateFor({ surface: "张伟", splitTag: "原告" }, "原告").code;
  const defendant = ledger.allocateFor({ surface: "张伟", splitTag: "被告" }, "被告").code;
  assert.notEqual(plaintiff, defendant);
  assert.equal(plaintiff, "<原告A>");
  assert.equal(defendant, "<被告A>");
  // Same writing under one role -> one code across occurrences.
  assert.equal(ledger.allocateFor({ surface: "张伟", splitTag: "原告" }, "原告").code, "<原告A>");
  // Role-override sequence is its own series (律师A, not 姓名B).
  assert.equal(ledger.allocateFor({ surface: "林晓梅", splitTag: "律师" }, "律师").code, "<律师A>");
  assert.equal(ledger.allocateFor({ surface: "林晓梅", splitTag: null }, "姓名").code, "<姓名A>");
  // Org-nature labels carry their own prefix series (reference naming face).
  assert.equal(ledger.allocateFor({ surface: "工商银行海城支行", splitTag: null }, "银行").code, "<银行A>");
  // Both homonym codes restore back to the same writing.
  assert.equal(ledger.restore(`${plaintiff}与${defendant}系同名`).text, "张伟与张伟系同名");
});

test("A3 · rename syncs across files sharing the ledger; pre-rename outputs keep restoring", async () => {
  const ledger = new CodeLedger("matter-rename");
  const engineA = createEngine({ mode: "alias", ner: false, ledger, file: "fileA" });
  const engineB = createEngine({ mode: "alias", ner: false, ledger, file: "fileB" });
  const text = "联系电话13812345678。案号（2026）海民初1024号。";
  const outA = await engineA.scrubText(text);
  const outB = await engineB.scrubText(text);
  // Cross-file consistency: same writing -> same code in both files.
  const code = "<手机号A>";
  assert.ok(outA.text.includes(code));
  assert.ok(outB.text.includes(code));
  assert.deepEqual(outA.receipt.ledger, { codeEntries: 1, maskRecords: 0, keepRecords: 1, scope: "shared" });
  // Occurrence bookkeeping records both related files.
  const entry = ledger.entriesView()[0]!;
  assert.equal(entry.occurrences["fileA"], 1);
  assert.equal(entry.occurrences["fileB"], 1);
  // Rename once -> every related file re-renders/repairs through the table.
  assert.equal(ledger.rename(code, "<电话甲>"), "<电话甲>");
  // Files written before the rename keep restoring (history aliasing).
  assert.equal(ledger.restore(outA.text).text, text);
  assert.equal(ledger.restore(outB.text).text, text);
  // Later renders embed the new display.
  const engineC = createEngine({ mode: "alias", ner: false, ledger, file: "fileC" });
  const outC = await engineC.scrubText("联系电话13812345678。");
  assert.ok(outC.text.includes("<电话甲>"));
  assert.equal(ledger.restore(outC.text).text, "联系电话13812345678。");
});

test("A4 · UNIQUE constraint: rename onto a taken display is refused, named error", () => {
  const ledger = new CodeLedger();
  const a = ledger.allocateFor({ surface: "13812345678", splitTag: null }, "电话号码").code;
  const b = ledger.allocateFor({ surface: "13998765432", splitTag: null }, "电话号码").code;
  assert.equal(a, "<电话号码A>");
  assert.equal(b, "<电话号码B>");
  assert.throws(() => ledger.rename(b, a), /ledger_display_taken/);
  // Stable codes, historical displays and registered writings are all guarded.
  assert.throws(() => ledger.rename(b, "13812345678"), /ledger_display_taken/);
  assert.throws(() => ledger.rename("不存在", "<电话甲>"), /ledger_unknown_code/);
});

test("A5 · interval bookkeeping: continuation numbering never reuses a handed-out number", () => {
  const ledger = new CodeLedger();
  assert.equal(ledger.allocateFor({ surface: "13812345678", splitTag: null }, "电话号码").code, "<电话号码A>");
  assert.equal(ledger.allocateFor({ surface: "13998765432", splitTag: null }, "电话号码").code, "<电话号码B>");
  // A rename onto a foreign code shape occupies that rendering; the sequence
  // continues past it (skipped renderings are never handed out twice).
  ledger.rename("<电话号码B>", "<电话号码D>");
  assert.equal(ledger.allocateFor({ surface: "15066778899", splitTag: null }, "电话号码").code, "<电话号码C>");
  assert.equal(ledger.allocateFor({ surface: "18600001111", splitTag: null }, "电话号码").code, "<电话号码E>");
  // 27th allocation wraps to the two-letter form.
  const wide = new CodeLedger();
  for (let i = 1; i <= 26; i += 1) {
    wide.allocateFor({ surface: `1381234${String(i).padStart(4, "0")}`, splitTag: null }, "电话号码");
  }
  assert.equal(
    wide.allocateFor({ surface: "13812340027", splitTag: null }, "电话号码").code,
    `<电话号码${letterSequence(27)}>`,
  );
});

test("A6 · three-track booking: replace/mask/keep all land in the table, masks stay irreversible", async () => {
  const ledger = new CodeLedger("matter-track");
  const engine = createEngine({ mode: "alias", ner: false, ledger, file: "t" });
  const text = "联系电话13812345678。案号（2026）海民初1024号。证件号110105199003074210。";
  const result = await engine.scrubText(text);
  assert.deepEqual(result.receipt.ledger, { codeEntries: 2, maskRecords: 0, keepRecords: 1, scope: "shared" });
  // The keep record books the case number (untouched track).
  assert.equal(ledger.recordsView()[0]!.track, "keep");

  const maskLedger = new CodeLedger("matter-track-mask");
  const maskEngine = createEngine({ mode: "partial", ner: false, ledger: maskLedger, file: "t" });
  const masked = await maskEngine.scrubText("联系电话13812345678。证件号110105199003074210。");
  assert.deepEqual(masked.receipt.ledger, { codeEntries: 0, maskRecords: 2, keepRecords: 0, scope: "shared" });
  // Restore leaves masked spans exactly as the sanitizer left them.
  const back = maskLedger.restore(masked.text);
  assert.equal(back.text, masked.text);
  assert.equal(back.restored, 0);
  assert.ok(back.text.includes("138****5678"));
  assert.ok(!back.text.includes("13812345678"));
});

test("A7 · persistence: save/load keeps allocation continuity, rename history and records", () => {
  const dir = mkdtempSync(join(tmpdir(), "lca-ledger-"));
  const path = matterLedgerPath(dir, "matter-save");
  const ledger = new CodeLedger("matter-save");
  ledger.allocateFor({ surface: "13812345678", splitTag: null }, "电话号码", "fileA");
  ledger.allocateFor({ surface: "张伟", splitTag: "原告" }, "原告", "fileA");
  ledger.rename("<原告A>", "<当事人甲>");
  ledger.recordKeep({ surface: "（2026）海民初1024号", splitTag: null }, "fileA");
  ledger.save(path);
  const loaded = CodeLedger.load(path);
  assert.equal(loaded.matterId, "matter-save");
  assert.equal(loaded.fwd({ surface: "13812345678", splitTag: null }), "<电话号码A>");
  assert.equal(loaded.fwd({ surface: "张伟", splitTag: "原告" }), "<当事人甲>");
  // Continuation numbering survives the round trip (no reuse).
  assert.equal(loaded.allocateFor({ surface: "13998765432", splitTag: null }, "电话号码").code, "<电话号码B>");
  // History aliasing survives: pre-rename outputs still restore.
  assert.equal(loaded.restore("<原告A>出庭，<当事人甲>到庭。").text, "张伟出庭，张伟到庭。");
  // Corrupt/foreign schema fails closed. A NEWER generation is named-refused
  // as ledger_schema_newer (ticket 25 版本漂移机制 #3: 低版本副本读高版本数据
  // = 具名拒读, never a silent approximation); anything else stays
  // ledger_schema_unsupported.
  const newer = path.replace("code-table.json", "newer.json");
  writeFileSync(newer, JSON.stringify({ schemaVersion: "code-table-v999", entries: [] }), "utf8");
  assert.throws(() => CodeLedger.load(newer), /ledger_schema_newer/);
  const foreign = path.replace("code-table.json", "foreign.json");
  writeFileSync(foreign, JSON.stringify({ schemaVersion: "some-other-format", entries: [] }), "utf8");
  assert.throws(() => CodeLedger.load(foreign), /ledger_schema_unsupported/);
  rmSync(dir, { recursive: true, force: true });
});

test("A8 · matter path validation is fail-closed (no traversal, no separators)", () => {
  assert.throws(() => matterLedgerPath("/vault", "../escape"), /ledger_bad_matter_id/);
  assert.throws(() => matterLedgerPath("/vault", "a/b"), /ledger_bad_matter_id/);
  assert.throws(() => matterLedgerPath("/vault", ""), /ledger_bad_matter_id/);
});

// ─── B. property tests (seeded random synthetic documents) ──────────────────

/** A random synthetic document as a token list; the text is the concatenation. */
interface SlotToken {
  kind: "slot";
  key: SurfaceKey;
  prefix: string;
}
interface PlainToken {
  kind: "plain";
  text: string;
}
type Token = SlotToken | PlainToken;

function randomDoc(rand: () => number): { tokens: Token[]; text: string } {
  const tokens: Token[] = [];
  let text = "";
  const count = 3 + Math.floor(rand() * 6);
  for (let i = 0; i < count; i += 1) {
    const filler = pick(rand, FILLER_POOL);
    text += filler;
    tokens.push({ kind: "plain", text: filler });
    // Sometimes reuse a writing already in the doc (same key -> same code).
    const reuse = tokens.length > 3 && rand() < 0.35;
    const surface = reuse
      ? pick(rand, [...NAME_POOL, ...PHONE_POOL])
      : pick(rand, [...NAME_POOL, ...ORG_POOL, ...PHONE_POOL]);
    const splitTag = pick(rand, ROLE_TAG_POOL);
    const prefix = splitTag ?? (PHONE_POOL.includes(surface) ? "电话号码" : pick(rand, PREFIX_POOL));
    tokens.push({ kind: "slot", key: { surface, splitTag }, prefix });
    text += surface;
  }
  const tail = pick(rand, FILLER_POOL);
  text += tail;
  tokens.push({ kind: "plain", text: tail });
  return { tokens, text };
}

function scrubTokens(ledger: CodeLedger, doc: ReturnType<typeof randomDoc>): string {
  let out = "";
  for (const token of doc.tokens) {
    if (token.kind === "plain") {
      out += token.text;
    } else {
      out += ledger.allocateFor(token.key, token.prefix, "prop").code;
    }
  }
  return out;
}

test("P1 · 往返恒等 (fwd∘bwd surface round trip) over 500 seeded random documents", () => {
  runProperty("P1", { trials: 500, seed: 0x5eed0001 }, (rand) => {
    const ledger = new CodeLedger();
    const doc = randomDoc(rand);
    const scrubbed = scrubTokens(ledger, doc);
    const restored = ledger.restore(scrubbed);
    assert.equal(restored.text, doc.text);
    assert.equal(restored.restored, doc.tokens.filter((t) => t.kind === "slot").length);
    // fwd∘bwd on every entry (pinned property 1 at the pair level).
    for (const [key, code] of ledger.toEntryPairs()) {
      assert.deepEqual(ledger.bwd(code), key);
    }
    assert.deepEqual(restored.leftover, []);
  });
});

test("P2 · 单射不撞 (injective, no collision) over 500 seeded random ledgers", () => {
  runProperty("P2", { trials: 500, seed: 0x5eed0002 }, (rand) => {
    const ledger = new CodeLedger();
    const doc = randomDoc(rand);
    const scrubbed = scrubTokens(ledger, doc);
    const pairs = ledger.toEntryPairs();
    // No duplicate keys (one writing = one unknown).
    const keyIds = pairs.map(([k]) => surfaceKeyId(k));
    assert.equal(new Set(keyIds).size, keyIds.length);
    // No duplicate codes/displays; codes never collide with registered
    // writings or plain text of the document.
    const codes = pairs.map(([, c]) => c);
    assert.equal(new Set(codes).size, codes.length);
    for (const code of codes) {
      for (const [key] of pairs) assert.notEqual(code, key.surface);
      for (const token of doc.tokens) {
        if (token.kind === "plain") assert.ok(!token.text.includes(code));
      }
      assert.ok(scrubbed.includes(code));
    }
  });
});

test("P3 · 同名拆号 (homonym split by tag): same writing, distinct tags, distinct codes, both restore", () => {
  runProperty("P3", { trials: 500, seed: 0x5eed0003 }, (rand) => {
    const ledger = new CodeLedger();
    const surface = pick(rand, NAME_POOL);
    const tags = ["原告", "被告", "律师", null];
    const a = pick(rand, tags);
    let b = pick(rand, tags);
    while (b === a) b = pick(rand, tags);
    const codeA = ledger.allocateFor({ surface, splitTag: a }, a ?? "姓名").code;
    const codeB = ledger.allocateFor({ surface, splitTag: b }, b ?? "姓名").code;
    assert.notEqual(codeA, codeB);
    assert.equal(ledger.restore(`${codeA}与${codeB}`).text, `${surface}与${surface}`);
  });
});

test("P4 · 账本键封闭 (ledger key closure): every code in the output resolves through bwd", () => {
  runProperty("P4", { trials: 500, seed: 0x5eed0004 }, (rand) => {
    const ledger = new CodeLedger();
    const doc = randomDoc(rand);
    const scrubbed = scrubTokens(ledger, doc);
    for (const match of scrubbed.matchAll(/<[^<>]{1,40}>/g)) {
      const back = ledger.bwd(match[0]);
      assert.ok(back !== null, `unresolved code ${match[0]}`);
      assert.ok(doc.text.includes(back.surface));
    }
    assert.equal(ledger.restore(scrubbed).text, doc.text);
  });
});

test("P5 · rename with random history chains keeps every generation restorable", () => {
  runProperty("P5", { trials: 200, seed: 0x5eed0005 }, (rand) => {
    const ledger = new CodeLedger();
    const surface = pick(rand, PHONE_POOL);
    const code = ledger.allocateFor({ surface, splitTag: null }, "电话号码").code;
    const generations: string[] = [code];
    let current = code;
    for (let step = 0; step < 3; step += 1) {
      const next = `<电话${letterSequence(Math.floor(rand() * 20) + 1)}>`;
      if (ledger.entriesView().some((e) => e.displayHistory.includes(next))) continue;
      ledger.rename(current, next);
      generations.push(next);
      current = next;
    }
    // Every generation restores back to the same writing.
    for (const generation of generations) {
      assert.equal(ledger.restore(`联系电话${generation}。`).text, `联系电话${surface}。`);
    }
  });
});

// ─── C. engine-level round trips ────────────────────────────────────────────

test("engine alias round trip: scrub -> restore is the identity on rules-detectable text", async () => {
  const engine = createEngine({ mode: "alias", ner: false });
  const text = "联系电话13812345678。案号（2026）海民初1024号。证件号110105199003074210。";
  const result = await engine.scrubText(text);
  assert.ok(!result.text.includes("13812345678"));
  assert.ok(result.text.includes("（2026）海民初1024号"), "keep track untouched");
  const restored = result.ledger.restore(result.text);
  assert.equal(restored.text, text);
  assert.deepEqual(restored.leftover, []);
  // Receipt declares type-level reversibility per span.
  for (const span of result.receipt.spans) {
    if (span.action === "code" || span.action === "keep") assert.equal(span.reversible, true);
    else assert.equal(span.reversible, false);
  }
});

test("engine mask round trip: mask/erase classes stay masked and are declared irreversible", async () => {
  for (const mode of ["partial", "full", "blank"] as const) {
    const engine = createEngine({ mode, ner: false });
    const text = "联系电话13812345678。证件号110105199003074210。";
    const result = await engine.scrubText(text);
    const restored = result.ledger.restore(result.text);
    assert.equal(restored.text, result.text, `${mode}: nothing to restore, masked spans stay`);
    assert.equal(restored.restored, 0);
    assert.ok(!restored.text.includes("13812345678"));
    const maskSpans = result.receipt.spans.filter((s) => s.action !== "keep");
    assert.ok(maskSpans.length >= 2);
    assert.ok(maskSpans.every((s) => s.reversible === false), `${mode}: type-level declaration`);
    await engine.dispose();
  }
});

test("engine role tags: canon lexicons drive the prefix override", () => {
  const canon = loadCanon();
  assert.equal(roleTagFor(canon, "原告张三与被告李四", 2), "原告"); // 张三 at [2,4)
  assert.equal(roleTagFor(canon, "原告张三与被告李四", 7), "被告"); // 李四 at [7,9)
  assert.equal(roleTagFor(canon, "乙方指派律师林晓梅", 6), "律师"); // 林晓梅 at [6,9)
  assert.equal(roleTagFor(canon, "原告：张三", 3), "原告"); // connector allowed
  assert.equal(roleTagFor(canon, "原审原告张三", 4), "原审原告"); // longest match
  assert.equal(roleTagFor(canon, "联系电话13812345678", 4), null);
});

test("engine role split E2E: homonym split and full text round trip through NER", async () => {
  const engine = createEngine({ mode: "alias" });
  try {
    const text = "原告张伟与被告张伟系同名，原告张伟主张被告张伟偿还欠款。";
    const result = await engine.scrubText(text);
    if (result.receipt.ner.available) {
      // Both writings coded, neither surface left in the output.
      assert.ok(!result.text.includes("张伟"));
      assert.ok(result.text.includes("<原告"));
      assert.ok(result.text.includes("<被告"));
      const restored = result.ledger.restore(result.text);
      assert.equal(restored.text, text);
      // Homonym split: the two codes differ while both restore to 张伟.
      const codes = [...new Set(result.receipt.spans.filter((s) => s.type === "name").map((s) => s.code))];
      assert.ok(codes.length >= 2, `codes=${JSON.stringify(codes)}`);
    }
  } finally {
    await engine.dispose();
  }
});

// ─── D. CLI round trip through a matter record under a temp vault root ──────

const cliTmp = mkdtempSync(join(tmpdir(), "lca-ledger-cli-"));
after(() => rmSync(cliTmp, { recursive: true, force: true }));

test("cli: only signed review persists the code table, restore --matter round-trips it", async () => {
  const cliPath = join(here, "..", "src", "cli", "lca.ts");
  const env = { ...process.env, LCA_VAULT_ROOT: cliTmp };
  const text = "联系电话13812345678。案号（2026）海民初1024号。";

  const scrub = spawnSync(process.execPath, [cliPath, "scrub", "--matter", "matter-cli", "--mode", "alias"], {
    input: text,
    encoding: "utf8",
    timeout: 120_000,
    env,
  });
  assert.equal(scrub.status,1);
  assert.match(scrub.stderr!,/delivery_review_required/);
  assert.equal(scrub.stdout,"");
  assert.throws(()=>readFileSync(matterLedgerPath(cliTmp,"matter-cli")),{code:"ENOENT"});
  const sanitized = (await signedCliText(cliPath,text,"alias",env,"matter-cli")).text;
  assert.ok(sanitized.includes("<手机号A>"));
  const record = matterLedgerPath(cliTmp, "matter-cli");
  const persisted = JSON.parse(readFileSync(record, "utf8")) as { schemaVersion: string; matterId: string };
  assert.equal(persisted.schemaVersion, "code-table-v1");
  assert.equal(persisted.matterId, "matter-cli");

  const restore = spawnSync(process.execPath, [cliPath, "restore", "--matter", "matter-cli"], {
    input: sanitized,
    encoding: "utf8",
    timeout: 60_000,
    env,
  });
  assert.equal(restore.status, 0, `stderr: ${restore.stderr}`);
  assert.equal(restore.stdout, `${text}\n`);
  const summary = JSON.parse(restore.stderr!.trim()) as {
    schemaVersion: string;
    restored: number;
    irreversible: string[];
  };
  assert.equal(summary.schemaVersion, "restore-receipt-v0");
  assert.ok(summary.restored >= 1);
  assert.deepEqual(summary.irreversible, ["partialMask", "fullMask", "erase"]);
});

test("cli: restore without a matter record fails closed with a named error (exit 3 unauthorized, ticket 7 contract)", () => {
  const cliPath = join(here, "..", "src", "cli", "lca.ts");
  const env = { ...process.env, LCA_VAULT_ROOT: cliTmp };
  const run = spawnSync(process.execPath, [cliPath, "restore", "--matter", "no-such-matter"], {
    input: "",
    encoding: "utf8",
    timeout: 60_000,
    env,
  });
  assert.equal(run.status, 3);
  assert.ok(run.stderr!.includes("matter_not_found"));
});

test('机构版式代号关联原编号，每种空格和折行仍逐字可还原，项目之间不通用', async t => {
  const {renderCode}=await import('../src/writeback/gaps.ts');
  const {projectLabel}=await import('../src/review/edition.ts');
  const dir=mkdtempSync(join(tmpdir(),'lca-layout-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const forms=['苏州川宁科技有限公司','苏州川宁\n科技有限公司','苏州川 宁科技有限公司'];
  const allocate=(ledger:CodeLedger,surface:string)=>ledger.allocateFor({surface,splitTag:null},'机构名').code;
  const ledger=new CodeLedger("layouts"), path=matterLedgerPath(dir,'layouts');
  const tokens=forms.map(value=>renderCode(value,allocate(ledger,value)));
  assert.ok(tokens[1].includes('〔1〕\n') && tokens[1].endsWith('〔2〕'));
  assert.ok(tokens.slice(1).every(v=>v.startsWith(tokens[0].slice(0,-1)+'·写法')));
  assert.equal(ledger.codeEntryCount,3);
  ledger.save(path);
  const saved=CodeLedger.load(path);
  assert.equal(saved.restore(tokens.join('/')).text,forms.join('/'));
  assert.equal(saved.restore(tokens[1].split('\n')[1]).text,forms[1].split('\n')[1]);
  const project=(id:string)=>CodeLedger.loadOrCreate(join(dir,'file-'+id+'.json'),'sheet',projectLabel(id.repeat(64)));
  const normal=allocate(project('a'),forms[0]), wrapped=allocate(project('a'),forms[1]);
  assert.ok(wrapped.startsWith(normal.slice(0,-1)+'·写法'));
  assert.notEqual(wrapped,allocate(project('b'),forms[1]));
  assert.equal(project('b').restore(wrapped).restored,0);
  const p = project('c');
  const roles = ['被告','原告'].map(splitTag => forms.map(surface=>p.allocateFor({surface,splitTag},splitTag).code));
  assert.ok(roles.every(([plain,folded])=>folded.startsWith(plain.slice(0,-1)+'·写法')));
  assert.notEqual(roles[0][1],roles[1][1]);
});
