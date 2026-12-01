// Legacy-format tests (ticket 12): CFB container, Excel 97 binary workbook
// (.xls, BIFF8), Word 97 binary document (.doc). Synthetic samples only —
// built by tools/legacy-samples.ts — plus two fixtures produced by the local
// office suite from synthetic text (test/fixtures/legacy/office-probe.*),
// proving the parsers read genuinely produced legacy files, not just our own
// writer's output. Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  parseCfb,
  rootStream,
  writeCfb,
  type CfbNode,
} from "../src/writeback/cfb.ts";
import {
  extractCellText,
  parseBiffGlobals,
  scrubXls97Buffer,
} from "../src/writeback/xls97.ts";
import {
  extractDocText,
  parseClx,
  parseFib,
  scrubDoc97Buffer,
} from "../src/writeback/word97.ts";
import { createEngine } from "../src/engine.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import {
  buildCfbSample,
  buildDoc97Sample,
  buildXls97Sample,
  defaultDocParagraphs,
  defaultXlsSheets,
} from "../tools/legacy-samples.ts";

// Synthetic surfaces (invented values; the id carries a valid GB 11643 check
// digit so the canon checksum accepts it).
const PHONE = "13812345678";
const PHONE2 = "13900139000";
const ID = "110105199003074210";
const EMAIL = "test.user@example.com";

function findNode(root: CfbNode, path: string): CfbNode | null {
  let node: CfbNode | null = root;
  for (const part of path.split("/")) {
    node = (node.children ?? []).find((c) => c.name === part) ?? null;
    if (node === null) return null;
  }
  return node;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// ─── CFB container ───────────────────────────────────────────────────────────

test("CFB: parse/build round trip keeps every stream byte-exact (mini + regular + nested storage)", () => {
  const cfb = parseCfb(buildCfbSample());
  const rebuilt = writeCfb(cfb.root);
  const reparsed = parseCfb(rebuilt);
  // "Text" rides the mini stream (< 4096), "Data" regular sectors, and
  // "Metadata/Info" a nested storage.
  for (const path of ["Text", "Data", "Metadata/Info"]) {
    const a = findNode(cfb.root, path)?.data;
    const b = findNode(reparsed.root, path)?.data;
    assert.ok(a && b, `stream ${path} present in both containers`);
    assert.ok(bytesEqual(a, b), `stream ${path} byte-exact across rebuild`);
  }
  assert.equal(reparsed.version, 3);
});

test("CFB: bad magic fails closed with a named error", () => {
  const bytes = buildCfbSample();
  bytes[0] = 0x00;
  assert.throws(() => parseCfb(bytes), /cfb_bad_magic/);
});

// ─── xls97 (BIFF8) — generated synthetic workbook ────────────────────────────

test("xls97: parse generated workbook — sheets, SST, cell texts exact", () => {
  const xls = buildXls97Sample(defaultXlsSheets());
  const wb = rootStream(parseCfb(xls).root, "Workbook");
  assert.ok(wb, "Workbook stream present");
  const globals = parseBiffGlobals(wb);
  assert.deepEqual(globals.sheets.map((s) => s.name), ["当事人", "备用"]);
  assert.deepEqual(globals.sst?.strings.map((s) => s.text), [
    "姓名",
    "电话",
    "张伟",
    PHONE,
    `联系人李四 ${PHONE2}`,
  ]);
  const text = extractCellText(wb, globals);
  assert.ok(text.includes(PHONE) && text.includes(EMAIL) && text.includes("张伟"));
});

test("xls97: alias scrub → codes in cells, structure kept, restore round trip", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const xls = buildXls97Sample(defaultXlsSheets());
    const before = extractCellText(
      rootStream(parseCfb(xls).root, "Workbook")!,
      parseBiffGlobals(rootStream(parseCfb(xls).root, "Workbook")!),
    );
    const result = await scrubXls97Buffer(xls, engine, {});
    assert.equal(result.writeback.strategy, "record_rebuild");
    // Detected surfaces became codes.
    assert.ok(result.text.includes("<手机号A>") && result.text.includes("<邮箱A>"));
    assert.ok(!result.text.includes(PHONE) && !result.text.includes(EMAIL));
    assert.equal(result.writeback.residualHits, 0);
    assert.equal(result.writeback.sharedStringsReplaced, 2);
    assert.equal(result.writeback.inlineLabelsEdited, 1);
    assert.equal(result.writeback.extsstDropped, 1);
    assert.equal(result.writeback.structurePreserved, true);
    // Structure: sheet names survive; every lbPlyPos points at a sheet BOF.
    const outWb = rootStream(parseCfb(result.xls).root, "Workbook")!;
    const outGlobals = parseBiffGlobals(outWb);
    assert.deepEqual(outGlobals.sheets.map((s) => s.name), ["当事人", "备用"]);
    for (const sheet of outGlobals.sheets) {
      const id = outWb[sheet.plyPos]! | (outWb[sheet.plyPos + 1]! << 8);
      assert.equal(id, 0x0809, "lbPlyPos lands on a sheet BOF record");
    }
    // The rebuilt SST carries exactly the sanitized strings.
    assert.deepEqual(outGlobals.sst?.strings.map((s) => s.text), [
      "姓名",
      "电话",
      "张伟",
      "<手机号A>",
      "联系人李四 <手机号B>",
    ]);
    // Restore: codes resolve back to the original cell texts.
    const restored = result.ledger.restore(result.text);
    assert.equal(restored.text, before);
  } finally {
    await engine.dispose();
  }
});

