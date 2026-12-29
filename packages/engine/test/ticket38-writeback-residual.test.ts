// Ticket 38 targeted checks. Synthetic material only — never real case data.
// The native writeback self-check used to count a replaced surface with a
// plain whole-text substring test, so a homograph kept elsewhere (retained
// role label: 书记员 keeps) blocked the export as a phantom residual with a
// bare, detail-free code. Covers: the range-mapped residual counter (kept /
// this-run rendering exemption BY RANGE, undispositioned occurrences still
// counted with their mapped offsets, receipt/output drift stays counted and
// position-free — a bad scrub receipt can never grade itself clean), the
// docx export that used to false-block, the unchanged upstream leak gate,
// and the structured surface-free refusal detail with actionable candidates.
// Run: node --test test/ticket38-writeback-residual.test.ts

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import JSZip from "jszip";

import {
  CodeLedger,
  ReviewArchive,
  ReviewSession,
  createEngine,
  startReviewServer,
} from "../src/index.ts";
import type { DetectResult, DetectedSpan, RenderPlan } from "../src/index.ts";
import { prepareDocumentReview } from "../src/review/document.ts";
import { cleanDocumentXml, extractDocxText, scrubDocxBuffer } from "../src/writeback/docx.ts";
import { countSurfaceResiduals, outputEditsFromSpans } from "../src/writeback/text.ts";

