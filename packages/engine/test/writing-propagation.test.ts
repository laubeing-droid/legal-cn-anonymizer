// Ticket 29 targeted checks. Synthetic material only — never real case data.
// Covers: same-writing propagation (R01), bare-written birth-date keep
// conflicts (R13), homonym role attribution (29-2), common-word same-name
// candidates (29-3), per-entity confirmation (29-5), ledger four properties
// after propagation (29-6), the propagation cost ceiling (29-7) and the
// unchanged non-review mask-first scrub contract.
// Run: node --test test/writing-propagation.test.ts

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
  propagateWritings,
  WRITING_PROPAGATION_CONFLICT_REASON,
} from "../src/index.ts";
import type { DetectResult, DetectedSpan } from "../src/index.ts";
import { actionForDetection } from "../src/engine.ts";
import { prepareDocumentReview } from "../src/review/document.ts";

// Invented entities only.
const NAME_29_1 = "温叙白";
const HOMONYM = "张伟";
const COMMON_WORD = "平安";
const BIRTH_DATE = "1948年3月12日";

function countOccurrences(text: string, surface: string): number {
  let count = 0;
  for (let i = text.indexOf(surface); i >= 0; i = text.indexOf(surface, i + 1)) count += 1;
  return count;
}

function occurrenceOffsets(text: string, surface: string): number[] {
  const offsets: number[] = [];
  for (let i = text.indexOf(surface); i >= 0; i = text.indexOf(surface, i + 1)) offsets.push(i);
  return offsets;
}

function handSpan(
  surface: string,
  at: number,
  role: string | null,
  overrides: Partial<DetectedSpan> = {},
): DetectedSpan {
  return {
    start: at,
    end: at + surface.length,
    type: "name",
    track: "replace",
    provenance: "modelConfirmed",
    codeLabel: "姓名",
    role,
    ...overrides,
  };
}

// ── 29-2 · homonym roles and nearest-preceding attribution (deterministic) ──

test("29-2 · 原告张伟/被告张伟 split into two codes; role-less occurrences follow the nearest preceding source", () => {
  const text =
    `原告${HOMONYM}先到庭。${HOMONYM}提交借条原件。被告${HOMONYM}后到庭。${HOMONYM}提交答辩状。`;
  const sources: DetectedSpan[] = [
    handSpan(HOMONYM, 2, "原告"),
    handSpan(HOMONYM, 19, "被告"),
  ];
  assert.ok(text.slice(2, 4) === HOMONYM && text.slice(19, 21) === HOMONYM, "fixture sanity");
  const candidates = propagateWritings(text, sources, ["原告", "被告"], {
    minWritingLength: 2,
    keepConflicts: true,
  });
  assert.equal(candidates.length, 2, "two role-less occurrences become candidates");
  const byStart = new Map(candidates.map((span) => [span.start, span]));
  assert.equal(byStart.get(8)!.role, "原告", "first bare occurrence attributes the nearest preceding source (原告)");
  assert.equal(byStart.get(25)!.role, "被告", "second bare occurrence attributes the nearest preceding source (被告)");
  assert.equal(byStart.get(8)!.provenance, "writingPropagation");
  assert.equal(byStart.get(8)!.reviewRequired, true);

  // Bare occurrence BEFORE every source: nothing precedes it, 就近归 falls
  // to the nearest source (the first one).
  const leading = `庭前，${HOMONYM}到场。原告${HOMONYM}先陈述。被告${HOMONYM}后陈述。`;
  const leadingSources = [
    handSpan(HOMONYM, 10, "原告"),
    handSpan(HOMONYM, 18, "被告"),
  ];
  assert.ok(leading.slice(10, 12) === HOMONYM && leading.slice(18, 20) === HOMONYM, "fixture sanity");
  const leadingCandidates = propagateWritings(leading, leadingSources, ["原告", "被告"], {
    minWritingLength: 2,
    keepConflicts: true,
  });
  const head = leadingCandidates.find((span) => span.start === 3);
  assert.ok(head, "the leading bare occurrence becomes a candidate");
  assert.equal(head!.role, "原告", "no source precedes it: 就近归 falls to the nearest source (the first one)");

  // 两个角色两个代号: the ledger keys are exactly the two entity groups.
  const ledger = new CodeLedger("t29-2");
  const plaintiffCode = ledger.allocateFor({ surface: HOMONYM, splitTag: "原告" }, "原告").code;
  const defendantCode = ledger.allocateFor({ surface: HOMONYM, splitTag: "被告" }, "被告").code;
  assert.notEqual(plaintiffCode, defendantCode, "same writing under two roles gets two codes");
  assert.equal(ledger.fwd({ surface: HOMONYM, splitTag: "原告" }), plaintiffCode);
  assert.equal(ledger.fwd({ surface: HOMONYM, splitTag: "被告" }), defendantCode);
});

