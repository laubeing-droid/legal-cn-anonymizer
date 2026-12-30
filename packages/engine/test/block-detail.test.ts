// Ticket 30 (文本半) targeted checks. Synthetic material only — never real
// case data. Covers: the structured interception body {error, reasons, gates,
// residuals, candidates} with counts and frame indices/offsets only
// (30-1/30-3), review_confirmation_required carrying the unconfirmed frame
// list, the panel banner wiring (in-page, jump-able), and receipt hygiene
// (30-3: neither the error body nor the receipt carries a surface).
// Run: node --test test/block-detail.test.ts

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  CodeLedger,
  ReviewArchive,
  ReviewSession,
  createEngine,
  startReviewServer,
} from "../src/index.ts";
import type { DetectResult, DetectedSpan } from "../src/index.ts";
import { PANEL_HTML } from "../src/review/panel.ts";

// Invented entity only.
const NAME = "沈砚舟";
const TEXT = `原告${NAME}与对方当事人达成调解。${NAME}依约履行完毕，本案调解结案。`;

function handSpan(at: number, overrides: Partial<DetectedSpan> = {}): DetectedSpan {
  return {
    start: at,
    end: at + NAME.length,
    type: "name",
    track: "replace",
    provenance: "modelConfirmed",
    codeLabel: "姓名",
    role: null,
    ...overrides,
  };
}

function handDetection(text: string, frames: number[]): DetectResult {
  return {
    spans: frames.map((at) => handSpan(at)),
    ner: { available: true, modelSource: "vault", modelReleaseTag: "synthetic-t30" },
  };
}

async function postJson(url: string, path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lca-review": "1" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  return { status: res.status, data };
}

// ── 30-1 · a deliberately left same-name occurrence blocks the export with
// ── a structured, jump-able detail (count + offset, no surface) ────────────

test("30-1 · leaving one same-name occurrence unframed blocks the export with 交付检查：同名漏处 1 处 and a jump-able offset", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t30-"));
  const ledger = CodeLedger.loadOrCreate(join(vault, "ledger.json"), "t30-1");
  const archive = ReviewArchive.loadOrCreate(null, "t30-1");
  const engine = createEngine({ mode: "alias", ledger, ner: false });
  try {
    // 漏处：the second occurrence is deliberately NOT framed (hand-built
    // detection frames only the first) — the delivery check must catch it.
    const detection = handDetection(TEXT, [2]);
    const session = new ReviewSession({ text: TEXT, detection, mode: "alias", ledger, archive, file: "合成30-1.txt" });
    for (const view of session.spansView()) session.confirm(view.index);

    const server = await startReviewServer({
      session, engine,
      outPath: join(vault, "out.txt"),
      vaultRoot: vault,
    });
    try {
      const { status, data } = await postJson(server.url, "/api/apply", {});
      assert.equal(status, 422, "the export is intercepted");
      assert.equal(data.error, "delivery_blocked");
      assert.ok(Array.isArray(data.reasons) && (data.reasons as string[]).includes("verification_failed"), "reasons name the failed gate");
      const gates = data.gates as Record<string, string>;
      assert.equal(gates.privacy, "fail");
      assert.equal(gates.integrity, "pass");
      assert.equal(gates.utility, "pass");
      const residuals = data.residuals as Record<string, number>;
      assert.equal(residuals.ledgerSurfaceResidual, 1, "同名漏处 1 处");
      const candidates = data.candidates as { start: number; end: number }[];
      assert.equal(candidates.length, 1, "one jump-able candidate frame");
      assert.equal(candidates[0]!.start, TEXT.indexOf(NAME, 12), "candidate offset points at the leftover occurrence in the reviewed original");

      // 30-3: the error body carries counts and offsets only — no surface.
      const bodyText = JSON.stringify(data);
      assert.ok(!bodyText.includes(NAME), "错误体不含任何原文");

      // 30-1: the panel banner is wired for this exact shape (in-page, with
      // the 交付检查：同名漏处 line and range jump — replaces the alert).
      assert.ok(PANEL_HTML.includes("交付检查：同名漏处 "), "panel banner renders the 同名漏处 line");
      assert.ok(PANEL_HTML.includes("id=\"block-banner\""), "in-page banner element present");
      assert.ok(PANEL_HTML.includes("function focusRange"), "range jump wiring present");
      assert.ok(!PANEL_HTML.includes("定稿失败："), "the alert is replaced by the banner");
    } finally {
      server.close();
    }
  } finally {
    await engine.dispose();
    rmSync(vault, { recursive: true, force: true });
  }
});

