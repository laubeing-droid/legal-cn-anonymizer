// Ticket 33 targeted checks. Synthetic material only — never real case data.
// Covers the 改法 clause by clause: review-mode same-text cells share ONE
// detection run (去重缓存), every cell keeps its own boxes mapped back to
// its own locator (每格的框各自映射回各自定位), per-cell disposition stays
// available (occurrenceReview semantics), and the reviewed plan still
// renders through the native writer. Detection here is rules-only
// (ner:false) so the run is deterministic; the model-side batch-variance
// note is recorded on the construction ticket, not re-derived here.
// Run: node --test test/ticket33-xlsx-dedupe.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";

import {
  CodeLedger,
  ReviewArchive,
  ReviewSession,
  compileCustomRules,
  createEngine,
  parseRulesStore,
} from "../src/index.ts";
import { prepareDocumentReview } from "../src/review/document.ts";

// Invented entities only. The id number carries a valid GB11643 check digit
// so the canon rule hits it directly (checksum candidates would be a
// different, NER-independent class).
function idWithChecksum(seed17: string): string {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const map = "10X98765432";
  let sum = 0;
  for (let i = 0; i < 17; i += 1) sum += Number(seed17[i]) * weights[i]!;
  return seed17 + map[sum % 11]!;
}

const IDS = [idWithChecksum("32010219650203001"), idWithChecksum("33010619850412002"), idWithChecksum("44030519750623003")];
const PHONES = ["13812345001", "13812345002", "13812345003"];
const MAILS = ["zhang.san@example.com", "li.si@example.com", "wang.wu@example.com"];
// Each distinct row repeats as one exceljs row; 25 duplicates of 3 distinct
// rows = 75 data rows, 225 entity cells.
const DUPLICATES = 25;

async function buildFixtureXlsx(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("名册");
  ws.addRow(["身份证号", "联系电话", "电子邮件"]);
  for (let r = 0; r < DUPLICATES; r += 1) {
    for (let i = 0; i < 3; i += 1) ws.addRow([IDS[i], PHONES[i], MAILS[i]]);
  }
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

interface Fragment { heading: string; start: number; end: number; text: string }

/** Cell fragments of a panel text: 【工作表 N!<addr>】 headings and their value runs. */
function cellFragments(text: string): Fragment[] {
  const out: Fragment[] = [];
  const re = /\n\n【工作表 \d+![^\n】]*】\n/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const start = m.index + m[0].length;
    const next = text.indexOf("\n\n【", start);
    out.push({ heading: m[0], start, end: next === -1 ? text.length : next, text: text.slice(start, next === -1 ? text.length : next) });
  }
  return out;
}