// ── 29-3 · common-word same-name candidates ─────────────────────────────────

function buildCommonWordDetection(): { text: string; detection: DetectResult; commonOffsets: number[] } {
  const sentences = [
    `原告${COMMON_WORD}诉请判令对方继续履行。`, // party 1
    `运输途中货物${COMMON_WORD}到达。`, // common 1
    `原告${COMMON_WORD}提交了合同原件。`, // party 2
    `庭审过程${COMMON_WORD}顺利。`, // common 2
    `原告${COMMON_WORD}到庭陈述。`, // party 3
    `双方当事人情绪平和，庭审${COMMON_WORD}有序。`, // common 3
    `王某的家乡在${COMMON_WORD}镇。`, // common 4
    `案结之后各方${COMMON_WORD}无事。`, // common 5
  ];
  const text = sentences.join("");
  const offsets = occurrenceOffsets(text, COMMON_WORD);
  assert.equal(offsets.length, 8, "fixture sanity: 3 party + 5 common-word occurrences");
  const partySources = offsets
    .filter((at) => text.startsWith("原告", at - 2))
    .map((at) => handSpan(COMMON_WORD, at, "原告"));
  assert.equal(partySources.length, 3, "fixture sanity: exactly 3 role-worded party occurrences");
  const candidates = propagateWritings(text, partySources, ["原告"], {
    minWritingLength: 2,
    keepConflicts: true,
  });
  assert.equal(candidates.length, 5, "the 5 uncovered occurrences become candidates");
  assert.ok(
    candidates.every((span) => span.role === "原告"),
    "one source role: the common-word candidates inherit the entity role",
  );
  const detection: DetectResult = {
    spans: [...partySources, ...candidates],
    ner: { available: false, reason: "disabled" },
  };
  return { text, detection, commonOffsets: candidates.map((span) => span.start) };
}

test("29-3 · 8 candidates in one entity group; undispersed export is blocked naming the 5 places; 保留 3 撤 5 leaves the common word verbatim", async () => {
  const { text, detection, commonOffsets } = buildCommonWordDetection();
  const ledger = new CodeLedger("t29-3");
  const archive = ReviewArchive.loadOrCreate(null, "t29-3");
  const session = new ReviewSession({ text, detection, mode: "alias", ledger, archive });

  const group = session.snapshot().groups.find((entry) => entry.surface === COMMON_WORD);
  assert.ok(group, "the 平安 entity group exists");
  assert.equal(group!.count, 8, "3 sources + 5 propagated = 8 candidates in one group");
  assert.equal(group!.role, "原告");
  assert.equal(group!.indices.length, 8);

  // 不处置则导出被拦: the review completeness gate throws, and the 5
  // common-word places are individually listed as active candidates with
  // their offsets.
  assert.throws(() => session.assertReviewComplete(), /review_confirmation_required/);
  const active = session.spansView().filter((view) => view.status === "active");
  for (const offset of commonOffsets) {
    assert.ok(
      active.some((view) => view.start === offset),
      `common-word occurrence at ${offset} is an individually listed active candidate`,
    );
  }

  // 保留 3 撤 5: the 3 party mentions confirm (default code), the 5 common
  // ones drop; the common word stays verbatim in the export. Any non-confirm
  // decision invalidates earlier confirmations (the review watermark), so the
  // drops come first, the confirms last — the order a reviewer works in.
  const commonIndices = new Set(
    active.filter((view) => commonOffsets.includes(view.start)).map((view) => view.index),
  );
  for (const view of active) {
    if (commonIndices.has(view.index)) session.drop(view.index);
  }
  for (const view of active) {
    if (!commonIndices.has(view.index)) session.confirm(view.index);
  }
  assert.doesNotThrow(() => session.assertReviewComplete());
  const engine = createEngine({ mode: "alias", ner: false, ledger });
  try {
    const plan = session.buildPlan();
    const applied = await engine.scrubText(text, { plan });
    const code = ledger.fwd({ surface: COMMON_WORD, splitTag: "原告" });
    assert.ok(code !== null, "the party entity has one allocated code");
    assert.equal(countOccurrences(applied.text, code!), 3, "the 3 party mentions render the one code");
    assert.equal(countOccurrences(applied.text, COMMON_WORD), 5, "exactly the 5 common-word occurrences remain verbatim");
    assert.equal(applied.receipt.verify.status, "pass", "the dispersed review passes the delivery check");
    assert.equal(applied.receipt.verify.residuals.ledgerSurfaceResidual, 0);
  } finally {
    await engine.dispose();
  }
});

