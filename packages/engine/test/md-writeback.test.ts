// Ticket-11 MD anchor writeback tests (aggregated ledger row B5): the anchor
// roundtrip over a synthetic MD fixture (sanitize -> anchored MD -> restore =
// original), the MD export residual check trigger cases (fresh-rule leak and
// ledger-surface leak both block), and the visual-draft fallback path when
// the MD export of a pseudonym draft fails. Synthetic material only — never
// real case data.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createEngine } from "../src/index.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import {
  deliverMd,
  mdFenceDelimiters,
  nearestSafeAnchorOffset,
  restoreMd,
  scanMdFences,
  scanMdInlineUnsafeZones,
  scrubMd,
  verifyMdExport,
} from "../src/writeback/md.ts";

// Synthetic surfaces (the id carries a valid GB 11643 check digit — the
// merged canon enforces the checksum; same invented values as the
// delivery-check suite).
const PHONE = "13812345678";
const PHONE2 = "13900139000";
const PHONE3 = "13777778888";
const ID = "110105199003074210";

const MD_FIXTURE = [
  "# 租赁合同摘要",
  "",
  `承租人联系电话${PHONE}，证件号${ID}。`,
  "",
  "```text",
  `代码块内电话${PHONE2}`,
  "```",
  "",
  "案号（2026）海民初1024号。",
  "",
].join("\n");

// ── fence scanner (fence protection mechanism) ───────────────────────────────

test("md fences: segment offsets, delimiter order, unclosed fence to EOF", () => {
  const text = "a\n```js\ncode\n```\nb\n~~~\nunclosed";
  const fences = scanMdFences(text);
  assert.equal(fences.length, 2);
  assert.equal(text.slice(fences[0]!.start, fences[0]!.end), "```js\ncode\n```\n");
  assert.equal(fences[0]!.char, "`");
  assert.equal(fences[1]!.char, "~");
  assert.equal(fences[1]!.start, text.indexOf("~~~"));
  assert.equal(fences[1]!.end, text.length, "unclosed fence runs to EOF");
  assert.deepEqual(mdFenceDelimiters(text), ["```js", "```", "~~~"]);
  // fence-free text: no segments, no delimiters
  assert.deepEqual(scanMdFences("没有围栏的普通文本"), []);
  assert.deepEqual(mdFenceDelimiters(""), []);
});

// ── acceptance 1: synthetic MD fixture anchor roundtrip ─────────────────────

test("md anchor roundtrip: alias scrub -> anchored md -> restore = original", async () => {
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const result = await scrubMd(MD_FIXTURE, engine);
    // prose replacements carry anchors; fence content is sanitized but not
    // anchored (fence protection); the keep-track case number is untouched.
    assert.equal(result.anchorsInjected, 2);
    assert.equal(result.anchorsSkippedInFence, 1);
    assert.equal(result.fences, 1);
    assert.ok(result.md.includes("<!--lca:1-->"), "anchors written back");
    assert.ok(result.md.includes("<!--lca:2-->"));
    assert.equal((result.md.match(/<!--lca:\d+-->/g) ?? []).length, 2);
    // anchors map back to the input-text offsets of their occurrences
    assert.equal(result.anchors[0]!.seq, 1);
    assert.equal(result.anchors[0]!.start, MD_FIXTURE.indexOf(PHONE));
    assert.equal(result.anchors[0]!.end, MD_FIXTURE.indexOf(PHONE) + PHONE.length);
    assert.equal(result.anchors[1]!.seq, 2);
    assert.equal(result.anchors[1]!.start, MD_FIXTURE.indexOf(ID));
    assert.equal(result.anchors[1]!.end, MD_FIXTURE.indexOf(ID) + ID.length);
    // fence delimiter lines survive byte-exact
    assert.deepEqual(mdFenceDelimiters(result.md), mdFenceDelimiters(MD_FIXTURE));
    assert.ok(result.md.includes("```text"));
    // fence content is sanitized too (no leak through the fence)
    assert.ok(!result.md.includes(PHONE2));
    assert.ok(!result.md.includes(PHONE));
    // keep track (案号) stays byte-exact and gets no anchor
    assert.ok(result.md.includes("案号（2026）海民初1024号"));
    // MD export residual check passes on the clean artifact
    assert.equal(result.residual.status, "pass");
    assert.equal(result.residual.ruleResidual, 0);
    assert.equal(result.residual.ledgerSurfaceResidual, 0);
    // roundtrip: strip anchors + resolve codes -> the original byte-exact
    const back = restoreMd(result.md, result.ledger);
    assert.equal(back.text, MD_FIXTURE);
    assert.equal(back.restored, 3, "prose phone + id + fence phone resolve");
    assert.equal(back.anchorsStripped, 2);
    assert.deepEqual(back.leftover, []);
  } finally {
    await engine.dispose();
  }
});