test("33-1 · same-text cells share one detection run; every cell keeps its own boxes", async () => {
  const input = await buildFixtureXlsx();
  const ledger = new CodeLedger("t33-1");
  const engine = createEngine({ mode: "alias", ledger, file: "合成33-1.xlsx", ner: false });
  try {
    const document = await prepareDocumentReview(input, engine, ledger, "xlsx");
    assert.equal(typeof document.detect, "function", "xlsx review exposes the shared-detection hook");

    const seenInputs: number[] = [];
    const detection = await document.detect(async (text) => {
      seenInputs.push(text.length);
      return engine.detectText(text);
    });

    // 共享一次检测: exactly ONE engine detection, over the deduplicated
    // text — never the full panel text.
    assert.equal(seenInputs.length, 1, `one shared detection run, saw ${seenInputs.length}`);
    const panelText = document.text;
    assert.ok(seenInputs[0]! < panelText.length, "detection input is deduplicated below the panel text");

    const fragments = cellFragments(panelText);
    // 75 data rows × 3 entity columns; the header row's cells are separate
    // fragments without entities.
    const dataFragments = fragments.filter((f) => IDS.includes(f.text) || PHONES.includes(f.text) || MAILS.includes(f.text));
    assert.equal(dataFragments.length, DUPLICATES * 9, `every entity cell is its own fragment, saw ${dataFragments.length}`);

    // 每格的框齐全: under deterministic rules detection every entity cell
    // has boxes, mapped inside its own fragment.
    let boxed = 0;
    for (const fragment of dataFragments) {
      const inFragment = detection.spans.filter((s) => s.start >= fragment.start && s.end <= fragment.end);
      if (inFragment.length > 0) boxed += 1;
      for (const span of inFragment) {
        assert.ok(panelText.slice(span.start, span.end).length > 0, "no empty surfaces");
      }
    }
    assert.equal(boxed, dataFragments.length, `every entity cell boxed (${boxed}/${dataFragments.length})`);

    // No box may cross a fragment boundary — the render pass maps per cell.
    for (const span of detection.spans) {
      const inside = fragments.some((f) => span.start >= f.start && span.end <= f.end);
      assert.ok(inside, `span ${span.start}:${span.end} stays inside one fragment`);
    }

    // Same-text cells carry identical relative boxes (shared result,
    // per-cell offsets).
    const byText = new Map<string, string[][]>();
    for (const fragment of dataFragments) {
      const rel = detection.spans
        .filter((s) => s.start >= fragment.start && s.end <= fragment.end)
        .map((s) => [s.start - fragment.start, s.end - fragment.start, s.type])
        .sort((a, b) => a[0] - b[0]);
      const list = byText.get(fragment.text) ?? [];
      list.push(rel.map((x) => JSON.stringify(x)));
      byText.set(fragment.text, list);
    }
    for (const [text, lists] of byText) {
      const first = JSON.stringify(lists[0]);
      for (const rel of lists) {
        assert.equal(JSON.stringify(rel), first, `identical relative boxes for ${text.slice(0, 4)}… in every duplicate cell`);
      }
      assert.equal(lists.length, DUPLICATES, "three distinct values per column family, 25 duplicates each");
    }
  } finally {
    await engine.dispose();
  }
});

test("33-2 · reviewed plan renders every duplicate cell through the native writer", async () => {
  const input = await buildFixtureXlsx();
  const ledger = new CodeLedger("t33-2");
  const archive = ReviewArchive.loadOrCreate(null, "t33-2");
  const engine = createEngine({ mode: "alias", ledger, file: "合成33-2.xlsx", ner: false });
  try {
    const document = await prepareDocumentReview(input, engine, ledger, "xlsx");
    const detection = await document.detect!((text) => engine.detectText(text));
    const session = new ReviewSession({ text: document.text, detection, mode: "alias", ledger, archive, file: "合成33-2.xlsx" });
    for (const view of session.spansView()) session.confirm(view.index);
    const plan = session.buildPlan();
    const rendered = await document.render(plan);
    const receipt = rendered.writeback as { strategy: string; structurePreserved: boolean; cellsChanged: number };
    assert.equal(receipt.strategy, "excel_model");
    assert.equal(receipt.structurePreserved, true);
    // Every entity cell (225) changed; each keeps its own writeback entry.
    assert.equal(receipt.cellsChanged, DUPLICATES * 9, `cellsChanged=${receipt.cellsChanged}`);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(rendered.bytes as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet("名册")!;
    ws.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const value = typeof cell.value === "string" ? cell.value : String(cell.value ?? "");
        for (const surface of [...IDS, ...PHONES, ...MAILS]) {
          assert.ok(!value.includes(surface), `raw surface ${surface} absent from every cell`);
        }
      });
    });
  } finally {
    await engine.dispose();
  }
});

