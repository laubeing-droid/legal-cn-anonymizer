// Ticket-3 NER pipeline tests. Synthetic material only — never real case data.
// Mechanism tests (segmenter, purity, continuation) are pure functions; the
// model-level tests run the real ner-cn-v3 slot through the ticket-3 pipeline
// and assert the acceptance fixture: 折行名不丢 (wrapped-line names must not
// be lost).

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { BertWordPieceTokenizer } from "../src/ner/tokenizer.ts";
import {
  BUDGET_TOKENS,
  RESCAN_NEIGHBORHOOD_CHARS,
  runNerPipeline,
} from "../src/ner/pipeline.ts";
import {
  boundaryNeighborhoodWindows,
  packRescanWindows,
  sentenceBoundaryOffsets,
  splitOverlong,
  splitSentences,
} from "../src/ner/segment.ts";
import { isPureEntity } from "../src/ner/purity.ts";
import { mergeContinuations } from "../src/ner/continuation.ts";
import { createEngine, assessDelivery } from "../src/engine.ts";
import { ReviewSession } from "../src/review/session.ts";
import { ReviewArchive } from "../src/review/archive.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import {
  createNerSession,
  decodeOffsetSpans,
} from "../src/ner/inference.ts";
import { resolveNerModelSource } from "../src/ner/model-source.ts";
import { mergeRuleAndNerSpans } from "../src/engine.ts";
import { loadCanon } from "../src/rules/canon.ts";
import { runRules } from "../src/rules/engine.ts";
import type { NerContext } from "../src/ner/pipeline.ts";

// Repo master model dir (models/ner-cn-v3): the same dir resolution walks to
// from src/ and dist/, asserted here once so tests fail loudly if moved.
const MASTER_DIR = resolveMasterDir();

function resolveMasterDir(): string {
  // tests run from packages/engine/test; master lives at repo-root/models
  const dir = join(import.meta.dirname, "..", "..", "..", "models", "ner-cn-v3");
  return dir;
}

let tokenizer: BertWordPieceTokenizer;

test("ner tokenizer: piece offsets map back onto the original text", () => {
  tokenizer ??= new BertWordPieceTokenizer(join(MASTER_DIR, "vocab.txt"), {
    doLowerCase: true,
    tokenizeChineseChars: true,
  });
  const text = "原告张三与被告Zhang Wei在北京市海淀区签订合同。";
  const encoded = tokenizer.encode(text, 512);
  assert.equal(encoded.tokens.length, encoded.pieceOffsets.length);
  for (let i = 0; i < encoded.tokens.length; i += 1) {
    const token = encoded.tokens[i]!;
    const [start, end] = encoded.pieceOffsets[i]!;
    if (token === "[CLS]" || token === "[SEP]" || token === "[UNK]") continue;
    const expected = token.startsWith("##") ? token.slice(2) : token;
    const surface = text.slice(start, end);
    assert.equal(
      surface.toLowerCase(),
      expected.toLowerCase(),
      `offsets for token ${i} (${token})`,
    );
  }
  // 张三 sits at offsets [2, 4): exact char positions, not token guesses.
  assert.deepEqual(encoded.pieceOffsets[3], [2, 3]);
});

test("ner segmenter: 句切分 on 。！？；+ newline with exact offsets", () => {
  const text = "原告张三起诉。被告李四答辩；\n第三人述称！事实如右？";
  const segments = splitSentences(text);
  const surfaces = segments.map((s) => text.slice(s.start, s.end));
  assert.deepEqual(surfaces, [
    "原告张三起诉。",
    "被告李四答辩；",
    "\n",
    "第三人述称！",
    "事实如右？",
  ].filter((s) => s.trim().length > 0));
  // Offsets re-slice exactly (delimiter attached to the segment it ends).
  for (const segment of segments) {
    assert.equal(segment.text, text.slice(segment.start, segment.end));
  }
});