test("md anchors: mask mode replacements carry anchors; restore keeps masks", async () => {
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubMd(MD_FIXTURE, engine);
    assert.ok(result.md.includes("138****5678"), "partial mask rendered");
    assert.ok(result.md.includes("<!--lca:1-->"), "mask sites anchored too");
    assert.equal(result.anchorsInjected, 2);
    assert.equal(result.anchorsSkippedInFence, 1);
    assert.equal(result.residual.status, "pass");
    // masks are irreversible at type level: restore strips anchors and
    // resolves nothing
    const back = restoreMd(result.md, result.ledger);
    assert.equal(back.restored, 0);
    assert.equal(back.anchorsStripped, 2);
    assert.ok(back.text.includes("138****5678"));
    assert.ok(!back.text.includes(PHONE));
  } finally {
    await engine.dispose();
  }
});

// ── acceptance 2: MD export residual check trigger cases ────────────────────

test("md export residual check: fresh-rule leak and ledger-surface leak both block", async () => {
  const ledger = new CodeLedger();
  const engine = createEngine({ mode: "alias", ner: false, ledger });
  let result;
  try {
    result = await scrubMd(MD_FIXTURE, engine, { ledger });
  } finally {
    await engine.dispose();
  }
  assert.equal(result.residual.status, "pass");
  // (a) conversion-defect class: a fresh surface the sanitizer never saw
  // leaks into the exported text.
  const fresh = verifyMdExport(result.md + `\n备用电话${PHONE3}。`, ledger);
  assert.equal(fresh.status, "blocked");
  assert.ok(fresh.ruleResidual >= 1, `ruleResidual=${fresh.ruleResidual}`);
  assert.equal(fresh.ledgerSurfaceResidual, 0);
  // (b) a ledger-known writing re-enters the exported text.
  const known = verifyMdExport(result.md + `\n旧号码${PHONE}`, ledger);
  assert.equal(known.status, "blocked");
  assert.ok(
    known.ledgerSurfaceResidual >= 1,
    `ledgerSurfaceResidual=${known.ledgerSurfaceResidual}`,
  );
  // (c) delivery refuses a blocked export outright.
  await assert.rejects(
    deliverMd(
      { text: `联系电话${PHONE}。` },
      {
        // stub: an export pass that produced residue (no sanitize happened)
        async scrubText(text: string) {
          return {
            text,
            receipt: { spans: [], mode: "alias" },
            ledger: new CodeLedger(),
          };
        },
      },
    ),
    /md_delivery_blocked/,
  );
});

// ── acceptance 3: visual-draft fallback when the MD export fails ────────────

test("md delivery: no usable text layer -> visual fallback (markdown_unavailable)", async () => {
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const visual = new Uint8Array([1, 2, 3, 4]);
    const out = await deliverMd({ text: "", visual, visualKind: "pdf" }, engine);
    assert.equal(out.delivered, "visual");
    assert.equal(out.fallbackReason, "markdown_unavailable");
    assert.equal(out.visual, visual);
    assert.equal(out.visualKind, "pdf");
    // a scanned draft (null text layer) takes the same path
    const scanned = await deliverMd({ text: null, visual, visualKind: "png" }, engine);
    assert.equal(scanned.delivered, "visual");
  } finally {
    await engine.dispose();
  }
});

test("md delivery: a failing MD export falls back to the visual draft; no fallback -> fail closed", async () => {
  const boom = {
    async scrubText() {
      throw new Error("md_runtime_failed");
    },
  };
  const visual = new Uint8Array([9, 8, 7]);
  const out = await deliverMd({ text: MD_FIXTURE, visual, visualKind: "png" }, boom);
  assert.equal(out.delivered, "visual");
  assert.equal(out.fallbackReason, "markdown_unavailable");
  assert.equal(out.visual, visual);
  // no visual artifact kept -> the failure surfaces, nothing is invented
  await assert.rejects(
    deliverMd({ text: MD_FIXTURE }, boom),
    /md_runtime_failed/,
  );
  await assert.rejects(
    deliverMd({ text: "" }, boom),
    /md_delivery_no_visual_fallback/,
  );
});