test("33-3 · per-cell disposition survives the shared detection (occurrenceReview semantics)", async () => {
  const input = await buildFixtureXlsx();
  const ledger = new CodeLedger("t33-3");
  const archive = ReviewArchive.loadOrCreate(null, "t33-3");
  const engine = createEngine({ mode: "alias", ledger, file: "合成33-3.xlsx", ner: false });
  try {
    const document = await prepareDocumentReview(input, engine, ledger, "xlsx");
    const detection = await document.detect!((text) => engine.detectText(text));
    const session = new ReviewSession({ text: document.text, detection, mode: "alias", ledger, archive, file: "合成33-3.xlsx" });

    // Two duplicate cells share the value of IDS[0] but hold independent
    // boxes at their own offsets.
    const sameSurface = session.spansView().filter((v) => v.surface === IDS[0]);
    assert.ok(sameSurface.length >= DUPLICATES, `every duplicate id cell has its own box (${sameSurface.length})`);
    const dropped = sameSurface[0]!;
    const kept = sameSurface[1]!;
    assert.notEqual(dropped.start, kept.start, "the two boxes sit at different offsets");
    session.drop(dropped.index);
    session.confirm(kept.index);
    const plan = session.buildPlan();
    assert.ok(plan.spans.some((s) => s.start === kept.start && s.end === kept.end), "the confirmed cell's box renders");
    assert.ok(!plan.spans.some((s) => s.start === dropped.start && s.end === dropped.end), "the dropped cell's box does not render");
  } finally {
    await engine.dispose();
  }
});

test("33-4 · a span without stable dedup geometry falls back to the full-text detection", async () => {
  const input = await buildFixtureXlsx();
  const ledger = new CodeLedger("t33-4");
  const store = parseRulesStore({
    schemaVersion: "custom-rules-v1",
    revision: 0,
    rules: [{ id: "t33.heading.bridge", pattern: "名称】\\n名册", label: "heading bridge", track: "mask", enabled: true }],
    blacklist: [],
    whitelist: [],
  });
  const engine = createEngine({ mode: "alias", ledger, file: "合成33-4.xlsx", ner: false, customRules: compileCustomRules(store) });
  try {
    const document = await prepareDocumentReview(input, engine, ledger, "xlsx");
    const seenInputs: number[] = [];
    const detection = await document.detect!(async (text) => {
      seenInputs.push(text.length);
      return engine.detectText(text);
    });
    // The bridge rule's span crosses the sheet-name heading into the value —
    // no stable per-cell geometry — so detection reran on the full text.
    assert.equal(seenInputs.length, 2, "fallback reran detection on the full panel text");
    assert.equal(seenInputs[1], document.text.length);
    assert.ok(detection.spans.length > 0, "the full-text result carries spans");
    const panelText = document.text;
    // 票43: a replaced range never contains a line break, so the cross-boundary
    // candidate survives as its two pieces around the heading's newline.
    const surfaces = detection.spans.map((s) => panelText.slice(s.start, s.end));
    const head = detection.spans.find((s, i) => surfaces[i] === "名称】" && panelText[s.end] === "\n");
    const tail = head === undefined ? undefined : detection.spans.find((s) => s.start === head.end + 1 && panelText.slice(s.start, s.end) === "名册");
    assert.ok(head !== undefined && tail !== undefined, "the cross-boundary candidate is preserved as its two pieces, not dropped");
  } finally {
    await engine.dispose();
  }
});

test("33-5 · non-xlsx document review keeps the old detection call (no dedupe hook)", async () => {
  // Minimal single-paragraph docx, the same construction the ticket-28 test uses.
  const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document ${W_NS}><w:body><w:p><w:r><w:t>原告林晚舟诉被告青石网络研究所。</w:t></w:r></w:p></w:body></w:document>`;
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  zip.file("[Content_Types].xml", contentTypes);
  zip.file("_rels/.rels", rootRels);
  zip.file("word/document.xml", documentXml);
  const docx = new Uint8Array(await zip.generateAsync({ type: "uint8array" }));

  const ledger = new CodeLedger("t33-5");
  const engine = createEngine({ mode: "alias", ledger, file: "合成33-5.docx", ner: false });
  try {
    const document = await prepareDocumentReview(docx, engine, ledger, "docx");
    assert.equal(document.detect, undefined, "docx review has no dedupe hook — old path unchanged");
  } finally {
    await engine.dispose();
  }
});