// Invented entities only. 张三 is deliberately rules-invisible as a party
// (no structural rule masks a plain name with ner:false) while the
// 书记员： prefix books the rule keep (court.actor.label).
const PARTY = "张三";
const P1 = `原告${PARTY}诉请判令被告偿还欠款。`;
const P2 = `书记员：${PARTY}`;

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function docxXml(paragraphs: readonly string[]): string {
  const body = paragraphs
    .map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W_NS}><w:body>${body}</w:body></w:document>`;
}

async function buildDocx(paragraphs: readonly string[]): Promise<Uint8Array> {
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
  zip.file("word/document.xml", docxXml(paragraphs));
  return zip.generateAsync({ type: "uint8array" });
}

function handSpan(text: string, at: number, track: "replace" | "keep"): DetectedSpan {
  return {
    start: at,
    end: at + PARTY.length,
    type: "name",
    track,
    provenance: "modelConfirmed",
    codeLabel: "姓名",
    role: track === "replace" ? "原告" : null,
  };
}

// Receipt-span shape for the pure counter (action-bearing, like WritebackSpan).
function receiptSpan(text: string, at: number, action: "fullMask" | "keep") {
  return { start: at, end: at + PARTY.length, type: "name", action };
}

const NO_NER = { available: false, modelSource: "vault", modelReleaseTag: "synthetic-t38" } as const;
const SYNTHETIC_NER = { available: true, modelSource: "vault", modelReleaseTag: "synthetic-t38" } as const;

// ── helper: range-mapped residual counting ──────────────────────────────────

test("38- helper · kept homograph exempt by range, undispositioned occurrence counted with its offsets", () => {
  const text = `原告${PARTY}到庭。${P2}记录。`;
  const edits = outputEditsFromSpans(text, [
    receiptSpan(text, 2, "fullMask"), // masked party occurrence
    receiptSpan(text, text.indexOf(P2) + 4, "keep"), // retained role label
  ]);
  // deterministic re-render: apply the very replacements the edits claim
  let output = "";
  let cursor = 0;
  for (const edit of edits) {
    output += text.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  output += text.slice(cursor);
  assert.deepEqual(
    countSurfaceResiduals(text, edits, output),
    { hits: 0, ranges: [] },
    "kept homograph (retained role label) is a dispositioned fact, not a residual",
  );

  // the same surface undispositioned elsewhere still counts — one hit per
  // replaced surface carrying a leftover occurrence, plus its mapped offsets
  const leakText = `${PARTY}在此。${PARTY}彼处。`;
  const leakEdits = outputEditsFromSpans(leakText, [receiptSpan(leakText, 0, "fullMask")]);
  let leakOutput = "";
  let leakCursor = 0;
  for (const edit of leakEdits) {
    leakOutput += leakText.slice(leakCursor, edit.start) + edit.replacement;
    leakCursor = edit.end;
  }
  leakOutput += leakText.slice(leakCursor);
  const leak = countSurfaceResiduals(leakText, leakEdits, leakOutput);
  assert.equal(leak.hits, 1, "真漏仍计");
  const leftover = leakText.indexOf(PARTY, 3);
  assert.deepEqual([...leak.ranges], [{ start: leftover, end: leftover + PARTY.length }], "残留映射回复核原文坐标");
});

test("38- helper · receipt/output drift voids the map: claimed-but-unwritten replacement counts", () => {
  // A bad scrub receipt claims action=code wrote 甲, but the writer emitted
  // the original surface. Full-render verification must void the exemption.
  const text = `${PARTY}在场。`;
  const edits = [{ start: 0, end: 2, replacement: "<甲>", keep: false }];
  assert.deepEqual(
    countSurfaceResiduals(text, edits, `${PARTY}在场。`),
    { hits: 1, ranges: [] },
    "坏回执不得自评通过；漂移不发明位置",
  );
  assert.deepEqual(countSurfaceResiduals(text, edits, "<甲>在场。"), { hits: 0, ranges: [] }, "写出的确为声称的码则不计");
  // a keep range whose output drifted voids the map → conservative count
  const driftInput = `${PARTY}乙。${PARTY}丙。`;
  const driftEdits = [
    { start: 0, end: 2, replacement: PARTY, keep: true },
    { start: 4, end: 6, replacement: "**", keep: false },
  ];
  assert.equal(
    countSurfaceResiduals(driftInput, driftEdits, `某某乙。${PARTY}丙。`).hits,
    1,
    "keep 面输出漂移 → 映射作废，保守计漏",
  );
  // an occurrence straddling a replaced range boundary is never exempted
  assert.equal(
    countSurfaceResiduals("甲乙丙丁", [{ start: 0, end: 1, replacement: "X", keep: false }], "X乙丙丁", ["乙丙"]).hits,
    1,
    "跨 range 边界的 occurrence 仍计",
  );
});

// ── docx: the export that used to false-block ───────────────────────────────

test("38- docx · masked party + rule-kept 书记员 homograph exports in place, structure unchanged", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t38-"));
  try {
    const ledger = CodeLedger.loadOrCreate(join(vault, "ledger.json"), "t38-docx");
    const archive = ReviewArchive.loadOrCreate(null, "t38-docx");
    const engine = createEngine({ mode: "alias", ledger, ner: false });
    const docx = await buildDocx([P1, P2]);
    const document = await prepareDocumentReview(docx, engine, ledger, "docx");
    const detection: DetectResult = await engine.detectText(document.text);
    // frame the party occurrence the rules layer leaves unframed
    detection.spans.push(handSpan(document.text, document.text.indexOf(PARTY), "replace"));
    const session = new ReviewSession({ text: document.text, detection, mode: "alias", ledger, archive });
    for (const view of session.spansView()) {
      if (view.status === "active") session.confirm(view.index);
    }
    const rendered = await document.render(session.buildPlan());
    assert.equal(rendered.writeback.strategy, "in_place");
    assert.equal(rendered.writeback.residualHits, 0, "kept homograph is not a residual");
    assert.deepEqual(rendered.writeback.structure.before, rendered.writeback.structure.after, "结构不变");

    const outZip = await JSZip.loadAsync(rendered.bytes);
    const parts: string[] = [];
    outZip.forEach((_path, entry) => {
      if (!entry.dir) parts.push(entry.async("string"));
    });
    const allText = (await Promise.all(parts)).join("\n");
    assert.ok(allText.includes(P2), "the retained role-label occurrence stays by disposition");
    assert.ok(!allText.includes(`${P1.slice(0, 2)}${PARTY}`), "the party occurrence is replaced");
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// Writer-level coexistence: a real header-row replacement (checksum-invalid
// id under a 身份证号 column — header semantics mask over the candidate) and
// a kept homograph in the body share ONE merged edit map; the kept occurrence
// is exempt by range, the header surface by its own replacement, and nothing
// else leaks. This locks the dual-channel false positive (票38 review note).
test("38- docx-writer · header replacement and kept homograph coexist, zero residuals", async () => {
  const BAD_ID = "110105199003074211"; // invented; checksum deliberately invalid
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W_NS}><w:body>` +
    `<w:p><w:r><w:t>${P1}</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>${P2}</w:t></w:r></w:p>` +
    `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>身份证号</w:t></w:r></w:p></w:tc></w:tr>` +
    `<w:tr><w:tc><w:p><w:r><w:t>${BAD_ID}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
    `</w:body></w:document>`;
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
  zip.file("word/document.xml", xml);
  const docx = await zip.generateAsync({ type: "uint8array" });
  const ledger = new CodeLedger("t38-header");
  // Fixed receipt spans: mask the party occurrence, keep the 书记员 one.
  const source = {
    async scrubText(text: string, options?: { ledger?: CodeLedger }) {
      void options;
      const first = text.indexOf(PARTY);
      const kept = text.indexOf(P2) + 4;
      return {
        text: `${text.slice(0, first)}${"*".repeat(PARTY.length)}${text.slice(first + PARTY.length)}`,
        receipt: {
          mode: "alias",
          verify: { status: "pass" },
          spans: [
            { start: first, end: first + PARTY.length, type: "name", action: "fullMask" as const },
            { start: kept, end: kept + PARTY.length, type: "name", action: "keep" as const },
          ],
        },
        ledger,
      };
    },
  };
  const result = await scrubDocxBuffer(docx, source, {});
  assert.equal(result.writeback.strategy, "in_place");
  assert.equal(result.writeback.headerHits, 1, "the header semantic masked the candidate id");
  assert.equal(result.writeback.residualHits, 0, "kept homograph exempt; header surface exempt by its own replacement");
  assert.deepEqual(result.writeback.structure.before, result.writeback.structure.after, "结构不变");
  const extract = extractDocxText(cleanDocumentXml(xml).xml);
  const keepAt = extract.text.indexOf(P2) + 4;
  assert.equal(result.writeback.residualRanges, undefined, "零残留时不带候选位置");
  assert.ok(extract.text.slice(keepAt, keepAt + PARTY.length) === PARTY, "fixture sanity: the kept occurrence");
});

test("38- docx · an undispositioned leftover occurrence is still blocked upstream (gate unchanged)", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t38-"));
  try {
    const ledger = CodeLedger.loadOrCreate(join(vault, "ledger.json"), "t38-leak");
    const archive = ReviewArchive.loadOrCreate(null, "t38-leak");
    const engine = createEngine({ mode: "alias", ledger, ner: false });
    // third paragraph occurrence: framed by nobody, dispositioned by nobody
    const docx = await buildDocx([P1, P2, `旁听席有${PARTY}。`]);
    const document = await prepareDocumentReview(docx, engine, ledger, "docx");
    const detection: DetectResult = await engine.detectText(document.text);
    detection.spans.push(handSpan(document.text, document.text.indexOf(PARTY), "replace"));
    const session = new ReviewSession({ text: document.text, detection, mode: "alias", ledger, archive });
    for (const view of session.spansView()) {
      if (view.status === "active") session.confirm(view.index);
    }
    await assert.rejects(
      () => document.render(session.buildPlan()),
      (error: Error) => error.message === "review_document_part_verification_failed",
      "真漏仍在 fragment verify 被拦（门未弱化）",
    );
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── the structured, surface-free refusal detail ─────────────────────────────

// The self-passed receipt negative: a scrub source claims verify pass while
// leaving one occurrence undispositioned — the writer's own honesty channel
// must still refuse AND name where the leftover sits (识别器不得自评通过).
test("38- docx · self-passed receipt refused with mapped panel candidates", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t38-"));
  try {
    const ledger = new CodeLedger("t38-collude");
    const docx = await buildDocx([P1, P2]);
    // Colluding recognizer: claims verify pass, masks only the first
    // occurrence, leaves the second undispositioned.
    const engineStub = {
      async scrubText(text: string) {
        const first = text.indexOf(PARTY);
        return {
          text: `${text.slice(0, first)}${"*".repeat(PARTY.length)}${text.slice(first + PARTY.length)}`,
          receipt: {
            mode: "alias",
            verify: { status: "pass" },
            spans: [{ start: first, end: first + PARTY.length, type: "name", action: "fullMask" }],
          },
          ledger,
        };
      },
    };
    const document = await prepareDocumentReview(docx, engineStub, ledger, "docx");
    const detail = await document.render({ spans: [], ner: NO_NER } as RenderPlan).then(
      () => null,
      (error: Error & { detail?: { reasons: string[]; residuals: Record<string, number | boolean>; candidates: { start: number; end: number }[] } }) =>
        error.message === "review_document_writeback_failed" ? error.detail ?? null : (assert.fail(`unexpected code ${error.message}`), null),
    );
    assert.ok(detail, "the refusal carries structured detail");
    assert.ok(detail!.reasons.includes("writeback_residual_hits"), "reason names the failed channel");
    assert.equal(detail!.residuals.residualHits, 1);
    assert.equal(detail!.candidates.length, 1, "one jump-able leftover candidate");
    const at = document.text.indexOf(P2);
    const candidate = detail!.candidates[0]!;
    assert.equal(candidate.start, at + P2.indexOf(PARTY), "candidate points at the leftover in the reviewed panel text");
    assert.equal(candidate.end, candidate.start + PARTY.length);
    assert.ok(!JSON.stringify(detail).includes(PARTY), "明细不含任何原文");
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// 票38 detail, revised by 票44: the legacy .doc writer now counts leftovers per
// occurrence and maps them to the reviewed story, so this pins a TRUE leftover
// (a second occurrence nobody dispositioned) — the structured detail and the
// mapped offsets, never a surface. The kept-homograph export is pinned by
// ticket44-doc-residual.test.ts.
test("38- detail · a writeback refusal carries reason enum + counts, never a surface", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t38-"));
  try {
    const ledger = new CodeLedger("t38-detail");
    const engine = createEngine({ mode: "alias", ledger, ner: false });
    const doc97Builder = await import("../tools/legacy-samples.ts");
    const doc = doc97Builder.buildDoc97Sample({
      paragraphs: [`原告${PARTY}诉请判令被告偿还欠款。`, P2],
    });
    // Stub span source: mask the first occurrence, leave the second
    // undispositioned (a true leftover; the writer's counter refuses).
    const first = 2;
    const source = {
      async scrubText(text: string, options?: { ledger?: CodeLedger }) {
        void options;
        const first = text.indexOf(PARTY);
        return {
          text: `${text.slice(0, first)}${"*".repeat(PARTY.length)}${text.slice(first + PARTY.length)}`,
          receipt: {
            mode: "alias",
            verify: { status: "pass" },
            spans: [
              { start: first, end: first + PARTY.length, type: "name", action: "fullMask" as const },
            ],
          },
          ledger,
        };
      },
    };
    const document = await prepareDocumentReview(doc, source, ledger, "doc");
    const detail = await document.render({ spans: [], ner: NO_NER } as RenderPlan).then(
      () => null,
      (error: Error & { detail?: { reasons: string[]; residuals: Record<string, number | boolean>; candidates: unknown[] } }) =>
        error.message === "review_document_writeback_failed" ? error.detail ?? null : (assert.fail(`unexpected code ${error.message}`), null),
    );
    assert.ok(detail, "the refusal carries structured detail");
    assert.ok(detail!.reasons.includes("writeback_residual_hits"), "reason names the failed channel");
    assert.equal(detail!.residuals.residualHits, 1);
    assert.equal(detail!.residuals.fragmentsWritten, detail!.residuals.fragmentsExpected, "frame bookkeeping rides along");
    const leftover = document.text.indexOf(P2) + P2.indexOf(PARTY);
    assert.deepEqual(detail!.candidates, [{ start: leftover, end: leftover + PARTY.length }], "a mapped channel gives the leftover's offsets");
    assert.ok(!JSON.stringify(detail).includes(PARTY), "明细不含任何原文");
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── HTTP: the review server serializes the detail, surfaces never leave ─────

async function postJson(url: string, path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lca-review": "1" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  return { status: res.status, data };
}

test("38- http · writeback refusal serializes {error, reasons, residuals, candidates} with no surface", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t38-"));
  const ledger = CodeLedger.loadOrCreate(join(vault, "ledger.json"), "t38-http");
  const archive = ReviewArchive.loadOrCreate(null, "t38-http");
  const engine = createEngine({ mode: "alias", ledger, ner: false });
  try {
    // hand-built detection with a vault-sourced NER receipt (the delivery
    // gate refuses a ner_disabled plan — mirrors the existing t30 fixtures)
    const detection: DetectResult = {
      spans: [handSpan(P1, P1.indexOf(PARTY), "replace")],
      ner: SYNTHETIC_NER,
    };
    const session = new ReviewSession({ text: P1, detection, mode: "alias", ledger, archive });
    for (const view of session.spansView()) {
      if (view.status === "active") session.confirm(view.index);
    }
    const refusal = new Error("review_document_writeback_failed") as Error & { detail?: unknown };
    refusal.detail = {
      reasons: ["writeback_residual_hits"],
      gates: {},
      residuals: { residualHits: 1, fragmentsWritten: 1, fragmentsExpected: 1 },
      candidates: [{ start: P1.indexOf(PARTY, 3), end: P1.indexOf(PARTY, 3) + PARTY.length }],
    };
    const server = await startReviewServer({
      session,
      engine,
      outPath: join(vault, "out.txt"),
      vaultRoot: vault,
      renderDocument: async () => {
        throw refusal;
      },
    });
    try {
      const blocked = await postJson(server.url, "/api/apply", {});
      assert.equal(blocked.status, 422);
      assert.equal(blocked.data.error, "review_document_writeback_failed");
      assert.deepEqual(blocked.data.reasons, ["writeback_residual_hits"]);
      assert.equal((blocked.data.residuals as Record<string, number>).residualHits, 1);
      const candidates = blocked.data.candidates as { start: number; end: number }[];
      assert.equal(candidates.length, 1, "one jump-able candidate rides the refusal");
      assert.equal(candidates[0]!.start, P1.indexOf(PARTY, 3), "candidate range is the leftover position in the reviewed original");
      assert.ok(Number.isInteger(candidates[0]!.start) && Number.isInteger(candidates[0]!.end), "focusRange-usable offsets");
      assert.ok(!JSON.stringify(blocked.data).includes(PARTY), "错误体不含任何原文");

      // back-compat: a bare refusal still surfaces the stable code only
      const detection2: DetectResult = {
        spans: [handSpan(P1, P1.indexOf(PARTY), "replace")],
        ner: SYNTHETIC_NER,
      };
      const session2 = new ReviewSession({ text: P1, detection: detection2, mode: "alias", ledger, archive });
      for (const view of session2.spansView()) {
        if (view.status === "active") session2.confirm(view.index);
      }
      const server2 = await startReviewServer({
        session: session2,
        engine,
        outPath: join(vault, "out2.txt"),
        vaultRoot: vault,
        renderDocument: async () => {
          throw new Error("review_document_writeback_failed");
        },
      });
      try {
        const bare = await postJson(server2.url, "/api/apply", {});
        assert.equal(bare.status, 422);
        assert.deepEqual(Object.keys(bare.data), ["error"], "无 detail 时响应体仅具名码");
        assert.equal(bare.data.error, "review_document_writeback_failed");
      } finally {
        server2.close();
      }
    } finally {
      server.close();
    }
  } finally {
    await engine.dispose();
    rmSync(vault, { recursive: true, force: true });
  }
});