test("ner segmenter: 512 超长前向切点回退 packs forward on secondary cuts", () => {
  tokenizer ??= new BertWordPieceTokenizer(join(MASTER_DIR, "vocab.txt"), {
    doLowerCase: true,
    tokenizeChineseChars: true,
  });
  const countTokens = (t: string): number => tokenizer.tokenizePieces(t).length;
  // ~600 CJK chars with commas: forward packing on ，cut points, every packed
  // segment stays within budget.
  const clause = "原告与被告就房屋租赁合同的履行情况进行了充分的举证质证，";
  const long = clause.repeat(25); // 25 clauses, no sentence delimiter
  assert.ok(countTokens(long) > BUDGET_TOKENS);
  const packed = splitOverlong({ start: 0, end: long.length, text: long }, BUDGET_TOKENS, countTokens);
  assert.ok(packed.length >= 2, `expected >=2 packed segments, got ${packed.length}`);
  for (const segment of packed) {
    assert.equal(segment.text, long.slice(segment.start, segment.end));
    assert.ok(
      countTokens(segment.text) <= BUDGET_TOKENS,
      `packed segment exceeds budget: ${countTokens(segment.text)}`,
    );
  }
  // Union of packed segments covers the whole sentence exactly.
  let covered = 0;
  for (const segment of packed) covered += segment.end - segment.start;
  assert.equal(covered, long.length);
});

test("ner segmenter: over-budget hard cut without secondary cut points", () => {
  tokenizer ??= new BertWordPieceTokenizer(join(MASTER_DIR, "vocab.txt"), {
    doLowerCase: true,
    tokenizeChineseChars: true,
  });
  const countTokens = (t: string): number => tokenizer.tokenizePieces(t).length;
  const solid = "字".repeat(1200); // no delimiter at all
  const packed = splitOverlong({ start: 0, end: solid.length, text: solid }, BUDGET_TOKENS, countTokens);
  assert.ok(packed.length >= 3);
  for (const segment of packed) {
    assert.ok(countTokens(segment.text) <= BUDGET_TOKENS);
  }
  const covered = packed.reduce((sum, s) => sum + (s.end - s.start), 0);
  assert.equal(covered, solid.length);
});

test("ner segmenter: long-document chunks preserve source offsets after the first sentence", () => {
  tokenizer ??= new BertWordPieceTokenizer(join(MASTER_DIR, "vocab.txt"), {
    doLowerCase: true,
    tokenizeChineseChars: true,
  });
  const countTokens = (part: string): number => tokenizer.tokenizePieces(part).length;
  const text = `${"本院查明".repeat(25)}。${"事实".repeat(40)}林晓梅${"证据".repeat(270)}陈小禾`;
  const sentence = splitSentences(text)[1]!;
  assert.ok(sentence.start > 0);
  assert.ok(countTokens(sentence.text) > BUDGET_TOKENS);

  const packed = splitOverlong(sentence, BUDGET_TOKENS, countTokens);
  let nextStart = sentence.start;
  for (const segment of packed) {
    assert.equal(segment.start, nextStart);
    assert.equal(segment.text, text.slice(segment.start, segment.end));
    assert.ok(countTokens(segment.text) <= BUDGET_TOKENS);
    nextStart = segment.end;
  }
  assert.equal(nextStart, sentence.end);
});