test("xls97: partial mode renders the 138****5678 mask style", async () => {
  const engine = createEngine({ ner: false, mode: "partial" });
  try {
    const result = await scrubXls97Buffer(buildXls97Sample(defaultXlsSheets()), engine, {});
    assert.ok(result.text.includes("138****5678"), "partial phone mask present");
    assert.ok(!result.text.includes(PHONE), "original phone absent");
  } finally {
    await engine.dispose();
  }
});

test("xls97: workbook-scoped ledger gives the same surface the same code across two files", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const ledger = new CodeLedger();
    const a = await scrubXls97Buffer(buildXls97Sample(defaultXlsSheets()), engine, { ledger });
    const b = await scrubXls97Buffer(buildXls97Sample(defaultXlsSheets()), engine, { ledger });
    const codeA = a.text.match(/<手机号([A-Z]+)>/)?.[0];
    const codeB = b.text.match(/<手机号([A-Z]+)>/)?.[0];
    assert.ok(codeA && codeB, "codes allocated in both files");
    assert.equal(codeA, codeB, "same surface, same code across files (C1)");
  } finally {
    await engine.dispose();
  }
});

test("xls97: encrypted workbook (FilePass) is a named error to human review", async () => {
  const engine = createEngine({ ner: false });
  try {
    const xls = buildXls97Sample([
      {
        name: "S",
        cells: [{ kind: "labelsst", row: 0, col: 0, value: PHONE }],
      },
    ]);
    // Plant a FilePass record right after the globals BOF (the spec position).
    const cfb = parseCfb(xls);
    const wbNode = cfb.root.children![0] as { data: Uint8Array };
    const filePass = new Uint8Array(4 + 4);
    filePass[0] = 0x2f;
    filePass[1] = 0x00;
    filePass[2] = 0x04;
    filePass[3] = 0x00;
    const stream = wbNode.data;
    const patched = new Uint8Array(stream.length + filePass.length);
    patched.set(stream.subarray(0, 20), 0); // after the globals BOF
    patched.set(filePass, 20);
    patched.set(stream.subarray(20), 20 + filePass.length);
    const repacked = writeCfb({
      ...cfb.root,
      children: [{ name: "Workbook", kind: "stream", data: patched }],
    });
    await assert.rejects(
      () => scrubXls97Buffer(repacked, engine, {}),
      /xls97_encrypted_manual_review/,
    );
  } finally {
    await engine.dispose();
  }
});

test("xls97: malformed trailing SST continuation bytes fail closed", async () => {
  const engine = createEngine({ ner: false });
  try {
    const xls = buildXls97Sample(defaultXlsSheets(), { sstContinue: true });
    await assert.rejects(
      () => scrubXls97Buffer(xls, engine, {}),
      /xls97_sst_trailing_bytes/,
    );
  } finally {
    await engine.dispose();
  }
});

