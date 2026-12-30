// Synthetic fixtures only. Check the bytes and decisions a user receives.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { CodeLedger, createEngine, ReviewArchive, ReviewSession, compileCustomRules, parseRulesStore } from "../src/index.ts";
import { NerWorkerClient } from "../src/ner/client.ts";
import { resolveNerModelSource } from "../src/ner/model-source.ts";
import { prepareDocumentReview } from "../src/review/document.ts";
import { renderMask } from "../src/writeback/text.ts";

test("one folded writing remains one entity through correction, undo, rename, save and restore", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lca-synthetic-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "ledger.json");
  const surface = "林川\r\n舟\t帆";
  const text = "原告" + surface + "诉请判令被告偿还欠款。";
  const customRules = compileCustomRules(parseRulesStore({
    schemaVersion: "custom-rules-v1", revision: 0, blacklist: [], whitelist: [],
    rules: [{ id: "fold", pattern: "林川\\r\\n舟\\t帆", label: "当事人", track: "replace", enabled: true }],
  }));
  const ledger = new CodeLedger("fold");
  const engine = createEngine({ mode: "alias", ledger, ner: false, customRules });
  t.after(() => engine.dispose());
  const detection = await engine.detectText(text);
  const session = new ReviewSession({ text, detection, mode: "alias", ledger, archive: ReviewArchive.loadOrCreate(null, "fold") });
  const group = session.snapshot().groups.find(g => g.surface === surface)!;
  assert.equal(group.indices.length, 3);
  assert.equal(ledger.codeEntryCount, 1);
  const middle = group.indices[1]!;
  session.annotate(middle, "partialMask");
  assert.ok(session.spansView().filter(s => group.indices.includes(s.index)).every(s => /^\*+$/.test(s.preview!)));
  const masked = await engine.scrubText(text, { plan: session.buildPlan() });
  assert.equal(masked.text, text.replace(surface, "**\r\n*\t*"));
  session.undo();
  session.drop(middle);
  assert.equal(session.buildPlan().spans.filter(s => s.type === "custom").length, 0);
  session.undo();
  session.exempt(middle);
  assert.deepEqual(session.snapshot().whitelist, [surface]);
  assert.equal(session.spansView().filter(s => s.status === "exempt").length, 3);
  session.undo();
  assert.throws(() => session.assertReviewComplete(), /review_confirmation_required/);
  for (const g of session.snapshot().groups) session.confirmGroup(g.surface, g.role);
  session.assertReviewComplete();
  const plan = session.buildPlan();
  assert.equal(plan.spans.filter(s => s.type === "custom").length, 1);
  const result = await engine.scrubText(text, { plan });
  const code = result.receipt.spans.find(s => s.type === "custom")!.code!;
  assert.equal(result.text, text.replace(surface, code));
  assert.equal(ledger.bwd(code)?.surface, surface);
  assert.equal(ledger.entriesView()[0]!.occurrences[""], 1);
  const base = session.snapshot().codeTable[0]!.code;
  session.renameCode(base, "<甲方>");
  session.renameCode("<甲方>", "<委托人>");
  assert.throws(() => session.assertReviewComplete(), /review_confirmation_required/);
  session.saveLedger(path);
  const read = CodeLedger.load(path);
  assert.deepEqual(read.restore(result.text), { text, restored: 1, leftover: [] });
  assert.equal(read.restore("<甲方>〔2〕").text, "舟");
  assert.equal(read.restore("<委托人>〔3〕").text, "帆");
  assert.equal(read.restore(masked.text).text, masked.text);
  const other = read.allocateFor({ surface: "示例", splitTag: null }, "姓名");
  assert.throws(() => read.rename(other.code, "<甲方>"), /ledger_display_taken/);
  read.recordMask({surface, splitTag: null}, "partialMask", "**\r\n*\t*");
  assert.equal(read.stats().maskRecords, 1);
});

test("short partial masks cannot reveal every original character", () => {
  assert.equal(renderMask("partialMask", "name", "示例"), "**");
  assert.equal(renderMask("partialMask", "phone", "7654321"), "*******");
  assert.equal(renderMask("partialMask", "phone", "13900001234"), "139****1234");
});