test("ner segmenter: boundary-neighborhood windows sit only on segmentation cuts (ticket F5, 台账 A11)", () => {
  // A long delimiter-free stretch (commas only — not a sentence boundary):
  // the converged scan surface must leave its interior unwindowed.
  const stretch = "事实，".repeat(70); // 210 chars, no 。！？；\n
  const text = `原告张三起诉。${stretch}被告李四答辩。`;
  const boundaries = sentenceBoundaryOffsets(text);
  assert.deepEqual(boundaries, [7, 7 + stretch.length + 7]);
  const windows = boundaryNeighborhoodWindows(
    text,
    BUDGET_TOKENS,
    RESCAN_NEIGHBORHOOD_CHARS,
    boundaries,
  );
  // Every window straddles at least one cut, stays within the named width,
  // and re-slices exactly.
  for (const window of windows) {
    assert.ok(window.end - window.start <= RESCAN_NEIGHBORHOOD_CHARS);
    assert.equal(window.text, text.slice(window.start, window.end));
    assert.ok(
      boundaries.some((b) => b > window.start && b <= window.end),
      `window [${window.start},${window.end}) covers no segmentation cut`,
    );
  }
  // Converged surface: one window per cut, each reaching at most half the
  // named width into the delimiter-free stretch — its interior is never
  // scanned.
  assert.equal(windows.length, 2);
  assert.ok(
    windows[0]!.end <= 7 + RESCAN_NEIGHBORHOOD_CHARS / 2,
    `first window must hug the first cut: end=${windows[0]!.end}`,
  );
  assert.ok(
    windows[1]!.start >= 7 + stretch.length - RESCAN_NEIGHBORHOOD_CHARS / 2,
    `second window must hug the second cut: start=${windows[1]!.start}`,
  );
  assert.ok(
    windows.every((w) => w.end <= 100 || w.start >= 160),
    `stretch interior [100,160) must stay unwindowed: ${JSON.stringify(windows.map((w) => [w.start, w.end]))}`,
  );
  const scanned = windows.reduce((sum, w) => sum + (w.end - w.start), 0);
  assert.ok(scanned < text.length, `scanned=${scanned} must stay below doc length=${text.length}`);
});

test("ner segmenter: cut-split entity is seen whole inside one neighborhood window (ticket F5)", () => {
  // The wrap cut falls mid-name; the window around the line-break boundary
  // carries the whole name (the A11 guarantee the whole-document pass used to
  // provide, at a converged scan surface).
  const text = "本院经审理查明，甲公司委托代理人为北京宏图科技有\n限公司职员，负责对接工程结算事宜。";
  const windows = boundaryNeighborhoodWindows(
    text,
    BUDGET_TOKENS,
    RESCAN_NEIGHBORHOOD_CHARS,
    sentenceBoundaryOffsets(text),
  );
  assert.ok(
    windows.some((w) => w.text.includes("北京宏图科技有\n限公司")),
    `no window sees the wrapped name whole; windows=${JSON.stringify(windows.map((w) => w.text))}`,
  );
});

test("ner segmenter: declared page seams are boundaries too (ticket F5)", () => {
  // No delimiter in the text — only the declared seam offset opens a window.
  const text = "北京宏图科技有限公司";
  const windows = boundaryNeighborhoodWindows(
    text,
    BUDGET_TOKENS,
    RESCAN_NEIGHBORHOOD_CHARS,
    [5],
  );
  assert.equal(windows.length, 1);
  assert.equal(windows[0]!.text, text, "the clipped seam window covers the whole short name");
});

test("ner segmenter: window width is the adjustable named constant (ticket F5)", () => {
  const text = `${"一".repeat(30)}。${"一".repeat(30)}。`;
  const boundaries = sentenceBoundaryOffsets(text);
  assert.deepEqual(boundaries, [31, 62]);
  const narrow = boundaryNeighborhoodWindows(text, BUDGET_TOKENS, 20, boundaries);
  const wide = boundaryNeighborhoodWindows(text, BUDGET_TOKENS, 400, boundaries);
  for (const window of narrow) assert.ok(window.end - window.start <= 20);
  // Budget clamp: an over-wide call can never exceed the token budget.
  for (const window of wide) assert.ok(window.end - window.start <= BUDGET_TOKENS);
  const scanned = (ws: ReturnType<typeof boundaryNeighborhoodWindows>) =>
    ws.reduce((sum, w) => sum + (w.end - w.start), 0);
  assert.ok(scanned(narrow) < scanned(wide), "narrow width must scan less than wide width");
});

test("ner segmenter: clustered boundaries share one window (containment dedupe)", () => {
  const text = "甲。乙。丙。丁。戊。己。庚。辛。";
  const boundaries = sentenceBoundaryOffsets(text);
  assert.equal(boundaries.length, 8);
  const windows = boundaryNeighborhoodWindows(
    text,
    BUDGET_TOKENS,
    RESCAN_NEIGHBORHOOD_CHARS,
    boundaries,
  );
  assert.ok(windows.length < boundaries.length, `windows=${windows.length} boundaries=${boundaries.length}`);
});

