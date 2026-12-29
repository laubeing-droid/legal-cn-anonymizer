// Ticket 44 targeted checks. Synthetic material only — never real case data.
// The legacy .doc writer kept its own whole-text residual counter after
// ticket 38: one substring test per replaced surface over the output, so a
// homograph kept elsewhere (retained role label) refused the package as a
// phantom leftover, and the refusal named no position. The writer now uses
// the same occurrence-aware counter as the DOCX writer (ticket 38): a kept
// range or a rendering this run wrote is not a leftover; an undispositioned
// occurrence still refuses, now with its offsets mapped to the reviewed
// story. Run: node --test test/ticket44-doc-residual.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { CodeLedger, type RenderPlan } from "../src/index.ts";
import { prepareDocumentReview } from "../src/review/document.ts";
import { parseCfb, rootStream } from "../src/writeback/cfb.ts";
import { extractDocText, parseClx, parseFib } from "../src/writeback/word97.ts";

// Invented entities only. 张三 is masked as a party and kept as the 书记员.
const PARTY = "张三";
const P1 = `原告${PARTY}诉请判令被告偿还欠款。`;
const P2 = `书记员：${PARTY}`;
const NO_NER = { available: false, modelSource: "vault", modelReleaseTag: "synthetic-t44" } as const;

type Detail = { reasons: string[]; residuals: Record<string, number | boolean>; candidates: unknown[] };

// Stub span source over one story: the first writing is masked; the second is
// kept (homograph) or left undispositioned (a true leftover).
function source(ledger: CodeLedger, second: "keep" | "undispositioned") {
  return {
    ledger,
    async scrubText(text: string) {
      const first = text.indexOf(PARTY);
      const secondAt = text.indexOf(PARTY, first + PARTY.length);
      const spans: { start: number; end: number; type: string; action: "fullMask" | "keep" }[] = [
        { start: first, end: first + PARTY.length, type: "name", action: "fullMask" },
        ...(second === "keep" ? [{ start: secondAt, end: secondAt + PARTY.length, type: "name", action: "keep" as const }] : []),
      ];
      const out = text.slice(0, first) + "*".repeat(PARTY.length) + text.slice(first + PARTY.length);
      return { text: out, receipt: { mode: "alias", verify: { status: "pass" }, spans }, ledger };
    },
  };
}

async function docText(bytes: Uint8Array): Promise<string> {
  const cfb = parseCfb(bytes);
  const wd = rootStream(cfb.root, "WordDocument")!;
  const tbl = rootStream(cfb.root, "0Table")!;
  const fib = parseFib(wd, tbl.length);
  return extractDocText(wd, parseClx(tbl, fib.fcClx, fib.lcbClx), fib.lw[3]!).text;
}

test("44-1 · a kept homograph no longer refuses the legacy .doc export", async () => {
  const { buildDoc97Sample } = await import("../tools/legacy-samples.ts");
  const ledger = new CodeLedger("t44-1");
  const doc = buildDoc97Sample({ paragraphs: [P1, P2] });
  const document = await prepareDocumentReview(doc, source(ledger, "keep"), ledger, "doc");
  const rendered = await document.render({ spans: [], ner: NO_NER } as RenderPlan);
  const writeback = rendered.writeback as { strategy: string; residualHits: number; changesApplied: number };
  assert.equal(writeback.strategy, "text_region_rebuild");
  assert.equal(writeback.changesApplied, 1);
  assert.equal(writeback.residualHits, 0);
  const out = await docText(rendered.bytes);
  assert.ok(out.includes(P2), "the kept occurrence stays");
  assert.ok(!out.includes(`原告${PARTY}`), "the masked occurrence is gone");
});

test("44-2 · a true leftover still refuses, with its offsets mapped to the reviewed story", async () => {
  const { buildDoc97Sample } = await import("../tools/legacy-samples.ts");
  const ledger = new CodeLedger("t44-2");
  const doc = buildDoc97Sample({ paragraphs: [P1, P2] });
  const document = await prepareDocumentReview(doc, source(ledger, "undispositioned"), ledger, "doc");
  const detail = await document.render({ spans: [], ner: NO_NER } as RenderPlan).then(
    () => null,
    (error: Error & { detail?: Detail }) =>
      error.message === "review_document_writeback_failed" ? error.detail ?? null : (assert.fail(`unexpected code ${error.message}`), null),
  );
  assert.ok(detail, "the refusal carries structured detail");
  assert.ok(detail!.reasons.includes("writeback_residual_hits"), "reason names the failed channel");
  assert.equal(detail!.residuals.residualHits, 1);
  assert.equal(detail!.residuals.fragmentsWritten, detail!.residuals.fragmentsExpected, "frame bookkeeping rides along");
  const at = document.text.indexOf(P2) + P2.indexOf(PARTY);
  assert.deepEqual(detail!.candidates, [{ start: at, end: at + PARTY.length }], "the leftover's panel offsets, nothing invented");
  assert.ok(!JSON.stringify(detail).includes(PARTY), "明细不含任何原文");
});