test("labelled and bilingual names, aliases and addresses stop at clause boundaries", async t => {
  const engine = createEngine({ mode: "alias", ner: false });
  t.after(() => engine.dispose());
  const text = "收件人：江飞舟，曾用名白浪。证人Alex 郑，居住于无名新区。\nWitness: Riley Oak.\nThe Parties agreed. 2026年2月1日支付100万元。";
  const detection = await engine.detectText(text);
  const hits = detection.spans.filter(s => s.ruleId?.startsWith("context."));
  assert.deepEqual(hits.map(s => text.slice(s.start, s.end)), ["江飞舟", "白浪", "Alex 郑", "无名新区", "Riley Oak"]);
  assert.ok(hits.every(s => s.reviewRequired));
  const scrubbed = await engine.scrubText(text);
  assert.ok(scrubbed.text.endsWith("The Parties agreed. 2026年2月1日支付100万元。"));
  assert.equal(scrubbed.receipt.verify.status, "pass");
});

test("money under cell headings keeps representative detection and survives native XLSX review", async t => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("样本");
  sheet.addRow(["电话", "金额", "履行日期"]);
  for (let i = 0; i < 3; i++) sheet.addRow(["13900001234", (123 + i) + "元", "2026年2月1日"]);
  const buffer = await book.xlsx.writeBuffer();
  const original = Buffer.from(buffer);
  const ledger = new CodeLedger("table");
  const engine = createEngine({ mode: "alias", ledger, ner: false });
  t.after(() => engine.dispose());
  const doc = await prepareDocumentReview(buffer, engine, ledger, "xlsx");
  let calls = 0;
  const detection = await doc.detect!((text, options) => {
    assert.ok(options?.regions?.length);
    calls++;
    return engine.detectText(text, options);
  });
  assert.equal(calls, 1);
  const session = new ReviewSession({ text: doc.text, detection, mode: "alias", ledger, archive: ReviewArchive.loadOrCreate(null, "table") });
  for (const g of session.snapshot().groups) session.confirmGroup(g.surface, g.role);
  session.assertReviewComplete();
  const rendered = await doc.render(session.buildPlan());
  const out = new ExcelJS.Workbook();
  await out.xlsx.load(rendered.bytes);
  for (let i = 0; i < 3; i++) {
    const row = out.worksheets[0]!.getRow(i + 2);
    const phone = row.getCell(1).text;
    assert.notEqual(phone, "13900001234");
    assert.equal(ledger.restore(phone).text, "13900001234");
    assert.equal(row.getCell(2).text, (123 + i) + "元");
    assert.equal(row.getCell(3).text, "2026年2月1日");
  }
  assert.deepEqual(Buffer.from(buffer), original);
});

test("missing pins and an LFS pointer never qualify as the shipped NER asset", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lca-model-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "model_int8pc.onnx"), "version https://git-lfs.github.com/spec/v1\n");
  const hash = "22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f";
  const spec = { bytes: 152835832, sha256: hash };
  for (const files of [{}, { "model_int8pc.onnx": spec, "vocab.txt": spec }]) {
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ modelReleaseTag: "26.11.28", files, labels: { id2label: {} } }));
    await assert.rejects(resolveNerModelSource({ masterDir: dir }), /model_unavailable/);
  }
});

test("concurrent NER startup and subsequent worker recreation both run the pinned ONNX", async () => {
  const client = new NerWorkerClient({ modelDir: join(import.meta.dirname, "../../../models/ner-cn-v3") });
  for (let i = 0; i < 2; i++) {
    try {
      const [, result] = await Promise.all([client.init(), client.infer("原告张三与被告李四签订合同。")]);
      assert.ok(result.ok);
      assert.equal(result.meta.modelSha256, "22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f");
      assert.ok(result.meta.pass1.batches > 0);
      assert.ok(result.spans.some(s => s.type === "PER"));
      const switched = await client.call({ type: "init", modelDir: "unrelated/missing-model" });
      assert.ok(!switched.ok);
      assert.equal(switched.code, "model_unavailable");
    } finally {
      await client.dispose();
    }
  }
});