// ── 29-4 · bare-written birth dates against keep-rule date spans (R13) ──────

const TEXT_29_4 =
  `被继承人周慕荷，出生日期：${BIRTH_DATE}，其身份档案有多处记载：${BIRTH_DATE}、${BIRTH_DATE}、${BIRTH_DATE}、${BIRTH_DATE}、${BIRTH_DATE}、${BIRTH_DATE}、${BIRTH_DATE}。` +
  `本案于2023年5月8日立案，于2023年8月15日开庭，于2023年11月20日判决。`;

test("29-4 · 7 bare-written birth dates surface as keep conflicts; after confirmation all masked; the 3 legal event dates untouched", async () => {
  assert.equal(countOccurrences(TEXT_29_4, BIRTH_DATE), 8, "fixture sanity: 1 labeled + 7 bare");
  const ledger = new CodeLedger("t29-4");
  const archive = ReviewArchive.loadOrCreate(null, "t29-4");
  // Rules only: the birth_date rule and the date keep rule are deterministic.
  const engine = createEngine({ mode: "alias", ner: false, ledger });
  try {
    const detection = await engine.detectText(TEXT_29_4);
    const conflicts = detection.spans.filter((span) => span.reason === WRITING_PROPAGATION_CONFLICT_REASON);
    assert.equal(conflicts.length, 7, "each bare-written occurrence becomes a conflict candidate");
    for (const span of conflicts) {
      assert.equal(span.type, "birth_date");
      assert.equal(span.track, "mask");
      assert.equal(span.provenance, "writingPropagation");
      assert.equal(span.reviewRequired, true);
    }
    const legalDates = detection.spans.filter(
      (span) =>
        span.type === "date" &&
        span.track === "keep" &&
        span.reason === undefined &&
        TEXT_29_4.slice(span.start, span.end) !== BIRTH_DATE,
    );
    assert.equal(legalDates.length, 3, "the 3 legal event dates are plain keep spans without conflicts");

    // Review defaults: the conflict candidate keeps the standing keep (the
    // machine cannot judge birth date vs legal event date).
    const session = new ReviewSession({ text: TEXT_29_4, detection, mode: "alias", ledger, archive });
    const conflictViews = session.spansView().filter((view) => view.reason === WRITING_PROPAGATION_CONFLICT_REASON);
    assert.equal(conflictViews.length, 7);
    assert.ok(conflictViews.every((view) => view.action === "keep"), "conflict default preserves the keep");

    // 确认后全遮: the human flips each conflict to fullMask, then one
    // confirm_group decision covers the entity. The group holds every span
    // of the writing — the labeled source, the 7 conflicts, and the 7
    // keep-rule date spans sitting on the same writing (they are exactly
    // what the conflicts contest).
    for (const view of conflictViews) session.annotate(view.index, "fullMask");
    const group = session.snapshot().groups.find((entry) => entry.surface === BIRTH_DATE);
    assert.ok(group, "the birth-date entity group exists");
    assert.equal(group!.count, 15, "1 source + 7 conflicts + 7 keep-rule spans of the same writing");
    session.confirmGroup(BIRTH_DATE, null);
    for (const view of session.spansView()) {
      if (view.status === "active" && view.surface !== BIRTH_DATE) {
        session.confirm(view.index);
      }
    }
    assert.doesNotThrow(() => session.assertReviewComplete(), "one group decision + keeps: no more review_confirmation_required");

    const plan = session.buildPlan();
    const applied = await engine.scrubText(TEXT_29_4, { plan });
    // All 8 birth-date writings are gone: the 7 bare ones masked, the labeled
    // one coded; the 3 legal event dates verbatim.
    assert.equal(countOccurrences(applied.text, BIRTH_DATE), 0, "no birth-date writing remains");
    assert.ok(applied.text.includes("2023年5月8日"), "legal event date 1 untouched");
    assert.ok(applied.text.includes("2023年8月15日"), "legal event date 2 untouched");
    assert.ok(applied.text.includes("2023年11月20日"), "legal event date 3 untouched");
    assert.equal((applied.text.match(/\*/g) ?? []).length, 70, "7 masked occurrences × 10 stars");
    assert.equal(applied.receipt.verify.status, "pass", "delivery passes with the receipt-declared birth dates");
    assert.equal(applied.receipt.verify.gates.utility, "pass", "utility gate honors the adjudicated birth dates");
    assert.equal(applied.receipt.verify.residuals.legalDateInvariantFailures, 0);

    // The gate still guards legal event dates: masking one WITHOUT a
    // birth_date receipt must fail the utility gate.
    const rawLedger = new CodeLedger("t29-4-negative");
    const rawSession = new ReviewSession({
      text: TEXT_29_4,
      detection: {
        spans: detection.spans.filter((span) => span.reason === undefined),
        ner: { available: false, reason: "disabled" },
      },
      mode: "alias",
      ledger: rawLedger,
      archive: ReviewArchive.loadOrCreate(null, "t29-4-negative"),
    });
    const dateView = rawSession.spansView().find((view) => view.type === "date")!;
    rawSession.annotate(dateView.index, "fullMask");
    for (const view of rawSession.spansView()) rawSession.confirm(view.index);
    const rawApplied = await engine.scrubText(TEXT_29_4, { plan: rawSession.buildPlan() });
    assert.equal(rawApplied.receipt.verify.gates.utility, "fail", "a masked legal event date without a birth_date receipt fails the utility gate");
    assert.ok(rawApplied.receipt.verify.residuals.legalDateInvariantFailures >= 1);
  } finally {
    await engine.dispose();
  }
});