test("dense rescans keep every neighborhood whole without crossing gaps or spreadsheet cells", () => {
  const paragraph = "履行期限。\n交接清单。\n".repeat(26);
  const text = paragraph + "单元格之间的定位信息" + paragraph;
  const regions = [{start:0,end:paragraph.length},{start:text.length-paragraph.length,end:text.length}];
  const windows = boundaryNeighborhoodWindows(text, 510, 120, sentenceBoundaryOffsets(text), regions);
  const original = structuredClone(windows);
  const packed = packRescanWindows(text, windows);
  assert.ok(packed.length < windows.length);
  assert.deepEqual(windows, original);
  for (const w of windows) assert.ok(packed.some(p => p.start <= w.start && p.end >= w.end));
  for (const p of packed) {
    assert.ok(regions.some(r => r.start <= p.start && p.end <= r.end));
    assert.equal(p.text, text.slice(p.start, p.end));
    assert.ok(p.text.length <= BUDGET_TOKENS);
  }
  const hangul = "각".repeat(220);
  const cuts = boundaryNeighborhoodWindows(hangul, 510, 120, [60,120]);
  assert.deepEqual(packRescanWindows(hangul, cuts), cuts);
});

test("ner purity gate: rejects mis-spans, keeps legitimate surfaces", () => {
  // PER
  assert.equal(isPureEntity("PER", "张三"), true);
  assert.equal(isPureEntity("PER", "欧阳娜娜"), true);
  assert.equal(isPureEntity("PER", "买买提·艾力"), true, "middle dot is a legit name char");
  assert.equal(isPureEntity("PER", "Zhang Wei"), true, "pinyin/foreign names stay in scope");
  assert.equal(isPureEntity("PER", "张"), false, "single char is noise");
  assert.equal(isPureEntity("PER", "张3三"), false, "digits are not name chars");
  assert.equal(isPureEntity("PER", "张，三"), false, "interior punctuation marks a mis-span");
  assert.equal(isPureEntity("PER", "张".repeat(26)), false, "over-length cap");
  // ORG
  assert.equal(isPureEntity("ORG", "北京宏图科技有限公司"), true);
  assert.equal(isPureEntity("ORG", "有限公司"), true);
  assert.equal(isPureEntity("ORG", "公司，有限"), false);
  assert.equal(isPureEntity("ORG", "甲"), false);
  // address
  assert.equal(isPureEntity("address", "江州市临江区幸福路88号三栋二单元"), true);
  assert.equal(isPureEntity("address", "幸福路88号。"), false);
  // unknown class never passes
  assert.equal(isPureEntity("LOC", " anywhere "), false);
});

test("ner continuation: 两完整名隔单换行不合并 (ticket F4 tightened criterion)", () => {
  // Both fragments pass the purity gate alone — each is already a complete
  // name — so a single line break between them is not a wrap artifact.
  const text = "甲处张晓\n明月乙处";
  const result = mergeContinuations(
    [
      { start: 2, end: 4, type: "PER" },
      { start: 5, end: 7, type: "PER" },
    ],
    text,
  );
  assert.equal(result.mergedCount, 0, "two complete names must not merge");
  assert.deepEqual(result.spans, [
    { start: 2, end: 4, type: "PER" },
    { start: 5, end: 7, type: "PER" },
  ]);
});

test("ner continuation: 真折行名仍合并 — single-char wrap fragments merge (ticket F4)", () => {
  // 姓在行尾、名在行首: "张" ends the line, "伟" starts the next one. Each
  // fragment fails the purity gate alone (single char); the concatenated
  // surface 张伟 passes → merge.
  const text = "原告张\n伟与被告签订合同。";
  const result = mergeContinuations(
    [
      { start: 2, end: 3, type: "PER" },
      { start: 4, end: 5, type: "PER" },
    ],
    text,
  );
  assert.equal(result.mergedCount, 1);
  assert.deepEqual(result.spans, [{ start: 2, end: 5, type: "PER" }]);
  assert.equal(isPureEntity("PER", "张伟"), true);
});

