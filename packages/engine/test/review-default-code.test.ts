// Ticket 28 targeted checks. Synthetic material only — never real case data.
// Covers: review default disposition = code proposal (R12), honest receipt
// provenance for human overrides, court short-form keep rules (R08), the
// lawyer-name keep window, and the unchanged non-review scrub contract.
// Run: node --test test/review-default-code.test.ts

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import JSZip from "jszip";

import {
  CHECKSUM_CANDIDATE_REASON,
  CodeLedger,
  createEngine,
  loadCanon,
  mergeRuleAndNerSpans,
  ReviewArchive,
  ReviewSession,
  runRules,
  verifyDelivery,
} from "../src/index.ts";
import { actionForDetection } from "../src/engine.ts";
import { prepareDocumentReview } from "../src/review/document.ts";

// Invented entities only. The three names and three orgs have no rule shape
// (no 公司/律师事务所/会计师事务所 suffix, no court/police word) — only the
// model can find them, which is exactly the 28-1 fixture requirement.
const NAME_A = "林晚舟";
const NAME_B = "沈观澜";
const NAME_C = "苏见川";
const ORG_A = "青石网络研究所";
const ORG_B = "白鹭湖数据研究院";
const ORG_C = "江北润丰中心";
const TEXT_28_1 =
  `原告${NAME_A}诉被告${ORG_A}、${ORG_B}、第三人${NAME_B}。` +
  `被告${ORG_C}委托代理人${NAME_C}到庭。` +
  `${ORG_A}与${ORG_B}签订合作协议。`;

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>` +
  `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
  `</Types>`;
const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