// ── unclosed fence to EOF: a replaced site at text end gets NO anchor ────────
// (复验探针发现的边界缺陷回归测试：未闭合围栏的 end=text.length,其末偏移处的
// 替换点若按 [start,end) 半开区间判断会被当围栏外,锚成为未闭合代码块内的
// 字面文本——违反围栏保护"代码块内不注锚"设计。closed=false 段含末偏移。)

test("md unclosed fence to EOF: replaced site at text end is skipped, no anchor lands in the block", async () => {
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const text = "```text\n存档尾号13912340987"; // unclosed fence to EOF
    const result = await scrubMd(text, engine);
    assert.equal(result.fences, 1);
    assert.equal(result.anchorsInjected, 0, "no anchor at/inside the unclosed block");
    assert.equal(result.anchorsSkippedInFence, 1, "the fence site is booked as skipped");
    assert.ok(result.md.endsWith("<手机号A>"), "sanitized content ends the block, anchor-free");
    assert.ok(!result.md.includes("<!--lca:"), "no anchor anywhere");
    assert.deepEqual(mdFenceDelimiters(result.md), ["```text"]);
    assert.equal(result.residual.status, "pass");
    // 对照组:同样内容的闭合围栏,内容点照旧跳锚但闭块后偏移不误伤
    const closed = await scrubMd("```text\n存档尾号13912340987\n```\n后记", engine);
    assert.equal(closed.anchorsSkippedInFence, 1);
    assert.equal(closed.anchorsInjected, 0);
    assert.ok(closed.md.includes("后记"));
  } finally {
    await engine.dispose();
  }
});

// ── fence protection fail-closed: an altered delimiter line stops delivery ──

test("md fence protection: an altered delimiter line is fail-closed", async () => {
  const mangled = {
    async scrubText(text: string) {
      // a writeback defect that ate the closing fence with its newline
      return {
        text: text.replace("```\n\n案号", "\n案号"),
        receipt: { spans: [], mode: "alias" },
        ledger: new CodeLedger(),
      };
    },
  };
  await assert.rejects(scrubMd(MD_FIXTURE, mangled), /md_fence_delimiter_altered/);
});

// ── CRLF roundtrip (r2 probe finding): a CRLF-authored fence must be
// recognized (CommonMark: \r\n is a line ending). Pre-fix the trailing \r
// defeated FENCE_OPEN_RE, so fenced sites took prose anchors INSIDE the
// rendered code block and the delimiter check was silently skipped. ──────────