test("ner continuation: mixed pair (one complete + one impure fragment) does not merge (ticket F4 literal gate)", () => {
  // The ruling merges only when both fragments fail the gate alone. A pair
  // with one complete fragment is not the named true-wrap shape; the wrapped
  // name is still caught whole by the boundary-neighborhood second pass
  // (ledger A11) — the wrap's line break is a segmentation cut.
  const text = "原告林晓\n梅与被告签订合同。";
  const result = mergeContinuations(
    [
      { start: 2, end: 4, type: "PER" }, // 林晓 — pure alone
      { start: 5, end: 6, type: "PER" }, // 梅 — impure alone
    ],
    text,
  );
  assert.equal(result.mergedCount, 0);
  assert.equal(result.spans.length, 2);
});

test("ner continuation: no merge across punctuation gaps or blank lines", () => {
  // Single-char fragments so the gap gates are what refuse the stitch (the
  // tightened purity criterion would pass both pairs).
  const commaText = "甲处张，伟乙处";
  const commaResult = mergeContinuations(
    [
      { start: 2, end: 3, type: "PER" },
      { start: 4, end: 5, type: "PER" },
    ],
    commaText,
  );
  assert.equal(commaResult.mergedCount, 0);
  assert.equal(commaResult.spans.length, 2);

  const blankText = "甲处张\n\n伟乙处";
  const blankResult = mergeContinuations(
    [
      { start: 2, end: 3, type: "PER" },
      { start: 5, end: 6, type: "PER" },
    ],
    blankText,
  );
  assert.equal(blankResult.mergedCount, 0, "blank line is a paragraph break, not a wrap");
});

test("ner continuation: 跨页缝合 — seam stitch under the tightened criterion (ticket F4)", () => {
  // 跨页缝合同判据: a true wrap whose fragments each fail the purity gate
  // alone stitches at a declared seam; two complete fragments at a declared
  // seam stay separate.
  const seamResult = mergeContinuations(
    [
      { start: 0, end: 1, type: "PER" },
      { start: 1, end: 2, type: "PER" },
    ],
    "张伟",
    { seams: [1] },
  );
  assert.equal(seamResult.mergedCount, 1);
  assert.deepEqual(seamResult.spans, [{ start: 0, end: 2, type: "PER" }]);

  // Without the seam declaration the zero-gap stitch must not fire.
  const noSeam = mergeContinuations(
    [
      { start: 0, end: 1, type: "PER" },
      { start: 1, end: 2, type: "PER" },
    ],
    "张伟",
  );
  assert.equal(noSeam.mergedCount, 0);

  // Same criterion at seams: two complete fragments (each pure alone) are two
  // entities and stay separate.
  const twoComplete = mergeContinuations(
    [
      { start: 0, end: 2, type: "PER" },
      { start: 2, end: 4, type: "PER" },
    ],
    "张晓明月",
    { seams: [2] },
  );
  assert.equal(twoComplete.mergedCount, 0);

  // Behavior change on the pre-F4 fixture: the org halves 北京宏图科技有 /
  // 限公司 each pass the gate alone, so the seam stitch now refuses them; the
  // whole name is still caught by the boundary-neighborhood second pass
  // (ledger A11) — the declared seam offset is a boundary the rescan windows.
  const orgHalves = mergeContinuations(
    [
      { start: 0, end: 8, type: "ORG" },
      { start: 8, end: 10, type: "ORG" },
    ],
    "北京宏图科技有限公司",
    { seams: [8] },
  );
  assert.equal(orgHalves.mergedCount, 0);
});

test("engine merge: deterministic rule hits win overlaps, NER fills the rest", () => {
  const canon = loadCanon();
  const ruleSpans = runRules("联系电话13812345678。");
  const phone = ruleSpans.find((s) => s.type === "phone")!;
  const nerSpans = [
    // Same range as the phone rule: the rule must win (rank, then sort order).
    { start: phone.start, end: phone.end, type: "address" },
    // Free-standing NER span fills in.
    { start: 20, end: 23, type: "PER" },
  ];
  const merged = mergeRuleAndNerSpans(ruleSpans, nerSpans, canon);
  const phoneSpan = merged.find((s) => s.start === phone.start && s.end === phone.end)!;
  assert.equal(phoneSpan.provenance, "ruleOverride");
  const ner = merged.find((s) => s.provenance === "modelConfirmed" || s.provenance === "defaultMasked")!;
  assert.equal(ner.type, "name", "PER maps to the name category");
  assert.equal(ner.track, "replace");
});