// ── 29-1 + 29-5 · same name 34 times in a docx: all framed, one code, ────────
// ── zero residuals, export not blocked, per-entity confirmation ─────────────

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

function build34NameParts(): { prose: string[]; tableCells: string[] } {
  const prose = [
    `原告${NAME_29_1}因仓储合同纠纷提起本案诉讼。`,
    ...Array.from({ length: 10 }, () => `经查，${NAME_29_1}在货物入库时于签收单上确认数量无误。`),
    ...Array.from({ length: 10 }, () => `${NAME_29_1}的委托手续齐全，陈述意见已附卷备查。`),
    `以上事实有原告${NAME_29_1}提交的证据在卷佐证。`,
    `合议庭对${NAME_29_1}的诉讼请求予以支持。`,
    `如${NAME_29_1}不服本判决，可在法定期限内提出上诉。`,
    `审理过程已保障${NAME_29_1}的陈述与质证权利。`,
    `诉讼费用由${NAME_29_1}一方负担。`,
    `本判决对${NAME_29_1}具有法律拘束力。`,
    `卷宗内${NAME_29_1}的送达回证齐全。`,
    `原告${NAME_29_1}当庭表示明白。`,
    `以上笔录经${NAME_29_1}确认无误。`,
  ];
  const tableCells = [`当事人：${NAME_29_1}`, NAME_29_1, `签名栏：${NAME_29_1}`, NAME_29_1];
  assert.equal(
    countOccurrences(prose.join("") + tableCells.join(""), NAME_29_1),
    34,
    "fixture sanity: the name occurs 34 times",
  );
  return { prose, tableCells };
}

