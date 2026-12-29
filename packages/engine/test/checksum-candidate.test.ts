// Ticket F3 (owner ruling on ledger row A3): a GB11643 checksum mismatch on
// an id-shaped match is no longer silently rejected — it becomes a named
// low-confidence candidate span (id_checksum_mismatch), enters the review
// candidate queue (ticket-6 panel visible), and the receipt names its source
// checksumCandidate. The surface is never masked or rewritten by default —
// the human decides. Synthetic materials only, never real case data.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  CHECKSUM_CANDIDATE_REASON,
  CodeLedger,
  createEngine,
  loadCanon,
  luhnValid,
  mergeRuleAndNerSpans,
  ReviewArchive,
  reviewEventsPath,
  ReviewSession,
  matterLedgerPath,
  scanCanon,
} from "../src/index.ts";
import { runV42 } from "../tools/v42-contact-id.ts";

// Synthetic surfaces. ID_BAD is the v42 frozen gold the previous gates
// rejected (expected check char "1", found "8"); ID_VALID passes GB 11643.
const ID_VALID = "110105199003074210";
const ID_BAD = "110101199003078888";
const BAD_TEXT = `身份证${ID_BAD}；户籍地北京市朝阳区。`;
const VALID_TEXT = `证件号码${ID_VALID}，请核对。`;

function rulesOnlyEngine(mode: Parameters<typeof createEngine>[0] extends never ? never : "alias" | "partial" = "alias") {
  return createEngine({ ner: false, mode });
}

// ─── 相符照常遮：a checksum-valid id is a confirmed mask-track hit ──────────

test("F3: checksum-valid id stays a confirmed hit and is masked as before", async () => {
  const canon = loadCanon();
  const hits = scanCanon(VALID_TEXT, canon, { checksumCandidates: true });
  assert.equal(hits.length, 1);
  const hit = hits[0]!;
  assert.equal(hit.type, "id_card");
  assert.equal(hit.track, "mask");
  assert.equal(hit.reason, undefined, "valid id must not carry the candidate marker");
  assert.equal(VALID_TEXT.slice(hit.start, hit.end), ID_VALID);

  const engine = rulesOnlyEngine("partial");
  try {
    const result = await engine.scrubText(VALID_TEXT);
    const span = result.receipt.spans[0]!;
    assert.equal(span.action, "partialMask");
    assert.equal(span.provenance, "ruleOverride");
    assert.equal(span.reason, undefined);
    assert.ok(!result.text.includes(ID_VALID), "valid id is masked");
    assert.ok(result.text.includes("110105********4210"));
    assert.equal(result.receipt.counts.partialMask, 1);
    assert.equal(result.receipt.verify.status, "pass");
  } finally {
    await engine.dispose();
  }
});

// ─── 不符转候选：scan layer ──────────────────────────────────────────────────

test("F3: checksum mismatch default scan stays confirmed-only (gate contract unchanged)", () => {
  const canon = loadCanon();
  assert.deepEqual(scanCanon(BAD_TEXT, canon), [], "default scan: silent surface, no spans");
});

test("F3: checksum mismatch emits exactly one named keep-track candidate (opt-in)", () => {
  const canon = loadCanon();
  const spans = scanCanon(BAD_TEXT, canon, { checksumCandidates: true });
  assert.equal(spans.length, 1);
  const span = spans[0]!;
  assert.equal(span.type, "id_card");
  assert.equal(span.track, "keep", "candidate must not carry a mask disposition");
  assert.equal(span.provenance, "rule");
  assert.equal(span.ruleId, "id.card.18");
  assert.equal(span.reason, CHECKSUM_CANDIDATE_REASON);
  assert.equal(span.codeLabel, "身份证号");
  assert.equal(BAD_TEXT.slice(span.start, span.end), ID_BAD, "candidate carries exact offsets");
});

// ─── 引擎贯通：detect / scrub（不遮不改写，回执来源 checksumCandidate）───────

