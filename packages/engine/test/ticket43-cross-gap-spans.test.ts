// Ticket 43 targeted checks. Synthetic material only — never real case data.
// A detected frame that straddled a line/tab gap used to reach the writers
// whole. No DOCX text node covers a paragraph break or a tab, so the in-place
// writer threw docx_apply_crosses_gap, the writer rebuilt the document and
// the review path refused the rebuild (writeback_strategy_fallback — no way
// out for the reviewer). A text output would also lose the break. Detection
// now splits a replaced/masked frame at the gap: the break stays where it
// was and each piece keeps the frame's evidence and role.
// Run: node --test test/ticket43-cross-gap-spans.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import JSZip from "jszip";

import {
  CodeLedger,
  ReviewArchive,
  ReviewSession,
  compileCustomRules,
  createEngine,
  parseRulesStore,
} from "../src/index.ts";
import { prepareDocumentReview } from "../src/review/document.ts";
import { extractDocxText } from "../src/writeback/docx.ts";

// Invented entities only. A writing broken by a paragraph break is one frame
// to the detector (continuation stitch / cross-line rule); 林川 and 舟 are
// rules-invisible on their own with ner:false.
const LINE_1 = `原告林川`;
const LINE_2 = `舟诉请判令被告偿还欠款。`;
const TEXT = `${LINE_1}\n${LINE_2}`;
const STORE = parseRulesStore({
  schemaVersion: "custom-rules-v1",
  revision: 0,
  rules: [{ id: "t43.cross.line", pattern: "林川\\n舟", label: "当事人", track: "replace", enabled: true }],
  blacklist: [],
  whitelist: [],
});

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

async function buildDocx(paragraphs: readonly string[]): Promise<Uint8Array> {
  const body = paragraphs.map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join("");
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W_NS}><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: "uint8array" });
}

test("43-1 · detection splits a replaced or masked frame at the gap", async () => {
  const rule = (track: "replace" | "mask") => parseRulesStore({
    schemaVersion: "custom-rules-v1",
    revision: 0,
    rules: [{ id: "t43.cross", pattern: "林川[\\n\\t]舟", label: "当事人", track, enabled: true }],
    blacklist: [],
    whitelist: [],
  });
  for (const [text, track, expected] of [
    [`原告林川\n舟诉请判令被告偿还欠款。`, "replace", ["林川", "舟"]],
    [`当事人林川\t舟与被告。`, "mask", ["林川", "舟"]],
  ] as const) {
    const engine = createEngine({ mode: "alias", ledger: new CodeLedger("t43-1"), ner: false, customRules: compileCustomRules(rule(track)) });
    try {
      const detection = await engine.detectText(text);
      const custom = detection.spans.filter((s) => s.type === "custom");
      assert.deepEqual(custom.map((s) => text.slice(s.start, s.end)), expected, `${track} frame over ${JSON.stringify(text)}`);
    } finally {
      await engine.dispose();
    }
  }
});

test("43-2 · docx export keeps the paragraph break and stays in place", async () => {
  const input = await buildDocx([LINE_1, LINE_2]);
  const ledger = new CodeLedger("t43-2");
  const engine = createEngine({ mode: "alias", ledger, file: "合成43.docx", ner: false, customRules: compileCustomRules(STORE) });
  try {
    const document = await prepareDocumentReview(input, engine, ledger, "docx");
    assert.ok(document.text.includes("林川\n舟"), "the panel text carries the break inside the frame");
    const detection = await engine.detectText(document.text);
    const session = new ReviewSession({ text: document.text, detection, mode: "alias", ledger, archive: ReviewArchive.loadOrCreate(null, "t43-2"), file: "合成43.docx" });
    const snap = session.snapshot();
    const framed = snap.spans.filter((s) => s.type === "custom");
    for (const s of snap.spans.filter((x) => x.status === "active")) session.confirm(s.index);
    // Before the fix this render was refused: review_document_writeback_failed
    // with the writeback_strategy_fallback reason and no candidate.
    const rendered = await document.render(session.buildPlan());
    assert.deepEqual(framed.map((s) => document.text.slice(s.start, s.end)), ["林川", "舟"]);
    const receipt = rendered.writeback as { strategy: string; structure?: { before: { p: number }; after: { p: number } }; residualHits?: number };
    assert.equal(receipt.strategy, "in_place");
    assert.equal(receipt.residualHits, 0);
    assert.equal(receipt.structure?.after.p, receipt.structure?.before.p);
    const zip = await JSZip.loadAsync(rendered.bytes);
    const out = extractDocxText(await zip.file("word/document.xml")!.async("string")).text;
    assert.ok(out.includes("\n"), "the paragraph break survives");
    assert.ok(!out.includes("林川") && !out.includes("舟诉"), "both pieces are replaced");
    assert.equal(ledger.codeEntryCount, 1);
    assert.equal(ledger.entriesView()[0]!.surface, "林川\n舟");
    const original = await JSZip.loadAsync(input);
    assert.equal(ledger.restore(out).text, extractDocxText(await original.file("word/document.xml")!.async("string")).text);
  } finally {
    await engine.dispose();
  }
});

test("43-3 · the plain text render keeps the break and replaces both pieces", async () => {
  const engine = createEngine({ mode: "alias", ledger: new CodeLedger("t43-3"), ner: false, customRules: compileCustomRules(STORE) });
  try {
    const result = await engine.scrubText(TEXT);
    assert.ok(result.text.includes("\n"), "the line break survives");
    assert.ok(!result.text.includes("林川") && !result.text.includes("舟"), "both pieces are replaced");
    assert.equal(result.receipt.verify.status, "pass");
  } finally {
    await engine.dispose();
  }
});