// ── model-level tests (real ner-cn-v3 slot, ticket-3 pipeline) ──────────────

let ctxPromise: Promise<NerContext> | null = null;

async function nerContext(): Promise<NerContext> {
  ctxPromise ??= (async () => {
    const source = await resolveNerModelSource({ masterDir: MASTER_DIR });
    const { readFileSync } = await import("node:fs");
    const manifest = JSON.parse(
      readFileSync(join(source.dir, "manifest.json"), "utf8"),
    ) as { labels: { id2label: Record<string, string> } };
    tokenizer ??= new BertWordPieceTokenizer(join(source.dir, "vocab.txt"), {
      doLowerCase: true,
      tokenizeChineseChars: true,
    });
    const session = await createNerSession(source.dir);
    return {
      session,
      tokenizer,
      id2label: manifest.labels.id2label,
      modelSource: source.origin,
      modelReleaseTag: source.modelReleaseTag,
    };
  })();
  return ctxPromise;
}

test("ner pipeline: plain sentence yields exact-offset PER spans", async () => {
  const text = "原告张三与被告李四在房屋租赁合同上签字确认。";
  const { spans } = await runNerPipeline(text, await nerContext());
  const surfaces = spans.map((s) => text.slice(s.start, s.end));
  assert.ok(spans.length >= 2, `expected PER spans, got ${JSON.stringify(spans)}`);
  assert.ok(surfaces.includes("张三"));
  assert.ok(surfaces.includes("李四"));
  for (const span of spans) {
    assert.ok(
      span.type === "PER" || span.type === "ORG" || span.type === "address",
      "NER stays on the three model classes",
    );
  }
});

test("ner pipeline: 折行名不丢 — wrapped org name survives the line break", async () => {
  // The wrap point falls mid-name; the boundary-neighborhood rescan (the line
  // break is a segmentation cut) sees the name whole (whitespace between CJK
  // chars is invisible to this tokenizer).
  const text = "本院经审理查明，甲公司委托代理人为北京宏图科技有\n限公司职员，负责对接工程结算事宜。";
  const { spans, meta } = await runNerPipeline(text, await nerContext());
  const wrapped = spans.find(
    (s) => text.slice(s.start, s.end).replace(/\n/g, "") === "北京宏图科技有限公司",
  );
  assert.ok(wrapped, `wrapped org name lost; spans=${JSON.stringify(spans)}`);
  assert.ok(meta.pass2 !== null, "second pass ran");
});

test("ner pipeline: 折行名不丢 — wrapped person name survives the line break", async () => {
  const text = "本院经审理查明，原告林晓\n梅与被告签订房屋买卖合同，价款已付清。";
  const { spans } = await runNerPipeline(text, await nerContext());
  const wrapped = spans.find(
    (s) => text.slice(s.start, s.end).replace(/\n/g, "") === "林晓梅",
  );
  assert.ok(wrapped, `wrapped person name lost; spans=${JSON.stringify(spans)}`);
  assert.equal(wrapped!.type, "PER");
});

test("ner pipeline: second pass can be disabled (meta reports null)", async () => {
  const text = "原告张三与被告李四在合同上签字。";
  const { meta } = await runNerPipeline(text, await nerContext(), {
    secondPass: false,
  });
  assert.equal(meta.pass2, null);
});

test("ner pipeline: long-document rescan recovers the exact name span across a hard cut", async () => {
  const name = "林晓梅";
  const start = BUDGET_TOKENS - 1;
  const text = `${"据".repeat(start)}${name}${"事实".repeat(40)}`;

  const { spans, meta } = await runNerPipeline(text, await nerContext());

  assert.equal(meta.pass1.segments, 2);
  assert.equal(meta.pass2?.windows, 1);
  assert.ok(
    spans.some((span) => span.start === start && span.end === start + name.length && span.type === "PER"),
    `expected the full cross-cut name, got ${JSON.stringify(spans)}`,
  );
});