test("same writing under adverse procedural roles is a reviewable grammar signal independent of NER", async t => {
  const engine = createEngine({ mode: "alias", ner: false });
  t.after(() => engine.dispose());
  for (const [left, right] of [["原告", "被告"], ["上诉人", "被上诉人"], ["申请人", "被申请人"]]) {
    const text = left + "钟子明到庭。" + right + "钟子明提交答辩状。";
    const result = await engine.scrubText(text);
    const hits = result.receipt.spans.filter(s => s.ruleId === "context.person.opposing-roles");
    assert.equal(hits.length, 2);
    assert.ok(hits.every(s => s.reviewRequired && s.provenance === "ruleOverride"));
    assert.notEqual(hits[0]!.code, hits[1]!.code);
    assert.equal(result.ledger.restore(result.text).text, text);
  }
  for (const text of ["原告出庭。被告出庭。", "原告江泉到庭。被告江泉明到庭。", "原告未能到庭。被告未能到庭。", "原告许音签署。原告许音出庭。"]) {
    const result = await engine.detectText(text);
    assert.ok(!result.spans.some(s => s.ruleId === "context.person.opposing-roles"));
  }
});

test("party record binding needs the full role, model range and validated labelled field", async () => {
  const { runRules } = await import("../src/rules/engine.ts");
  const match = (text: string, end = 5, reviewRequired = false) =>
    runRules(text, undefined, {personSpans: [{start: 2, end, reviewRequired}], retainOverlaps: true, checksumCandidates: true})
      .some(hit => hit.ruleId === "context.person.party-record");
  const text = "原告许飞舟，手机号码：13900001234。";
  assert.ok(match(text));
  assert.ok(!match(text, 4));
  assert.ok(!match(text, 5, true));
  assert.ok(!match("证人许飞舟，手机号码：13900001234。"));
  assert.ok(!match("原告许飞舟，身份证号：110105199003074216。"));
  assert.ok(!match("原告许飞舟，手机号码：1390000。"));
  assert.ok(!match("原告许飞舟，邮箱：13900001234。"));
  assert.ok(!match("原告许飞舟，联系电话\n13900001234。"));
});

test("a checksum candidate yields to the model without falsely qualifying uncalibrated evidence", async () => {
  const { actionForDetection, mergeRuleAndNerSpans } = await import("../src/engine.ts");
  const { loadCanon } = await import("../src/rules/canon.ts");
  const canon = loadCanon();
  const model = [{start: 3, end: 21, type: "PER", entropy: 0.1}];
  const rules = [{start: 3, end: 21, type: "id_card", track: "keep" as const, provenance: "rule" as const,
    ruleId: "id.card.18", codeLabel: "身份证号", reason: "id_checksum_mismatch" as const}];
  const [plain] = mergeRuleAndNerSpans(rules, model, canon, { strictReview: true });
  assert.equal(plain.type, "name");
  assert.equal(plain.provenance, "defaultMasked");
  assert.equal(plain.reviewRequired, true);
  assert.equal(actionForDetection("alias", plain), "fullMask");
  assert.equal(actionForDetection("alias", { provenance: "defaultMasked", track: "keep" }), "keep");
  // Synthetic calibration contract only. No certificate is used by the deployed model.
  const modelSha256 = "a".repeat(64);
  const calibration = {
    schema: "ner-entropy-calibration-v1" as const, modelSha256, rulesSha256: canon.sourceSha256, qualified: true,
    thresholds: {PER: {heldoutConfirmed: 300, heldoutErrors: 0, precisionLower95: 0.99006, maxEntropy: 0.2}},
  };
  const [qualified] = mergeRuleAndNerSpans(rules, model, canon, {modelSha256, calibration});
  assert.equal(qualified.provenance, "modelConfirmed");
  const [mismatched] = mergeRuleAndNerSpans(rules, model, canon, {modelSha256: "b".repeat(64), calibration});
  assert.equal(mismatched.provenance, "defaultMasked");
});