test("F3: engine detects the candidate and scrub keeps the surface untouched", async () => {
  const engine = rulesOnlyEngine("alias");
  try {
    const detection = await engine.detectText(BAD_TEXT);
    assert.equal(detection.spans.length, 1);
    const detected = detection.spans[0]!;
    assert.equal(detected.provenance, "checksumCandidate");
    assert.equal(detected.reason, CHECKSUM_CANDIDATE_REASON);
    assert.equal(detected.track, "keep");
    assert.equal(detected.type, "id_card");

    const result = await engine.scrubText(BAD_TEXT);
    assert.equal(result.text, BAD_TEXT, "不遮不改写：the suspect surface stays byte-identical");
    assert.equal(result.receipt.spans.length, 1);
    const span = result.receipt.spans[0]!;
    assert.equal(span.action, "keep");
    assert.equal(span.provenance, "checksumCandidate");
    assert.equal(span.reason, CHECKSUM_CANDIDATE_REASON);
    assert.equal(span.reversible, true);
    assert.equal(result.receipt.counts.keep, 1);
    assert.equal(result.receipt.verify.status, "pass", "kept candidate is not a delivery blocker");
    assert.equal(result.receipt.verify.residuals.ruleResidual, 0);
    assert.equal(result.receipt.verify.residuals.whitelistResidual, 0);
    assert.equal(result.receipt.verify.residuals.ledgerSurfaceResidual, 0);
    // The keep is booked (the delivery rescan sees a booked keep fact).
    assert.ok(
      result.ledger.recordsView().some((r) => r.track === "keep" && r.surface === ID_BAD),
      "candidate keep is booked in the ledger",
    );
  } finally {
    await engine.dispose();
  }
});

// ─── 复核环候选队列：panel-visible candidate + human decision ───────────────

test("F3: review session queues the candidate; human can turn it into a mask", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-f3-"));
  const ledger = CodeLedger.loadOrCreate(matterLedgerPath(vault, "m-f3"), "m-f3");
  const archive = ReviewArchive.loadOrCreate(reviewEventsPath(vault, "m-f3"), "m-f3");
  const engine = rulesOnlyEngine("alias");
  try {
    const detection = await engine.detectText(BAD_TEXT);
    const session = new ReviewSession({ text: BAD_TEXT, detection, mode: "alias", ledger, archive });
    const snapshot = session.snapshot();
    // Candidate queue: visible in its entity group (ticket 29 groups the
    // checklist by 写法+角色, so the group label is the writing itself), honest
    // provenance badge, default action keep (panel 改判 via annotate).
    const view = snapshot.spans.find((s) => s.type === "id_card")!;
    assert.ok(view, "candidate must appear in the review panel spans");
    assert.equal(view.provenance, "checksumCandidate");
    assert.equal(view.reason, CHECKSUM_CANDIDATE_REASON);
    assert.equal(view.action, "keep");
    assert.equal(view.status, "active");
    assert.ok(
      snapshot.groups.some((g) => g.type === "id_card" && g.surface === view.surface && g.count === 1),
      "candidate joins its id_card entity group (writing + role)",
    );

    // Human decision: mask it — the reviewed plan renders the mask.
    session.annotate(view.index, "partialMask");
    const plan = session.buildPlan();
    assert.equal(plan.spans.length, 1);
    assert.equal(plan.spans[0]!.action, "partialMask");
    assert.equal(plan.spans[0]!.provenance, "checksumCandidate");
    assert.equal(plan.spans[0]!.reason, CHECKSUM_CANDIDATE_REASON);

    const applied = await engine.scrubText(BAD_TEXT, { plan });
    assert.ok(!applied.text.includes(ID_BAD), "human-masked candidate leaves the surface");
    assert.ok(applied.text.includes("110101********8888"));
    assert.equal(applied.receipt.spans[0]!.action, "partialMask");
    assert.equal(applied.receipt.spans[0]!.provenance, "checksumCandidate");
    assert.equal(applied.receipt.verify.status, "pass");
  } finally {
    await engine.dispose();
  }
});

// ─── 边界样态：候选让位于笃定命中（规则与模型），其他校验位家族不受影响 ──────