test("xls97: rich SST strings are scrubbed, runs retained, and aliases restore", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    // Sheet name strings ride SST index 0/1 in the globals; make the phone
    // string (index 3) rich.
    const xls = buildXls97Sample(defaultXlsSheets(), { richStringIndexes: [3] });
    const result = await scrubXls97Buffer(xls, engine, {});
    assert.equal(result.writeback.richStringsLeft, 0);
    assert.equal(result.writeback.richStringsRewritten, 1);
    assert.ok(!result.text.includes(PHONE));
    assert.equal(result.writeback.residualHits, 0);
    assert.ok(result.ledger.restore(result.text).text.includes(PHONE));
    const outStream = rootStream(parseCfb(result.xls).root, "Workbook", "Book")!;
    assert.equal(parseBiffGlobals(outStream).sst!.strings[3]!.rich, true);
  } finally {
    await engine.dispose();
  }
});

test("xls97: real office-produced workbook parses, scrubs, restores", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const bytes = readFileSync(new URL("./fixtures/legacy/office-probe.xls",import.meta.url));
    const wb = rootStream(parseCfb(bytes).root, "Workbook", "Book");
    assert.ok(wb, "Workbook stream found in a real container");
    const globals = parseBiffGlobals(wb);
    assert.deepEqual(globals.sheets.map((s) => s.name), ["DANGSHIREN", "BEIYONG"]);
    assert.deepEqual(
      globals.sst?.strings.map((s) => s.text),
      ["NAME", "PHONE", "ZHANGWEI", EMAIL],
    );
    const before = extractCellText(wb, globals);
    const result = await scrubXls97Buffer(bytes, engine, {});
    assert.ok(result.text.includes("<邮箱A>"));
    assert.ok(!result.text.includes(EMAIL));
    assert.equal(result.writeback.extsstDropped, 1);
    assert.equal(result.writeback.residualHits, 0);
    const restored = result.ledger.restore(result.text);
    assert.equal(restored.text, before);
  } finally {
    await engine.dispose();
  }
});

// ─── word97 (binary .doc) — generated synthetic documents ────────────────────

test("word97: single-piece document — extract, alias scrub, re-parse, restore", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const doc = buildDoc97Sample({ paragraphs: defaultDocParagraphs(), padWordDoc: true });
    const cfb = parseCfb(doc);
    const wd = rootStream(cfb.root, "WordDocument")!;
    const tbl = rootStream(cfb.root, "0Table")!;
    const fib = parseFib(wd, tbl.length);
    const clx = parseClx(tbl, fib.fcClx, fib.lcbClx);
    const docText = extractDocText(wd, clx, fib.lw[3]!);
    assert.equal(
      docText.text,
      `原告张伟，联系电话${PHONE}，证件号${ID}。\r被告李四，电子邮箱${EMAIL}，备用电话${PHONE2}。`,
    );
    assert.equal(docText.cpBeyondMain, 0);

    const result = await scrubDoc97Buffer(doc, engine, {});
    assert.equal(result.writeback.strategy, "text_region_rebuild");
    assert.ok(
      result.text.includes("<手机号A>") &&
        result.text.includes("<身份证号A>") &&
        result.text.includes("<邮箱A>") &&
        result.text.includes("<手机号B>"),
    );
    assert.ok(!result.text.includes(PHONE) && !result.text.includes(ID));
    assert.equal(result.writeback.changesApplied, 4);
    assert.equal(result.writeback.residualHits, 0);
    assert.equal(result.writeback.ccpTextOut, result.text.length);

    // Re-parse the rebuilt container: the sanitized text is exactly there.
    const cfb2 = parseCfb(result.doc);
    const wd2 = rootStream(cfb2.root, "WordDocument")!;
    const tbl2 = rootStream(cfb2.root, "0Table")!;
    const fib2 = parseFib(wd2, tbl2.length);
    const rt = extractDocText(wd2, parseClx(tbl2, fib2.fcClx, fib2.lcbClx), fib2.lw[3]!);
    assert.equal(rt.text, result.text);
    // fcMin never moves; the FIB carries the new fcMac/ccpText/cbMac.
    assert.equal(fib2.fcMin, fib.fcMin);
    assert.equal(fib2.fcMac, fib.fcMin + result.text.length * 2);
    // Restore round trip through the code table.
    const restored = result.ledger.restore(result.text);
    assert.equal(restored.text, docText.text);
  } finally {
    await engine.dispose();
  }
});