// ── 30-1 · review_confirmation_required carries the unconfirmed frame list ──

test("30-1 · undisposed review blocks with the unconfirmed frame indices; confirm clears it", async () => {
  const vault = mkdtempSync(join(tmpdir(), "lca-t30b-"));
  const ledger = CodeLedger.loadOrCreate(join(vault, "ledger.json"), "t30-2");
  const archive = ReviewArchive.loadOrCreate(null, "t30-2");
  const engine = createEngine({ mode: "alias", ledger, ner: false });
  try {
    // Both occurrences framed; nothing confirmed yet.
    const detection = handDetection(TEXT, [2, TEXT.indexOf(NAME, 12)]);
    const session = new ReviewSession({ text: TEXT, detection, mode: "alias", ledger, archive, file: "合成30-2.txt" });

    const server = await startReviewServer({
      session, engine,
      outPath: join(vault, "out.txt"),
      vaultRoot: vault,
    });
    try {
      const blocked = await postJson(server.url, "/api/apply", {});
      assert.equal(blocked.status, 422);
      assert.equal(blocked.data.error, "review_confirmation_required");
      const candidates = blocked.data.candidates as { index: number; start: number; end: number }[];
      assert.equal(candidates.length, 2, "both unconfirmed frames listed");
      assert.deepEqual(candidates.map((c) => c.index), [0, 1], "未确认框序号");
      assert.ok(candidates.every((c) => Number.isInteger(c.start) && Number.isInteger(c.end)), "each frame carries its offsets");
      // 30-3: the error body carries indices/offsets only — no surface.
      assert.ok(!JSON.stringify(blocked.data).includes(NAME), "错误体不含任何原文");

      // The reviewer confirms; the export then passes (both coded).
      for (const view of session.spansView()) session.confirm(view.index);
      const ok = await postJson(server.url, "/api/apply", {});
      assert.equal(ok.status, 200, "confirmed review exports");
      // 30-3: the receipt side (verify report on the apply response) carries
      // counts and gates only — no surface.
      assert.ok(!JSON.stringify(ok.data.verify).includes(NAME), "回执不含任何原文");
      const residuals = (ok.data.verify as { residuals: Record<string, number> }).residuals;
      assert.equal(residuals.ledgerSurfaceResidual, 0);
    } finally {
      server.close();
    }

    // 30-3: the engine receipt itself never carries a surface — offsets,
    // types, actions and codes only.
    const receiptLedger = new CodeLedger("t30-2-receipt");
    const receiptDetection = handDetection(TEXT, [2, TEXT.indexOf(NAME, 12)]);
    const receiptSession = new ReviewSession({ text: TEXT, detection: receiptDetection, mode: "alias", ledger: receiptLedger, archive: ReviewArchive.loadOrCreate(null, "t30-2-receipt"), file: "合成30-3.txt" });
    for (const view of receiptSession.spansView()) receiptSession.confirm(view.index);
    const applied = await engine.scrubText(TEXT, { plan: receiptSession.buildPlan() });
    assert.ok(!JSON.stringify(applied.receipt).includes(NAME), "回执（sanitization-report）不含任何原文");
    assert.ok(applied.text.includes(NAME) === false, "成品不含原文");
  } finally {
    await engine.dispose();
    rmSync(vault, { recursive: true, force: true });
  }
});