test("md CRLF roundtrip: fence recognized, site skipped, byte-exact restore", async () => {
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const crlf =
      "# 纪要\r\n\r\n直线15300004444。\r\n\r\n```text\r\n档13622223333\r\n```\r\n";
    const result = await scrubMd(crlf, engine);
    assert.equal(result.fences, 1, "CRLF fence recognized");
    assert.equal(result.anchorsInjected, 1, "prose site anchored");
    assert.equal(result.anchorsSkippedInFence, 1, "fenced site skipped, no anchor in the block");
    assert.deepEqual(
      mdFenceDelimiters(result.md),
      mdFenceDelimiters(crlf),
      "CRLF delimiter lines survive",
    );
    assert.ok(!result.md.includes("15300004444"));
    assert.ok(!result.md.includes("13622223333"));
    assert.ok(!/<!--lca:\d+-->\r?\n```/.test(result.md), "no anchor lands before the delimiter");
    assert.equal(result.residual.status, "pass");
    const back = restoreMd(result.md, result.ledger);
    assert.equal(back.text, crlf, "CRLF roundtrip byte-exact identity");
    assert.equal(back.restored, 2, "prose + fenced sites resolve");
    assert.equal(back.anchorsStripped, 1);
  } finally {
    await engine.dispose();
  }
});

// ── ticket F13: inline-syntax-aware anchor injection ────────────────────────
// Owner ruling: optimize here — anchors must never land where an HTML comment
// would corrupt inline MD syntax (link/image destinations in parens, angle
// brackets, inline code); nearest safe offset, occurrence-order mapping keeps
// restore-point equivalence. Fixtures combine links, images, inline code,
// tables and fences; roundtrip identity is part of the suite.

const F13_LINK_PHONE = "13812345678";
const F13_IMAGE_PHONE = "13900139000";
const F13_CODE_PHONE = "13777778888";
const F13_HTML_PHONE = "13600001111";
const F13_PROSE_PHONE = "13555559999";
const F13_TABLE_PHONE1 = "13333334444";
const F13_TABLE_PHONE2 = "13555556666";
const F13_FENCE_PHONE = "13400002222";

const F13_FIXTURE = [
  "# 附件与联络方式",
  "",
  `承办人电话见[档案](tel:${F13_LINK_PHONE})。`,
  "",
  `名片扫描见![名片](img/${F13_IMAGE_PHONE}.png)。`,
  "",
  "登记编号存于`" + F13_CODE_PHONE + "`一栏。",
  "",
  `联络页<a href="tel:${F13_HTML_PHONE}">值班专线</a>长期有效。`,
  "",
  `值班电话${F13_PROSE_PHONE}。`,
  "",
  "| 当事人 | 联系方式 |",
  "|---|---|",
  `| 档案一 | ${F13_TABLE_PHONE1} |`,
  `| 证人 | ${F13_TABLE_PHONE2} |`,
  "",
  "```text",
  `围栏内备用号${F13_FENCE_PHONE}`,
  "```",
  "",
].join("\n");

test("ticket F13: inline unsafe-zone scanner offsets", () => {
  const text = [
    "a[link](tel:110105199003074210)x",
    "`13812345678`y",
    "<tag href=\"v\">z<手机号A>w",
    "<https://auto.example/1>",
    "<!--source comment-->",
  ].join("");
  const zones = scanMdInlineUnsafeZones(text, []);
  // merged, sorted, disjoint: dest parens, inline code, raw tag, autolink,
  // source HTML comment — the CJK alias code <手机号A> stays unzoned
  const tagLt = text.indexOf("<tag");
  const autoLt = text.indexOf("<https");
  const commentLt = text.indexOf("<!--");
  const expected = [
    { start: text.indexOf("](tel:") + 1, end: text.indexOf(")") + 1 },
    {
      start: text.indexOf("`138") + 1,
      end: text.indexOf("`138") + "`13812345678`".length,
    },
    { start: tagLt + 1, end: text.indexOf(">", tagLt) + 1 },
    { start: autoLt + 1, end: text.indexOf(">", autoLt) + 1 },
    { start: commentLt + 1, end: text.indexOf("-->") + 3 },
  ];
  assert.deepEqual(zones, expected);
  // the alias code region carries no zone of its own
  const aliasAt = text.indexOf("<手机号A>");
  assert.equal(
    zones.some((z) => z.start <= aliasAt && aliasAt < z.end),
    false,
    "alias code <手机号A> is literal text, not a zone",
  );
});

test("ticket F13: nearest safe offset — nearest boundary wins, ties forward", () => {
  const zones = [{ start: 1, end: 5 }];
  assert.equal(nearestSafeAnchorOffset(4, zones), 5, "1 forward beats 4 backward");
  assert.equal(nearestSafeAnchorOffset(1, zones), 0, "0 backward beats 4 forward");
  assert.equal(nearestSafeAnchorOffset(3, zones), 5, "tie goes forward");
  assert.equal(nearestSafeAnchorOffset(7, zones), 7, "safe offsets pass through");
});

test("ticket F13: anchors displaced out of link/image/code/html; tables and prose stay adjacent", async () => {
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const result = await scrubMd(F13_FIXTURE, engine);
    const md = result.md;
    // 8 phone sites sanitized; the fence site takes no anchor
    assert.equal(result.anchorsInjected, 7);
    assert.equal(result.anchorsSkippedInFence, 1);
    // displacement counter: link dest + image dest + inline code + raw HTML
    // attribute move to the nearest safe offset; prose and table-cell
    // anchors stay right after their alias codes
    assert.equal(result.anchorsDisplaced, 4);
    // no anchor sits inside a link/image destination paren
    assert.equal(
      /\]\([^)\n]*<!--lca:\d+-->/.test(md),
      false,
      "no anchor inside a destination paren",
    );
    // link + image anchors sit right AFTER the closing paren
    assert.equal((md.match(/\)<!--lca:\d+-->/g) ?? []).length, 2);
    // no anchor inside an inline code span; it moved past the closing tick
    assert.equal(
      /`[^`\n]*<!--lca:\d+-->[^`\n]*`/.test(md),
      false,
      "no anchor inside an inline code span",
    );
    assert.equal((md.match(/`<!--lca:\d+-->/g) ?? []).length, 1);
    // no anchor inside an angle-bracket tag/autolink/comment; the raw HTML
    // tag's anchor moved past the tag's closing `>`
    assert.equal(/<[a-zA-Z/!][^\n>]*<!--lca:\d+-->/.test(md), false);
    assert.ok(
      /<a href="tel:[^"]*"><!--lca:\d+-->/.test(md),
      "html tag anchor sits after the tag close",
    );
    // the prose anchor stays adjacent to its alias (not displaced)
    const proseAliasGt = md.indexOf(">", md.indexOf("值班电话"));
    assert.ok(
      md.startsWith("<!--lca:", proseAliasGt + 1),
      "prose anchor adjacent right after its alias code",
    );
    // table rows keep their cell structure; anchors live inside cells
    const tableLine = md
      .split("\n")
      .find((l) => l.includes("|") && /<!--lca:\d+-->/.test(l));
    assert.ok(tableLine !== undefined, "anchor lands inside a table cell");
    assert.equal((tableLine!.match(/\|/g) ?? []).length, 3, "row pipe structure intact");
    // fence delimiters survive byte-exact; fence content sanitized
    assert.deepEqual(mdFenceDelimiters(md), mdFenceDelimiters(F13_FIXTURE));
    assert.ok(!md.includes(F13_FENCE_PHONE));
    assert.equal(result.residual.status, "pass");
  } finally {
    await engine.dispose();
  }
});

test("ticket F13: occurrence-order mapping keeps restore-point equivalence (roundtrip identity)", async () => {
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const result = await scrubMd(F13_FIXTURE, engine);
    // anchors map back to the input offsets of their occurrences, in input
    // order (link, image, code, html, prose, table 1, table 2)
    const inputOrder = [
      F13_LINK_PHONE,
      F13_IMAGE_PHONE,
      F13_CODE_PHONE,
      F13_HTML_PHONE,
      F13_PROSE_PHONE,
      F13_TABLE_PHONE1,
      F13_TABLE_PHONE2,
    ];
    assert.equal(result.anchors.length, 7);
    inputOrder.forEach((phone, i) => {
      assert.equal(result.anchors[i]!.seq, i + 1);
      assert.equal(result.anchors[i]!.start, F13_FIXTURE.indexOf(phone));
      assert.equal(result.anchors[i]!.end, F13_FIXTURE.indexOf(phone) + phone.length);
    });
    // roundtrip: strip the (displaced) anchors + resolve codes = original
    const back = restoreMd(result.md, result.ledger);
    assert.equal(back.text, F13_FIXTURE, "byte-exact roundtrip");
    assert.equal(back.anchorsStripped, 7);
    assert.equal(back.restored, 8, "seven anchored + one fenced site resolve");
    // leftover = restored-text angle strings per the ticket-5 ledger
    // heuristic (unresolved-alias tripwire): the fixture's restored raw
    // HTML tags trip it by design; the point here is that NO alias code
    // (<手机号X>) remains unresolved
    assert.deepEqual(back.leftover, [
      `<a href="tel:${F13_HTML_PHONE}">`,
      "</a>",
    ]);
  } finally {
    await engine.dispose();
  }
});

test("ticket F13: mask mode displaces the same way; roundtrip keeps masks", async () => {
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubMd(F13_FIXTURE, engine);
    const md = result.md;
    assert.equal(result.anchorsInjected, 7);
    assert.equal(result.anchorsDisplaced, 4);
    // mask renderings carry no angle brackets, but the dest/code/html zones
    // still force the same four displacements
    assert.equal(/\]\([^)\n]*<!--lca:\d+-->/.test(md), false);
    assert.equal(
      /`[^`\n]*<!--lca:\d+-->[^`\n]*`/.test(md),
      false,
      "no anchor inside an inline code span",
    );
    assert.equal(/<[a-zA-Z/!][^\n>]*<!--lca:\d+-->/.test(md), false);
    assert.equal((md.match(/\)<!--lca:\d+-->/g) ?? []).length, 2);
    assert.equal((md.match(/`<!--lca:\d+-->/g) ?? []).length, 1);
    // masks are irreversible: restore strips anchors, resolves nothing
    const back = restoreMd(md, result.ledger);
    assert.equal(back.restored, 0);
    assert.equal(back.anchorsStripped, 7);
    assert.ok(!md.includes(F13_LINK_PHONE));
  } finally {
    await engine.dispose();
  }
});