test("word97: multi-piece piece table scrubs across piece boundaries", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const doc = buildDoc97Sample({ paragraphs: defaultDocParagraphs(), splitPiece: true });
    const result = await scrubDoc97Buffer(doc, engine, {});
    assert.equal(result.writeback.pieces, 2);
    assert.ok(result.text.includes("<手机号A>"), "phone split across pieces still caught");
    const cfb2 = parseCfb(result.doc);
    const wd2 = rootStream(cfb2.root, "WordDocument")!;
    const tbl2 = rootStream(cfb2.root, "0Table")!;
    const fib2 = parseFib(wd2, tbl2.length);
    const rt = extractDocText(wd2, parseClx(tbl2, fib2.fcClx, fib2.lcbClx), fib2.lw[3]!);
    assert.equal(rt.text, result.text);
    const restored = result.ledger.restore(result.text);
    assert.ok(restored.text.includes(PHONE) && restored.text.includes(ID));
    // The full original text comes back through the code table (restore
    // round trip over both pieces).
    assert.ok(
      restored.text.includes(`联系电话${PHONE}`) &&
        restored.text.includes(`电子邮箱${EMAIL}`),
    );
  } finally {
    await engine.dispose();
  }
});

test("word97: detection straddling a piece boundary writes back once (regression)", async () => {
  // The split point must land INSIDE the phone number: joined length 28,
  // mid=14, phone occupies [9,20) — the piece boundary cuts "13812345678"
  // into "1381234" + "5678". Pre-fix this crashed with change_overlap
  // (negative clipped start in the continuation piece) and the old
  // multi-piece fixture never actually straddled a surface.
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const joined = `被告李四，联系电话${PHONE}，案由合同纠纷。`;
    const mid = Math.floor(joined.length / 2);
    assert.ok(
      mid > joined.indexOf(PHONE) && mid < joined.indexOf(PHONE) + PHONE.length,
      `split point ${mid} inside phone [${joined.indexOf(PHONE)},${joined.indexOf(PHONE) + PHONE.length})`,
    );
    const doc = buildDoc97Sample({ paragraphs: [joined], splitPiece: true });
    const result = await scrubDoc97Buffer(doc, engine, {});
    assert.equal(result.writeback.pieces, 2);
    assert.equal(result.text.split("<手机号A>").length - 1, 1, "code applied exactly once, not per fragment");
    const cfb2 = parseCfb(result.doc);
    const wd2 = rootStream(cfb2.root, "WordDocument")!;
    const tbl2 = rootStream(cfb2.root, "0Table")!;
    const fib2 = parseFib(wd2, tbl2.length);
    const rt = extractDocText(wd2, parseClx(tbl2, fib2.fcClx, fib2.lcbClx), fib2.lw[3]!);
    assert.equal(rt.text, result.text, "rebuilt piece table re-parses to the receipt text");
    const restored = result.ledger.restore(result.text);
    assert.equal(restored.text, joined, "restore round trip over the straddling surface");
  } finally {
    await engine.dispose();
  }
});

test("word97: compressed (cp1252) piece extracts and round trips", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const doc = buildDoc97Sample({
      paragraphs: ["案情摘要：当事人于2026年提起诉讼。"],
      compressedAsciiPiece: `Exhibit A contact ${PHONE} exhibit B ${ID}`,
    });
    const cfb = parseCfb(doc);
    const wd = rootStream(cfb.root, "WordDocument")!;
    const tbl = rootStream(cfb.root, "0Table")!;
    const fib = parseFib(wd, tbl.length);
    const clx = parseClx(tbl, fib.fcClx, fib.lcbClx);
    assert.equal(clx.pieces.filter((p) => p.compressed).length, 1);
    const docText = extractDocText(wd, clx, fib.lw[3]!);
    assert.ok(docText.text.includes(PHONE), "compressed piece text extracted");

    const result = await scrubDoc97Buffer(doc, engine, {});
    assert.ok(result.text.includes("<手机号A>"), "compressed piece sanitized");
    const cfb2 = parseCfb(result.doc);
    const wd2 = rootStream(cfb2.root, "WordDocument")!;
    const tbl2 = rootStream(cfb2.root, "0Table")!;
    const fib2 = parseFib(wd2, tbl2.length);
    const rt = extractDocText(wd2, parseClx(tbl2, fib2.fcClx, fib2.lcbClx), fib2.lw[3]!);
    assert.equal(rt.text, result.text, "rebuilt (uncompressed) piece round trips");
    const restored = result.ledger.restore(result.text);
    assert.equal(restored.text, docText.text);
  } finally {
    await engine.dispose();
  }
});

