// Ticket 46 targeted checks. Synthetic material only — never real case data.
// The panel text of a spreadsheet carries program-made locator headings
// ("【工作表 名册!A1】"). Detection never reads them (ticket 40: a writing
// does not propagate into them), but the apply-time delivery check still
// did: a two-character ledger writing that also occurs inside a heading
// ("A1") was reported 16 times as an uncovered occurrence and failed the
// privacy gate. prepareDocumentReview now hands the heading ranges to the
// review server, which joins them to the reviewed ranges for that check.
// Run: node --test test/ticket46-locator-headings.test.ts

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import ExcelJS from "exceljs";

import {
  CodeLedger,
  ReviewArchive,
  ReviewSession,
  compileCustomRules,
  createEngine,
  parseRulesStore,
  startReviewServer,
} from "../src/index.ts";
import { prepareDocumentReview } from "../src/review/document.ts";

const VAULT_NER = { available: true, modelSource: "vault", modelReleaseTag: "synthetic-t46" } as const;
// The writing "A1" is invented; the sheet's first cell address is A1 too, so
// the locator heading of every cell carries the writing.
const STORE = parseRulesStore({
  schemaVersion: "custom-rules-v1",
  revision: 0,
  rules: [{ id: "t46.slot", pattern: "A1(?=号)", label: "仓位", track: "replace", enabled: true }],
  blacklist: [],
  whitelist: [],
});

async function buildXlsx(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("名册");
  ws.addRow(["项目", "说明"]);
  ws.addRow(["仓位A1号", "备注一"]);
  ws.addRow(["数量", "备注二"]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

async function postJson(url: string, path: string, body: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lca-review": "1" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  return { ok: res.ok, data };
}

test("46-1 · a ledger writing inside a locator heading is not an uncovered occurrence", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t46-"));
  const ledger = new CodeLedger("t46-1");
  const engine = createEngine({ mode: "alias", ledger, file: "合成46.xlsx", ner: false, customRules: compileCustomRules(STORE) });
  try {
    const document = await prepareDocumentReview(await buildXlsx(), engine, ledger, "xlsx");
    const headings = document.headings ?? [];
    assert.ok(headings.length >= 6, "one heading per cell");
    let carrying = 0;
    for (const range of headings) {
      assert.ok(/^[\s\S]*【[^【】]*】\n$/.test(document.text.slice(range.start, range.end)), "the range is exactly one locator heading");
      if (document.text.slice(range.start, range.end).includes("A1")) carrying += 1;
    }
    assert.ok(carrying >= 1, "a heading carries the writing");
    const detection = { ...(await document.detect!((text, options) => engine.detectText(text, options))), ner: VAULT_NER };
    const framed = detection.spans.filter((s) => s.type === "custom").map((s) => document.text.slice(s.start, s.end));
    assert.deepEqual(framed, ["A1"], "the writing is framed in its cell only");
    const session = new ReviewSession({ text: document.text, detection, mode: "alias", ledger, archive: ReviewArchive.loadOrCreate(null, "t46-1"), file: "合成46.xlsx" });
    for (const view of session.spansView()) if (view.status === "active") session.confirm(view.index);
    // Without the heading ranges the delivery check reads the headings as content.
    const blocked = await engine.scrubText(session.text, { plan: session.buildPlan() });
    assert.equal(blocked.receipt.verify.gates.privacy, "fail");
    assert.equal(blocked.receipt.verify.residuals.ledgerSurfaceResidual, 1);
    const server = await startReviewServer({
      inputBytes: await buildXlsx(),
      renderDocument: document.render,
      nonContent: headings,
      vaultRoot: vault,
      session,
      engine,
      outPath: join(vault, "out.xlsx"),
    });
    try {
      const applied = await postJson(server.url, "/api/apply", {});
      assert.ok(applied.ok, `apply succeeds: ${JSON.stringify(applied.data)}`);
    } finally {
      await server.close();
    }
  } finally {
    await engine.dispose();
    rmSync(vault, { recursive: true, force: true });
  }
});