function paragraphXml(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

function documentXml(): string {
  const paragraphs = TEXT_28_1.split("。").filter(Boolean).map((s) => paragraphXml(`${s}。`));
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document ${W_NS}><w:body>${paragraphs.join("")}</w:body></w:document>`;
}

async function buildFixtureDocx(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES_XML);
  zip.file("_rels/.rels", ROOT_RELS_XML);
  zip.file("word/document.xml", documentXml());
  return zip.generateAsync({ type: "uint8array" });
}

async function allZipText(zip: JSZip): Promise<string> {
  const parts: string[] = [];
  zip.forEach((_path, entry) => {
    if (entry.dir) return;
    if (entry.name.endsWith(".xml") || entry.name.endsWith(".rels")) {
      parts.push(entry.async("string"));
    }
  });
  return (await Promise.all(parts)).join("\n");
}

test("28-1 · alias review defaults are codes; reviewed export has zero stars and zero same-caliber residuals", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t28-"));
  const ledger = CodeLedger.loadOrCreate(join(vault, "ledger.json"), "t28-1");
  const archive = ReviewArchive.loadOrCreate(null, "t28-1");
  const engine = createEngine({ mode: "alias", ledger, file: "合成28-1.txt" });
  try {
    const detection = await engine.detectText(TEXT_28_1);
    assert.equal(detection.ner.available, true, "local model must be available for the model-only fixture");
    const session = new ReviewSession({
      text: TEXT_28_1, detection, mode: "alias", ledger, archive, file: "合成28-1.txt",
    });

    // 只有模型认得出：each name/org surface is a defaultMasked model span.
    const views = session.spansView();
    const surfaces = new Set(views.map((v) => v.surface));
    for (const surface of [NAME_A, NAME_B, NAME_C, ORG_A, ORG_B, ORG_C]) {
      const view = views.find((v) => v.surface === surface);
      assert.ok(view, `entity ${surface} detected`);
      assert.equal(view!.provenance, "defaultMasked", `${surface} must be model-source`);
      const detected = detection.spans[view!.index]!;
      assert.equal(detected.track, "replace");
    }
    assert.ok(surfaces.size >= 6, "3 names + 3 orgs distinct surfaces");

    // R12 core: not a single panel span proposes a star row in alias mode.
    for (const view of views) {
      assert.notEqual(view.action, "fullMask", `span ${view.surface} must not default to a mask row`);
      const track = detection.spans[view.index]?.track;
      if (track === "replace") assert.equal(view.action, "code");
      if (track === "keep") assert.equal(view.action, "keep");
    }

    for (const view of views) session.confirm(view.index);
    assert.doesNotThrow(() => session.assertReviewComplete());
    const plan = session.buildPlan();
    const applied = await engine.scrubText(TEXT_28_1, { plan, ledger });

    // 成品里星号 0 处.
    assert.equal((applied.text.match(/\*/g) ?? []).length, 0, "zero star characters in the reviewed export");
    for (const surface of [NAME_A, NAME_B, NAME_C, ORG_A, ORG_B, ORG_C]) {
      assert.ok(!applied.text.includes(surface), `${surface} absent from the export`);
    }
    assert.ok(/<[^>]+>/.test(applied.text), "codes are rendered in the export");

    // 同口径查漏 0: the same delivery verifier, independent re-scan.
    const check = verifyDelivery({
      inputText: TEXT_28_1,
      outputText: applied.text,
      spans: applied.receipt.spans,
      ledger,
    });
    assert.equal(check.status, "pass");
    assert.equal(check.gates.privacy, "pass");
    assert.equal(check.gates.integrity, "pass");
    assert.equal(check.gates.utility, "pass");
    assert.equal(check.residuals.ruleResidual, 0);
    assert.equal(check.residuals.ledgerSurfaceResidual, 0);

    // The docx path: reviewed plan renders through the document writer.
    const docx = await buildFixtureDocx();
    const document = await prepareDocumentReview(docx, engine, ledger, "docx");
    assert.ok(document.text.includes(NAME_A));
    const docDetection = await engine.detectText(document.text);
    const docSession = new ReviewSession({
      text: document.text, detection: docDetection, mode: "alias", ledger, archive, file: "合成28-1.docx",
    });
    for (const view of docSession.spansView()) {
      assert.notEqual(view.action, "fullMask");
      docSession.confirm(view.index);
    }
    const docPlan = docSession.buildPlan();
    const rendered = await document.render(docPlan);
    const outZip = await JSZip.loadAsync(rendered.bytes);
    const zipText = await allZipText(outZip);
    assert.equal((zipText.match(/\*/g) ?? []).length, 0, "zero star characters in the docx export");
    for (const surface of [NAME_A, NAME_B, NAME_C, ORG_A, ORG_B, ORG_C]) {
      assert.ok(!zipText.includes(surface), `${surface} absent from the docx export`);
    }
  } finally {
    await engine.dispose();
    rmSync(vault, { recursive: true, force: true });
  }
});

test("28-2 · non-review scrub keeps the mask-first contract (PC-5 path unchanged)", async () => {
  // Unit: the exported default stays exactly the pre-28 decision table.
  assert.equal(actionForDetection("alias", { provenance: "defaultMasked", track: "replace" }), "fullMask");
  assert.equal(actionForDetection("alias", { provenance: "modelConfirmed", track: "replace" }), "code");
  assert.equal(actionForDetection("partial", { provenance: "defaultMasked", track: "replace" }), "partialMask");

  const engine = createEngine({ mode: "alias", file: "合成28-2.txt" });
  try {
    const result = await engine.scrubText(TEXT_28_1);
    assert.equal(result.receipt.ner.available, true);
    const modelSpans = result.receipt.spans.filter(
      (s) => s.provenance === "defaultMasked" && s.start >= 0,
    );
    assert.ok(modelSpans.length >= 6, "model-source spans present in the plain scrub receipt");
    for (const span of modelSpans) {
      assert.equal(span.action, "fullMask", "no-review path still masks model-source spans first");
    }
    assert.ok((result.text.match(/\*/g) ?? []).length >= 6, "plain scrub still renders stars");
  } finally {
    await engine.dispose();
  }
});

test("28-3 · court short forms are keep-rule hits; full names unchanged; keep beats the model org", () => {
  const shortText = "被告泉山县中院与临江市法院均已受理。";
  const hits = runRules(shortText).filter((s) => s.type === "org_court");
  const hitSurfaces = hits.map((s) => shortText.slice(s.start, s.end));
  assert.deepEqual(hitSurfaces, ["泉山县中院", "临江市法院"]);
  for (const hit of hits) assert.equal(hit.track, "keep");

  // Full-name behavior unchanged: the exact full form matches, not a shorter run.
  const fullText = "临江市中级人民法院已受理。";
  const fullHits = runRules(fullText).filter((s) => s.type === "org_court");
  assert.equal(fullHits.length, 1);
  assert.equal(fullText.slice(fullHits[0]!.start, fullHits[0]!.end), "中级人民法院");

  // Arbitration: a model ORG span over the short form loses to the keep rule.
  const canon = loadCanon();
  const court = runRules("被告泉山县中院已受理。").find((s) => s.type === "org_court")!;
  const merged = mergeRuleAndNerSpans(
    [court],
    [{ start: court.start, end: court.end, type: "ORG", entropy: 0.1 }],
    canon,
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0]!.type, "org_court");
  assert.equal(merged[0]!.track, "keep");
  assert.equal(merged[0]!.provenance, "ruleOverride");
});

test("28-receipt · human overrides receipt as manual; same-value annotations keep the machine label; F3 candidate contract preserved", async () => {
  const ledger = new CodeLedger("t28-receipt");
  const archive = ReviewArchive.loadOrCreate(null, "t28-receipt");
  const engine = createEngine({ mode: "alias", ledger, ner: false });
  try {
    const ID = "110105199003074210";
    const PHONE = "13812345678";
    const text = `证件号${ID}，电话${PHONE}。`;
    const detection = await engine.detectText(text);
    const session = new ReviewSession({ text, detection, mode: "alias", ledger, archive });
    const views = session.spansView();
    const idView = views.find((v) => v.type === "id_card")!;
    const phoneView = views.find((v) => v.type === "phone")!;
    assert.equal(idView.action, "code");
    assert.equal(phoneView.action, "code");

    // Human moves the id away from the machine proposal -> receipt provenance manual.
    session.annotate(idView.index, "keep");
    // Human re-picks the machine proposal for the phone -> machine label stays.
    session.annotate(phoneView.index, "code");
    for (const view of session.spansView()) session.confirm(view.index);
    const plan = session.buildPlan();
    const planId = plan.spans.find((s) => s.type === "id_card")!;
    const planPhone = plan.spans.find((s) => s.type === "phone")!;
    assert.equal(planId.action, "keep");
    assert.equal(planId.provenance, "manual");
    assert.equal(planPhone.action, "code");
    assert.equal(planPhone.provenance, "ruleOverride");

    const applied = await engine.scrubText(text, { plan, ledger });
    const receiptId = applied.receipt.spans.find((s) => s.type === "id_card")!;
    const receiptPhone = applied.receipt.spans.find((s) => s.type === "phone")!;
    assert.equal(receiptId.provenance, "manual");
    assert.equal(receiptPhone.provenance, "ruleOverride");

    // F3 contract: the checksum candidate keeps its own honest label after the
    // human decision (never relabeled manual, never a machine confirmation).
    const ID_BAD = "110101199003078888";
    const badText = `身份证${ID_BAD}；户籍地北京市朝阳区。`;
    const badLedger = new CodeLedger("t28-receipt-bad");
    const badArchive = ReviewArchive.loadOrCreate(null, "t28-receipt-bad");
    const badDetection = await engine.detectText(badText);
    const badSession = new ReviewSession({ text: badText, detection: badDetection, mode: "alias", ledger: badLedger, archive: badArchive });
    const candidate = badSession.spansView().find((v) => v.type === "id_card")!;
    assert.equal(candidate.provenance, "checksumCandidate");
    assert.equal(candidate.reason, CHECKSUM_CANDIDATE_REASON);
    assert.equal(candidate.action, "keep");
    badSession.annotate(candidate.index, "partialMask");
    for (const view of badSession.spansView()) badSession.confirm(view.index);
    const badPlan = badSession.buildPlan();
    assert.equal(badPlan.spans[0]!.provenance, "checksumCandidate");
    assert.equal(badPlan.spans[0]!.action, "partialMask");
  } finally {
    await engine.dispose();
  }
});

test("28-lawyer · name bound to 律师 with a firm in the sentence stays; citizen agent replaces", async () => {
  const engine = createEngine({ mode: "alias", file: "合成28-律.txt" });
  try {
    const text = "被告委托诉讼代理人吴砚秋律师（某律师事务所）到庭。另一案的代理人钱砚秋律师到庭。";
    const detection = await engine.detectText(text);
    assert.equal(detection.ner.available, true);
    const lawyer = detection.spans.find((s) => text.slice(s.start, s.end) === "吴砚秋");
    assert.ok(lawyer, "lawyer name detected");
    assert.equal(lawyer!.track, "keep", "name adjacent to 律师 with 律师事务所 in the sentence is keep");

    const citizen = detection.spans.find((s) => text.slice(s.start, s.end) === "钱砚秋");
    assert.ok(citizen, "citizen-agent name detected");
    assert.equal(citizen!.track, "replace", "no law firm in the sentence: the name keeps its replace track");
  } finally {
    await engine.dispose();
  }
});