test("word97: no PII — unchanged strategy, container byte-exact", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const doc = buildDoc97Sample({ paragraphs: ["本案受理费由败诉方承担，利息按约定计算。"] });
    const result = await scrubDoc97Buffer(doc, engine, {});
    assert.equal(result.writeback.strategy, "unchanged");
    assert.equal(result.writeback.changesApplied, 0);
    assert.ok(bytesEqual(result.doc, doc), "container passed through byte-exact");
  } finally {
    await engine.dispose();
  }
});

test("word97: encrypted document (fEncrypted) is a named error to human review", async () => {
  const engine = createEngine({ ner: false });
  try {
    const doc = buildDoc97Sample({
      paragraphs: defaultDocParagraphs(),
      encrypted: true,
    });
    await assert.rejects(() => scrubDoc97Buffer(doc, engine, {}), /doc97_encrypted_manual_review/);
  } finally {
    await engine.dispose();
  }
});

test("word97: WordDocument-resident formatting structures refuse writeback (named)", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const doc = buildDoc97Sample({
      paragraphs: defaultDocParagraphs(),
      wordDocStructure: true,
    });
    // Extraction (识别) still works — only the writeback is refused.
    const cfb = parseCfb(doc);
    const wd = rootStream(cfb.root, "WordDocument")!;
    const tbl = rootStream(cfb.root, "0Table")!;
    const fib = parseFib(wd, tbl.length);
    const docText = extractDocText(wd, parseClx(tbl, fib.fcClx, fib.lcbClx), fib.lw[3]!);
    assert.ok(docText.text.includes(PHONE));
    await assert.rejects(
      () => scrubDoc97Buffer(doc, engine, {}),
      /doc97_worddoc_structure_present/,
    );
  } finally {
    await engine.dispose();
  }
});

test("word97: real office-produced document parses, scrubs, restores", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const bytes = readFileSync(new URL("./fixtures/legacy/office-probe.doc",import.meta.url));
    const cfb = parseCfb(bytes);
    const wd = rootStream(cfb.root, "WordDocument")!;
    assert.ok(wd, "WordDocument stream found in a real container");
    const tbl = rootStream(cfb.root, "0Table", "1Table")!;
    const fib = parseFib(wd, tbl.length);
    const docText = extractDocText(wd, parseClx(tbl, fib.fcClx, fib.lcbClx), fib.lw[3]!);
    assert.equal(
      docText.text,
      `原告张伟，联系电话${PHONE}，证件号${ID}。\r被告李四，电子邮箱${EMAIL}。\r`,
    );
    const result = await scrubDoc97Buffer(bytes, engine, {});
    assert.equal(result.writeback.strategy, "text_region_rebuild");
    assert.ok(result.text.includes("<手机号A>"));
    assert.equal(result.writeback.residualHits, 0);
    const cfb2 = parseCfb(result.doc);
    const wd2 = rootStream(cfb2.root, "WordDocument")!;
    const tbl2 = rootStream(cfb2.root, "0Table", "1Table")!;
    const fib2 = parseFib(wd2, tbl2.length);
    const rt = extractDocText(wd2, parseClx(tbl2, fib2.fcClx, fib2.lcbClx), fib2.lw[3]!);
    assert.equal(rt.text, result.text);
    const restored = result.ledger.restore(result.text);
    assert.equal(restored.text, docText.text);
  } finally {
    await engine.dispose();
  }
});