test("ner pipeline: batch 16 splits long documents into multiple batches", async () => {
  // 40 distinct segments (>16): identical texts infer once per call via the
  // per-call memo (波3 性能整改), so batching needs distinct sentences to engage.
  const text = Array.from(
    { length: 40 },
    (_, i) => `原告张三与被告李四因租赁合同纠纷${i}号案向本院提起诉讼。`,
  ).join("");
  const { meta } = await runNerPipeline(text, await nerContext());
  assert.ok(meta.pass1.segments >= 16, `segments=${meta.pass1.segments}`);
  assert.ok(meta.pass1.batches >= 2, `batches=${meta.pass1.batches}`);
});

test("engine scrubText: NER joins the pipeline, receipt records model source", async () => {
  const engine = createEngine({ mode: "alias" });
  try {
    const text = "原告张三与被告李四签订合同，联系电话13812345678。";
    const result = await engine.scrubText(text);
    assert.equal(result.receipt.ner.available, true, JSON.stringify(result.receipt.ner));
    if (result.receipt.ner.available) {
      assert.ok(["vault", "master"].includes(result.receipt.ner.modelSource));
    }
    const modelSpans = result.receipt.spans.filter(
      (s) => s.provenance === "modelConfirmed" || s.provenance === "defaultMasked",
    );
    assert.ok(modelSpans.length >= 2, "model spans present");
    assert.ok(modelSpans.every((s) => s.type === "name" || s.type === "org_suffix" || s.type === "address_label"));
    // Until calibration qualifies, unattended drafts hide both names.
    assert.ok(!result.text.includes("张三") && !result.text.includes("李四"));
    assert.ok(!result.text.includes("13812345678"));
    assert.ok(result.text.includes("<手机号"));
    assert.equal(assessDelivery(result.receipt).status, "review_required");
    assert.equal(result.receipt.counts.code, 1);
    assert.ok(modelSpans.every(s => s.provenance === "defaultMasked" && s.action === "fullMask" && !s.reversible));

    // Alias mode still offers role-specific, reversible names to the reviewer.
    const ledger = new CodeLedger("reviewed-alias");
    const session = new ReviewSession({text, mode:"alias", detection:await engine.detectText(text), ledger,
      archive: ReviewArchive.loadOrCreate(null, ledger.matterId)});
    assert.throws(() => session.assertReviewComplete(), /review_confirmation_required/);
    for (const hit of session.snapshot().spans) session.confirm(hit.index);
    session.assertReviewComplete();
    const reviewed = await engine.scrubText(text, {ledger,plan:session.buildPlan()});
    assert.ok(reviewed.text.includes("<原告"));
    assert.ok(reviewed.text.includes("<被告"));
    assert.ok(reviewed.text.includes("<手机号"));
    assert.ok(reviewed.receipt.counts.code >= 2);
    assert.equal(reviewed.receipt.verify.status,"pass");
    assert.equal(ledger.restore(reviewed.text).text,text);
    // Receipt never carries original surfaces.
    const receiptJson = JSON.stringify(result.receipt);
    assert.ok(!receiptJson.includes("张三"));
    assert.ok(!receiptJson.includes("13812345678"));
  } finally {
    await engine.dispose();
  }
});

test("engine scrubText: 折行名不丢 end to end through the engine", async () => {
  const engine = createEngine({ mode: "alias" });
  try {
    const text = "本院经审理查明，甲公司委托代理人为北京宏图科技有\n限公司职员，负责对接工程结算事宜。";
    const result = await engine.scrubText(text);
    const sanitizedWithoutBreaks = result.text.replace(/\n/g, "");
    assert.ok(!sanitizedWithoutBreaks.includes("北京宏图科技有限公司"), "wrapped name survived into the output");
    const replaced = result.receipt.spans.find(
      (s) =>
        (s.provenance === "modelConfirmed" || s.provenance === "defaultMasked") &&
        text.slice(s.start, s.end).replace(/\n/g, "") === "北京宏图科技有限公司",
    );
    assert.ok(replaced, "the wrapped org span was recognized and replaced");
  } finally {
    await engine.dispose();
  }
});