test("F3: a confirmed overlapping hit suppresses the candidate (longest wins)", () => {
  // A 19-digit luhn-valid bank card whose first 18 chars are the id-shaped
  // suspect: the confirmed bank_card hit wins, the candidate fills nothing.
  const card = [...Array(10).keys()]
    .map((d) => ID_BAD + String(d))
    .find((v) => luhnValid(v))!;
  const text = `银行卡号${card}转账`;
  const canon = loadCanon();
  const spans = scanCanon(text, canon, { checksumCandidates: true });
  assert.equal(spans.length, 1, "only the confirmed bank hit survives the overlap");
  const bank = spans[0]!;
  assert.equal(bank.type, "bank_card");
  assert.equal(text.slice(bank.start, bank.end), card);
  assert.equal(bank.reason, undefined);
});

test("F3: in the merge a candidate yields to a model span on an exact tie (rank 2 tail)", () => {
  const canon = loadCanon();
  const candidate = {
    start: 3,
    end: 21,
    type: "id_card",
    track: "keep" as const,
    provenance: "rule" as const,
    ruleId: "id.card.18",
    codeLabel: "身份证号",
    reason: CHECKSUM_CANDIDATE_REASON,
  };
  // Exact same span as the model's: the documented greedy is (start, longer
  // first, rank) — rank decides the tie and the model span wins.
  const nerSpan = { start: 3, end: 21, type: "PER", score: 0.9, entropy: 0.1 };
  const merged = mergeRuleAndNerSpans([candidate], [nerSpan], canon);
  assert.equal(merged.length, 1, "the model span wins the exact tie");
  assert.equal(merged[0]!.type, "name");
  // Winning an overlap is independent of the calibrated confidence tier.
  assert.equal(merged[0]!.provenance, "defaultMasked");
  assert.equal(merged[0]!.start, candidate.start);
  assert.equal(merged[0]!.end, candidate.end);
  assert.equal(merged[0]!.entropy, nerSpan.entropy);
  // Keep the confirmed-path assertion with a matching synthetic test identity.
  const modelSha256 = "a".repeat(64);
  const options = {modelSha256, calibration: {
    schema: "ner-entropy-calibration-v1" as const, qualified:true, modelSha256, rulesSha256:canon.sourceSha256,
    thresholds:{PER:{heldoutConfirmed:300,heldoutErrors:0,precisionLower95:0.99006,maxEntropy:0.2}},
  }};
  const confirmed = mergeRuleAndNerSpans([candidate], [nerSpan], canon, options);
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0]!.provenance, "modelConfirmed");
  assert.equal(confirmed[0]!.type, "name");
});

test("F3: other checksum families keep the silent reject (ruling scoped to GB11643)", () => {
  const canon = loadCanon();
  // Luhn-fail bank card with its guide context: no span, no candidate.
  assert.deepEqual(
    scanCanon("银行卡号4111111111111112", canon, { checksumCandidates: true }),
    [],
  );
  // USCC check char wrong: no span, no candidate.
  assert.deepEqual(
    scanCanon("统一社会信用代码91330106MA2ABC123X", canon, { checksumCandidates: true }),
    [],
  );
});

test("F3: candidates never suppress each other's confirmed neighbours (disjoint output)", () => {
  // Two suspects in one text: both candidates, disjoint, both keep-track.
  const text = `甲${ID_BAD}乙${ID_BAD}丙`;
  const canon = loadCanon();
  const spans = scanCanon(text, canon, { checksumCandidates: true });
  assert.equal(spans.length, 2);
  assert.ok(spans.every((s) => s.reason === CHECKSUM_CANDIDATE_REASON && s.track === "keep"));
  assert.ok(spans[0]!.end <= spans[1]!.start, "disjoint span list");
});

// ─── v42 冻结集出数：id 2/3 → 3/3（新数字如实记录）───────────────────────────

test("F3: v42 frozen set records id 3/3 — the checksum-mismatch gold is now a hit", () => {
  const result = runV42(false);
  assert.equal(result.id.hitCount, 3);
  assert.equal(result.id.groundTruthCount, 3);
  assert.equal(result.id.value, 1);
  assert.ok(result.id.hits.includes(`2:${ID_BAD}`), "doc-2 checksum-mismatch gold is hit");
  assert.deepEqual(result.id.misses, []);
  assert.equal(result.contact.hitCount, 15, "contact recall unchanged at 15/15");
  assert.equal(result.falsePositiveRate.value, 0, "keep-track candidates do not count as masking");
  assert.equal(result.pass, true);
});
