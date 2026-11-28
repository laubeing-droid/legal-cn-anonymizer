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
  restoreMd,
  scanMdFences,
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
