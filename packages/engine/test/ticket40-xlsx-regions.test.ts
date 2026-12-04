// Ticket 40 targeted checks. Synthetic material only — never real case data.
// Spreadsheet review detection is bounded by the physical cell ranges: the
// model, the rule scan and same-writing propagation never read the locator
// headings between cells, a cell without a single letter is not sent to the
// model, and the review detection runs once (no whole-text fallback).
// Run: node --test --test-timeout=300000 test/ticket40-xlsx-regions.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";

import {
  CodeLedger,
  compileCustomRules,
  createEngine,
  parseRulesStore,
} from "../src/index.ts";
import { prepareDocumentReview } from "../src/review/document.ts";
import {
  boundaryNeighborhoodWindows,
  regionIndexAt,
} from "../src/ner/segment.ts";

const REGIONS = [
  { start: 10, end: 20 },
  { start: 40, end: 60 },
];

test("40-1 · region lookup and rescan windows never cross a field edge", () => {
  assert.equal(regionIndexAt(REGIONS, 10), 0);
  assert.equal(regionIndexAt(REGIONS, 19), 0);
  assert.equal(regionIndexAt(REGIONS, 20), -1);
  assert.equal(regionIndexAt(REGIONS, 45), 1);
  assert.equal(regionIndexAt(REGIONS, 99), -1);
  const text = "x".repeat(80);
  const windows = boundaryNeighborhoodWindows(text, 510, 120, [0, 15, 20, 40, 50, 60, 80], REGIONS);
  // boundaries at field edges or outside the fields are not rescan cuts; the
  // two interior cuts yield windows clipped to their own field
  assert.deepEqual(
    windows.map((w) => [w.start, w.end]),
    [[10, 20], [40, 60]],
  );
  // without regions the previous behavior is unchanged
  const plain = boundaryNeighborhoodWindows(text, 510, 120, [50]);
  assert.deepEqual(plain.map((w) => [w.start, w.end]), [[0, 80]]);
});

async function workbook(rows: string[][]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("名册");
  for (const row of rows) ws.addRow(row);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

function fragments(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const re = /\n\n【工作表 \d+![^\n】]*】\n/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const start = m.index + m[0].length;
    const next = text.indexOf("\n\n【", start);
    out.push({ start, end: next === -1 ? text.length : next });
  }
  return out;
}

test("40-2 · real model: one detection run, every span inside one cell, names still found", async () => {
  const input = await workbook([
    ["当事人姓名", "工作单位", "联系电话"],
    ["林晚舟", "青石网络研究所", "13812345001"],
    ["顾青岚", "海州市星桥医院", "13812345002"],
    ["沈星河", "江北区人民法院", "13812345003"],
  ]);
  const ledger = new CodeLedger("t40-2");
  const engine = createEngine({ mode: "alias", ledger, file: "合成40-2.xlsx" });
  try {
    const document = await prepareDocumentReview(input, engine, ledger, "xlsx");
    const seen: number[] = [];
    const detection = await document.detect(async (text, options) => {
      seen.push(text.length);
      assert.ok((options?.regions?.length ?? 0) > 0, "the hook passes the cell ranges");
      return engine.detectText(text, options);
    });
    assert.equal(seen.length, 1, "no whole-text fallback");
    assert.equal(detection.ner.available, true);
    const cells = fragments(document.text);
    assert.ok(cells.length >= 10);
    for (const span of detection.spans) {
      assert.ok(
        cells.some((cell) => span.start >= cell.start && span.end <= cell.end),
        `span [${span.start},${span.end}) leaves its cell`,
      );
    }
    const modelNames = detection.spans.filter((span) => span.type === "name" && span.provenance !== "ruleOverride");
    assert.ok(modelNames.length >= 2, `model names found: ${modelNames.length}`);
    // the digit cells reach the result through the deterministic rules only
    assert.equal(detection.spans.filter((span) => span.type === "phone").length, 3);
  } finally {
    await engine.dispose();
  }
});

test("40-3 · a field without a single letter is not sent to the model", async () => {
  const engine = createEngine({ mode: "alias" });
  try {
    const name = "原告林晚舟";
    const phone = "13812345001";
    const text = `【1】\n${name}\n【2】\n${phone}\n【3】\n。\n`;
    const regions = [name, phone, "。"].map((value) => {
      const start = text.indexOf(`\n${value}\n`) + 1;
      return { start, end: start + value.length };
    });
    const result = await engine.detectText(text, { regions });
    assert.equal(result.ner.available, true);
    assert.equal(result.nerMeta?.pass1.segments, 1, "only the letter-bearing field is inferred");
    assert.ok(result.spans.some((span) => text.slice(span.start, span.end) === "林晚舟"), "the name inside the letter-bearing field is still found");
  } finally {
    await engine.dispose();
  }
});

test("40-4 · rules and same-writing propagation never act on locator headings", async () => {
  const store = parseRulesStore({
    schemaVersion: "custom-rules-v1",
    revision: 0,
    rules: [{ id: "t40.sheet.word", pattern: "工作表", label: "表格用语", track: "mask", enabled: true }],
    blacklist: [],
    whitelist: [],
  });
  const ledger = new CodeLedger("t40-4");
  const engine = createEngine({ mode: "alias", ledger, ner: false, customRules: compileCustomRules(store) });
  try {
    const input = await workbook([["工作表"], ["备注"]]);
    const document = await prepareDocumentReview(input, engine, ledger, "xlsx");
    const seen: number[] = [];
    const detection = await document.detect(async (text, options) => {
      seen.push(text.length);
      return engine.detectText(text, options);
    });
    assert.equal(seen.length, 1, "a heading match does not force the whole-text fallback");
    const cells = fragments(document.text);
    assert.equal(cells.length, 2);
    const hits = detection.spans.filter((span) => document.text.slice(span.start, span.end) === "工作表");
    assert.equal(hits.length, 1, "exactly the cell occurrence, none of the locator headings");
    assert.ok(cells.some((cell) => hits[0]!.start >= cell.start && hits[0]!.end <= cell.end));
  } finally {
    await engine.dispose();
  }
});