async function build34NameDocx(): Promise<Uint8Array> {
  const { prose, tableCells } = build34NameParts();
  const body =
    prose.map((line) => paragraphXml(line)).join("") +
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>` +
    `<w:tr>${tableCells.map((cell) => `<w:tc>${paragraphXml(cell)}</w:tc>`).join("")}</w:tr></w:tbl>` +
    paragraphXml("本件与原本核对无异。");
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document ${W_NS}><w:body>${body}</w:body></w:document>`;
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES_XML);
  zip.file("_rels/.rels", ROOT_RELS_XML);
  zip.file("word/document.xml", documentXml);
  return zip.generateAsync({ type: "uint8array" });
}

test("29-1 + 29-5 · 34 same-writing occurrences: all framed, one entity group, one code, zero residuals, export not blocked, per-entity confirm", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t29-"));
  const ledger = CodeLedger.loadOrCreate(join(vault, "ledger.json"), "t29-1");
  const archive = ReviewArchive.loadOrCreate(null, "t29-1");
  const engine = createEngine({ mode: "alias", ledger, file: "合成29-1.docx" });
  try {
    const docx = await build34NameDocx();
    const document = await prepareDocumentReview(docx, engine, ledger, "docx");
    assert.equal(countOccurrences(document.text, NAME_29_1), 34, "the review text carries all 34 occurrences");

    const detection = await engine.detectText(document.text);
    assert.equal(detection.ner.available, true, "local model must be available for the model-only fixture");
    const modelFound = detection.spans.filter(
      (span) => document.text.slice(span.start, span.end) === NAME_29_1 && span.provenance !== "writingPropagation",
    ).length;
    const propagated = detection.spans.filter(
      (span) => document.text.slice(span.start, span.end) === NAME_29_1 && span.provenance === "writingPropagation",
    ).length;
    assert.ok(modelFound >= 1, "at least one model source exists");

    // 34 处全部有框: every occurrence is covered by exactly one span, whatever
    // the split between model recall and propagation is on this fixture.
    const nameSpans = detection.spans.filter((span) => document.text.slice(span.start, span.end) === NAME_29_1);
    assert.equal(nameSpans.length, 34, `model ${modelFound} + propagated ${propagated} = 34 framed occurrences`);
    for (const offset of occurrenceOffsets(document.text, NAME_29_1)) {
      assert.equal(
        nameSpans.filter((span) => span.start === offset).length,
        1,
        `exactly one frame at offset ${offset}`,
      );
    }

    const session = new ReviewSession({
      text: document.text, detection, mode: "alias", ledger, archive, file: "合成29-1.docx",
    });
    const group = session.snapshot().groups.find((entry) => entry.surface === NAME_29_1);
    assert.ok(group, "the name entity group exists");
    assert.equal(group!.count, 34, "one entity group holds all 34 occurrences");
    assert.equal(group!.role, "原告", "role attribution unifies the writing into one entity");

    // 29-5: ONE confirm_group decision; the archive carries one event per
    // occurrence (逐处可查).
    const before = archive.eventsCount();
    session.confirmGroup(NAME_29_1, group!.role);
    const events = archive.eventsView().slice(before);
    const confirmEvents = events.filter((event) => event.kind === "confirm");
    assert.equal(confirmEvents.length, 34, "one archived confirm event per occurrence");
    assert.equal(new Set(confirmEvents.map((event) => event.target!.start)).size, 34, "34 distinct occurrence offsets in the archive");
    assert.ok(events.some((event) => event.kind === "confirm_group"), "the group decision itself is archived");
    // The other frames (if any) confirm individually; then the gate passes.
    for (const view of session.spansView()) {
      if (view.status === "active" && !confirmEvents.some((event) => event.target!.index === view.index)) {
        session.confirm(view.index);
      }
    }
    assert.doesNotThrow(() => session.assertReviewComplete(), "34 处一次确认后不再报 review_confirmation_required");

    const plan = session.buildPlan();
    const rendered = await document.render(plan);
    const outZip = await JSZip.loadAsync(rendered.bytes);
    const xmlParts: string[] = [];
    outZip.forEach((_path, entry) => {
      if (!entry.dir) xmlParts.push(entry.async("string"));
    });
    const allText = (await Promise.all(xmlParts)).join("\n");
    assert.ok(!allText.includes(NAME_29_1), "成品 0 残留: the writing is absent from the docx");
    assert.equal((allText.match(/\*/g) ?? []).length, 0, "代号模式: zero star characters");
    const code = ledger.fwd({ surface: NAME_29_1, splitTag: "原告" });
    assert.ok(code !== null, "the entity has one allocated code");
    // The docx writer escapes XML entities: <原告A> lands as &lt;原告A&gt;.
    const codeInner = code!.slice(1, -1);
    assert.ok(allText.includes(`&lt;${codeInner}&gt;`), "the code renders in the docx (XML-escaped)");
    assert.equal(countOccurrences(allText, codeInner), 34, "同一个代号: the one code appears in all 34 places");
  } finally {
    await engine.dispose();
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── 29-6 · ledger four properties after propagation ─────────────────────────

test("29-6 · ledger four properties hold on a propagated run (roundtrip / injective / homonym split / key closure)", async () => {
  const text =
    `原告${HOMONYM}与被告${HOMONYM}分别到庭。${HOMONYM}与${HOMONYM}各自提交证据及答辩意见。`;
  const sources: DetectedSpan[] = [
    handSpan(HOMONYM, 2, "原告"),
    handSpan(HOMONYM, 7, "被告"),
  ];
  assert.ok(text.slice(2, 4) === HOMONYM && text.slice(7, 9) === HOMONYM, "fixture sanity");
  const candidates = propagateWritings(text, sources, ["原告", "被告"], {
    minWritingLength: 2,
    keepConflicts: true,
  });
  assert.equal(candidates.length, 2, "the two role-less occurrences propagate");
  const ledger = new CodeLedger("t29-6");
  const archive = ReviewArchive.loadOrCreate(null, "t29-6");
  const engine = createEngine({ mode: "alias", ner: false, ledger });
  try {
    const detection: DetectResult = {
      spans: [...sources, ...candidates],
      ner: { available: false, reason: "disabled" },
    };
    const session = new ReviewSession({ text, detection, mode: "alias", ledger, archive });
    for (const view of session.spansView()) session.confirm(view.index);
    const applied = await engine.scrubText(text, { plan: session.buildPlan() });

    // 单射不撞: unique keys and unique codes.
    const pairs = ledger.toEntryPairs();
    const keyIds = new Set(pairs.map(([key]) => JSON.stringify([key.surface, key.splitTag])));
    const codes = new Set(pairs.map(([, code]) => code));
    assert.equal(pairs.length, 2, "one key per entity (原告张伟 / 被告张伟)");
    assert.equal(keyIds.size, pairs.length, "no duplicate ledger keys");
    assert.equal(codes.size, pairs.length, "no duplicate codes (单射不撞)");

    // 同名拆号: 原告张伟 and 被告张伟 resolve to distinct codes, both back to 张伟.
    const plaintiff = ledger.fwd({ surface: HOMONYM, splitTag: "原告" });
    const defendant = ledger.fwd({ surface: HOMONYM, splitTag: "被告" });
    assert.ok(plaintiff && defendant, "both homonym keys are booked");
    assert.notEqual(plaintiff, defendant);
    assert.equal(ledger.bwd(plaintiff!)?.splitTag, "原告");
    assert.equal(ledger.bwd(defendant!)?.splitTag, "被告");

    // 往返恒等 + 账本键封闭: every code in the output resolves back to its
    // writing through the ledger, nothing code-shaped stays unknown.
    const restore = ledger.restore(applied.text);
    assert.equal(restore.leftover.length, 0, "账本键封闭: no code-shaped token is unknown");
    assert.equal(restore.restored, 4, "往返恒等: all four occurrences (2 sources + 2 propagated) resolved back");
    assert.equal(countOccurrences(restore.text, HOMONYM), 4, "every code resolved to the original writing");
  } finally {
    await engine.dispose();
  }
});

// ── 29-7 · propagation cost ceiling on a 100k-character document ────────────

test("29-7 · propagation increment on a 100k-character document stays ≤ 300 ms", () => {
  const filler = "本院经审理查明，双方对证据真实性均无异议，相关事实有书证为凭，程序合法。";
  const writings = Array.from({ length: 200 }, (_, i) => `测试体甲乙丙${String(i).padStart(3, "0")}号行`);
  const chunks: string[] = [];
  let length = 0;
  for (let i = 0; i < writings.length; i += 1) {
    const chunk = `${filler}${writings[i]}另见${writings[i]}记载。`;
    chunks.push(chunk);
    length += chunk.length;
  }
  while (length < 100_000) {
    chunks.push(filler);
    length += filler.length;
  }
  const text = chunks.join("");
  assert.ok(text.length >= 100_000, "fixture sanity: 100k characters");
  // Sources are only the first occurrence of each writing; propagation must
  // re-find the second occurrence of all 200 across the full text.
  const spans = writings.map((writing) => handSpan(writing, text.indexOf(writing), null));
  let expected = 0;
  for (const writing of writings) expected += countOccurrences(text, writing) - 1;
  const samples: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const started = performance.now();
    const candidates = propagateWritings(text, spans, ["原告", "被告"], {
      minWritingLength: 2,
      keepConflicts: true,
    });
    samples.push(performance.now() - started);
    assert.equal(candidates.length, expected, "every uncovered occurrence re-found");
  }
  const worst = Math.max(...samples);
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  assert.ok(worst <= 300, `propagation increment worst ${worst.toFixed(1)} ms ≤ 300 ms (mean ${mean.toFixed(1)} ms)`);
});

// ── 改法 1 · non-review scrub path: length ≥ 3 propagation, mask-first ──────

const ADDRESS_29 = "北京市朝阳区幸福路12号";

test("scrub path · 3+ char writings propagate mask-first (no code); 2-char writings do not propagate; actionForDetection untouched", async () => {
  // Unit: the pre-28 decision table is exactly preserved — actionForDetection
  // itself is unchanged; a propagation span is not defaultMasked.
  assert.equal(actionForDetection("alias", { provenance: "defaultMasked", track: "replace" }), "fullMask");
  assert.equal(actionForDetection("alias", { provenance: "writingPropagation", track: "replace" }), "code");

  // Unit: 两字短名 in the unattended path — min 3 propagates nothing.
  const shortText = `甲乙到场。甲乙陈述意见。`;
  const shortSources = [handSpan("甲乙", 0, null)];
  assert.equal(
    propagateWritings(shortText, shortSources, ["原告"], { minWritingLength: 3, keepConflicts: false }).length,
    0,
    "两字短名在无人的路径上不传播",
  );
  assert.equal(
    propagateWritings(shortText, shortSources, ["原告"], { minWritingLength: 2, keepConflicts: true }).length,
    1,
    "the review path (min 2) still propagates it",
  );

  // Engine: a labeled address (rule source) plus the same bare address — the
  // bare occurrence propagates on the scrub path and masks first.
  const text =
    `周慕荷，住所地：${ADDRESS_29}，系本案当事人。周慕荷的档案显示${ADDRESS_29}为其经常居住地。`;
  const engine = createEngine({ mode: "alias", ner: false, file: "合成29-scrub.txt" });
  try {
    const result = await engine.scrubText(text);
    const propagated = result.receipt.spans.filter((span) => span.provenance === "writingPropagation");
    assert.equal(countOccurrences(text, ADDRESS_29), 2, "fixture sanity: the address occurs twice");
    assert.equal(propagated.length, 1, "the bare occurrence propagates (length ≥ 3)");
    for (const span of propagated) {
      assert.equal(span.action, "fullMask", "先遮再发: propagated spans mask, never code");
      assert.equal(span.reviewRequired, true);
    }
    assert.equal(countOccurrences(result.text, ADDRESS_29), 0, "no bare address writing remains");
    assert.ok((result.text.match(/\*/g) ?? []).length >= ADDRESS_29.length, "the propagated occurrence renders as stars");
    assert.ok(/<[^\s<>]+A>/.test(result.text), "the rule source keeps its code rendering");
  } finally {
    await engine.dispose();
  }
});