test("engine scrubText: model unavailable fails closed, rules still apply", async () => {
  const engine = createEngine({
    mode: "partial",
    ner: {
      modelDir: "nonexistent/model/dir/for/fail-closed-tests",
      vaultRoot: "nonexistent/vault/for/fail-closed-tests",
    },
  });
  try {
    const text = "联系电话13812345678。";
    const result = await engine.scrubText(text);
    assert.deepEqual(result.receipt.ner, { available: false, reason: "model_unavailable" });
    assert.ok(result.text.includes("138****5678"), "rules-only path keeps working");
    assert.equal(result.receipt.spans.every((s) => s.provenance === "ruleOverride"), true);
  } finally {
    await engine.dispose();
  }
});

test("ner inference: decodeOffsetSpans reconstructs exact ranges", () => {
  tokenizer ??= new BertWordPieceTokenizer(join(MASTER_DIR, "vocab.txt"), {
    doLowerCase: true,
    tokenizeChineseChars: true,
  });
  const text = "原告张三诉被告李四。";
  const encoded = tokenizer.encode(text, 512);
  const labels = encoded.tokens.map((t) =>
    t === "张" ? "B-PER" : t === "三" || t === "四" ? "I-PER" : t === "李" ? "B-PER" : "O",
  );
  const spans = decodeOffsetSpans(encoded.tokens, labels, encoded.pieceOffsets);
  assert.deepEqual(
    spans.map((s) => ({ label: s.label, surface: text.slice(s.start, s.end) })),
    [
      { label: "PER", surface: "张三" },
      { label: "PER", surface: "李四" },
    ],
  );
});

test("repeated matter uses only unchanged NER batches and never reuses review decisions", async () => {
  const ledger = new CodeLedger("cache-test");
  const engine = createEngine({ ledger });
  const text = "原告张三与被告李四签订合同，联系电话13812345678。";
  try {
    const first = await engine.scrubText(text);
    assert.ok(first.receipt.nerMeta!.pass1.batches > 0);
    const before = structuredClone(first.receipt.spans);
    first.receipt.spans.length = 0;
    const again = await engine.scrubText(text);
    assert.deepEqual(again.receipt.spans, before);
    assert.equal(again.text, first.text);
    assert.equal(again.receipt.nerMeta!.pass1.batches, 0);
    assert.ok(again.receipt.nerMeta!.reusedBatches! > 0);
    assert.equal(assessDelivery(again.receipt).status, "review_required");
    const edit = await engine.scrubText(text.replace("李四", "王五"));
    assert.ok(edit.receipt.nerMeta!.pass1.batches > 0);
    assert.ok(!edit.text.includes("王五"));
    const outside = await engine.scrubText(text, { ledger: new CodeLedger("other") });
    assert.ok(outside.receipt.nerMeta!.pass1.batches > 0);
    assert.equal(outside.receipt.nerMeta!.reusedBatches, undefined);
  } finally { await engine.dispose(); }
  const restart = createEngine({ ledger });
  try {
    const first = await restart.scrubText(text);
    assert.ok(first.receipt.nerMeta!.pass1.batches > 0);
    assert.equal(first.receipt.nerMeta!.reusedBatches, 0);
  } finally { await restart.dispose(); }
});

test("avoid padding fifteen field headings to a long paragraph without losing either end", async () => {
  const headings = Array.from({length:15}, (_,i) => "栏目" + i).join("\n");
  const text = headings + "\n原告张三主张，" + "交付场地及清理相关费用，".repeat(18) + "由被告李四支付。";
  const {spans, meta} = await runNerPipeline(text, await nerContext());
  assert.equal(meta.pass1.segments, 16);
  assert.equal(meta.pass1.batches, 2);
  for (const name of ["张三", "李四"]) {
    assert.ok(spans.some(s => s.type === "PER" && text.slice(s.start, s.end) === name));
  }
  await assert.rejects(runNerPipeline(text, await nerContext(), {batch:0}), /ner_batch_size/);
});
