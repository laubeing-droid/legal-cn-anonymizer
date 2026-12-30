// Ticket 36 tests: the review panel landed from the audited 脱敏复核台
// prototype. Covers: the panel page carries an entry for every ticket-28/29/30
// interface (entity confirm_group, provenance labels, structured interception
// banner, embedded images), the walkthrough additions (per-type default
// disposition, code table, resizable panes, stop during processing), the
// per-span confirmation state in the snapshot (fail-closed: a missing flag
// counts as pending), the named output path for the sign dialog, and the
// stop-during-processing seam (nothing approved, nothing published).
// Synthetic material only — never real case data.
// Run: node --test test/ticket36-panel.test.ts

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  CodeLedger,
  createEngine,
  matterLedgerPath,
  ReviewArchive,
  REVIEW_STATE_SCHEMA,
  reviewEventsPath,
  ReviewSession,
  startReviewServer,
} from "../src/index.ts";
import { PANEL_HTML } from "../src/review/panel.ts";

const here = dirname(fileURLToPath(import.meta.url));

// Synthetic surfaces (invented values; formats mirror existing fixtures).
const PHONE = "13812345678";
const ID = "110105199003074210";
const MONEY = "4500元";
const DATE = "2024年3月15日";
const TEXT = `原告联系电话${PHONE}，备用电话${PHONE}；证件号${ID}。争议账款为${MONEY}，原约定结算日期为${DATE}。`;

function tempVault(): string {
  return mkdtempSync(join(tmpdir(), "lca-ticket36-"));
}

function makeHandles(vault: string, matterId: string, ner = false) {
  const ledgerPath = matterLedgerPath(vault, matterId);
  const ledger = CodeLedger.loadOrCreate(ledgerPath, matterId);
  const archive = ReviewArchive.loadOrCreate(reviewEventsPath(vault, matterId), matterId);
  const engine = createEngine({ mode: "alias", ledger, ...(ner ? {} : { ner: false }), file: "合成.txt" });
  return { ledger, ledgerPath, archive, engine };
}

async function makeSession(vault: string, matterId: string, ner = false) {
  const { ledger, ledgerPath, archive, engine } = makeHandles(vault, matterId, ner);
  const detection = await engine.detectText(TEXT);
  const session = new ReviewSession({ text: TEXT, detection, mode: "alias", ledger, archive, file: "合成.txt" });
  return { ledger, ledgerPath, archive, engine, session };
}

test("票36 面板: 票28/29/30 接口在面板上都有入口", () => {
  // 票29: entity-level confirm (确认粒度=按实体) wired to the confirm_group op
  assert.ok(PANEL_HTML.includes('op: "confirm_group"'), "entity confirm_group entry present");
  assert.ok(PANEL_HTML.includes('op: "confirm"'), "single-occurrence confirm entry present");
  assert.ok(PANEL_HTML.includes("只确认这一处"), "per-occurrence override entry present");
  // 票28: identity defaults render from the session's machine default; the
  // page shows the provenance labels incl. the new writingPropagation value
  for (const label of ["规则", "模型", "默认遮", "同写法传播", "人工"]) {
    assert.ok(PANEL_HTML.includes(label), `provenance label present: ${label}`);
  }
  assert.ok(PANEL_HTML.includes("等待人工复核"), "identity default (复核中待确认) surfaced");
  // 票30: structured interception banner with jump wiring (contract strings)
  assert.ok(PANEL_HTML.includes("交付检查：同名漏处 "), "banner renders the 同名漏处 line");
  assert.ok(PANEL_HTML.includes('id="block-banner"'), "in-page banner element present");
  assert.ok(PANEL_HTML.includes("function focusRange"), "range jump wiring present");
  assert.ok(!PANEL_HTML.includes("定稿失败："), "the alert is replaced by the banner");
  // 票32: embedded-image entries
  for (const marker of ['id="images-panel"', "看原图", "看预览", "确认本图", "恢复遮盖", "/api/image?image="]) {
    assert.ok(PANEL_HTML.includes(marker), `panel must carry ${marker}`);
  }
});

test("票36 面板: 走查增补四条落地；一键全部确认不存在", () => {
  // 按类型默认处置
  assert.ok(PANEL_HTML.includes("按类型默认处置"), "per-type default disposition control present");
  assert.ok(PANEL_HTML.includes('"typeApply"'), "per-type apply action wired");
  // 代号表为表格（可改代号、可定位）
  assert.ok(PANEL_HTML.includes('class="table"'), "code table is a table");
  assert.ok(PANEL_HTML.includes("data-rename"), "inline code rename present");
  // 窗格可拖宽（splitter 由 placeSplits 动态挂载）
  assert.ok(PANEL_HTML.includes('className = "split"'), "pane splitter handles present");
  assert.ok(PANEL_HTML.includes("function placeSplits"), "splitter placement wiring present");
  assert.ok(PANEL_HTML.includes("lca-review-cols"), "pane widths persisted locally");
  // 处理中可停止
  assert.ok(PANEL_HTML.includes('"stopExport"'), "stop action present");
  assert.ok(PANEL_HTML.includes("/api/shutdown"), "stop targets the shutdown seam");
  // 一键全部确认：不做（票36 明确不做）
  assert.ok(!PANEL_HTML.includes("一键全部"), "no confirm-all control");
  assert.ok(!PANEL_HTML.includes("confirm_all"), "no confirm-all op");
  // 选中实体按 gi 解析（排序后的列表位置会因传播/补标组前移而错位）
  assert.ok(PANEL_HTML.includes("c.gi === ui.sel"), "current entity resolves by gi");
});

test("票36 快照: 逐框确认态（fail-closed）与按实体确认", async () => {
  const vault = tempVault();
  try {
    const { engine, session } = await makeSession(vault, "t36a");
    const snap0 = session.snapshot();
    assert.equal(snap0.schemaVersion, REVIEW_STATE_SCHEMA);
    const phoneSpans = snap0.spans.filter((s) => s.type === "phone");
    assert.equal(phoneSpans.length, 2, "same phone twice -> 2 frames");
    // fail-closed direction: everything starts pending (confirmed=false)
    assert.ok(snap0.spans.every((s) => s.confirmed === false), "all spans start unconfirmed");
    assert.ok(snap0.groups.some((g) => g.surface === PHONE && g.role === null), "phone grouped as one entity");

    // entity confirm: one request confirms the whole writing+role group
    session.confirmGroup(PHONE, null);
    const snap1 = session.snapshot();
    assert.ok(
      snap1.spans.filter((s) => s.type === "phone").every((s) => s.confirmed === true),
      "both phone frames confirmed by the group decision",
    );
    assert.ok(snap1.spans.filter((s) => s.type !== "phone").every((s) => s.confirmed === false), "other frames still pending");
    assert.equal(session.pendingConfirmationFrames().length, snap1.spans.length - 2, "gate pending set shrunk to the non-phone frames");

    // multi-batch entity walk (the panel walks group by group): earlier
    // batches must stay confirmed while later batches confirm
    const idSpan = snap1.spans.find((s) => s.type === "id_card")!;
    session.confirmGroup(idSpan.surface, idSpan.role);
    const snap1b = session.snapshot();
    assert.ok(
      snap1b.spans.filter((s) => s.type === "phone").every((s) => s.confirmed === true),
      "first batch stays confirmed after a second confirm_group",
    );
    assert.equal(session.pendingConfirmationFrames().length, snap1b.spans.length - 3, "pending set now only money/date keep frames");

    // annotate AFTER a confirm invalidates it (watermark) — confirmed flips back
    const phoneIdx = snap1.spans.find((s) => s.type === "phone")!.index;
    session.annotate(phoneIdx, "fullMask");
    const snap2 = session.snapshot();
    assert.ok(snap2.spans.find((s) => s.index === phoneIdx)!.confirmed === false, "later edit reopens the frame");

    // exempt marks the frame decided without a confirm event
    const idIdx = snap2.spans.find((s) => s.type === "id_card")!.index;
    session.exempt(idIdx);
    assert.equal(session.snapshot().spans.find((s) => s.index === idIdx)!.status, "exempt");
    assert.equal(session.snapshot().spans.find((s) => s.index === idIdx)!.confirmed, true, "exempt frame counts as decided");
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("票36 状态接口: outPath 供签署对话框；confirmed 随快照透出", async () => {
  const vault = tempVault();
  const outPath = join(vault, "out", "合成.txt");
  let server;
  try {
    const { engine, session } = await makeSession(vault, "t36b", true);
    server = await startReviewServer({ session, engine, outPath, vaultRoot: vault, port: 0 });
    const base = server.url;
    const state = await fetch(`${base}/api/state`).then((r) => r.json());
    assert.equal(state.outPath, outPath, "sign dialog gets the output location");
    assert.ok(state.spans.length >= 4, `spans served: ${state.spans.length}`);
    assert.ok(state.spans.every((s) => s.confirmed === false), "confirmed flag served per span");
    assert.ok(state.groups.length >= 3, `groups served: ${state.groups.length}`);

    // the page drives confirm_group over the served groups, then apply
    const post = (path: string, body: unknown) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-lca-review": "1" },
        body: JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, data: (await r.json()) as Record<string, unknown> }));
    for (const g of state.groups as { surface: string; role: string | null }[]) {
      const res = await post("/api/decision", { op: "confirm_group", surface: g.surface, role: g.role });
      assert.equal(res.status, 200);
    }
    const state2 = await fetch(`${base}/api/state`).then((r) => r.json());
    assert.ok((state2.spans as { confirmed: boolean }[]).every((s) => s.confirmed === true), "all frames confirmed after entity walk");
    const applyRes = await post("/api/apply", {});
    assert.equal(applyRes.status, 200, `apply: ${JSON.stringify(applyRes.data)}`);
    const outText = applyRes.data.text as string;
    assert.ok(!outText.includes(PHONE) && !outText.includes(ID), "identity surfaces replaced");
    assert.ok(outText.includes(MONEY) && outText.includes(DATE), "money and legal event date untouched");
    assert.ok(existsSync(outPath), "sanitized output written");
    await engine.dispose();
  } finally {
    await server?.close();
    rmSync(vault, { recursive: true, force: true });
  }
});

test("票36 处理中可停止: apply 窗口内停止 => 具名 review_session_closed、零产出、未定稿", async () => {
  const vault = tempVault();
  const outPath = join(vault, "out", "合成.txt");
  let server;
  try {
    const { engine, session } = await makeSession(vault, "t36c", true);
    let renderStarted: (() => void) | null = null;
    const renderGate = new Promise<void>((resolve) => { renderStarted = resolve; });
    server = await startReviewServer({
      session,
      engine,
      outPath,
      vaultRoot: vault,
      port: 0,
      renderDocument: async () => {
        renderStarted!();
        await new Promise((r) => setTimeout(r, 2500));
        return { bytes: new TextEncoder().encode("never published"), writeback: {}, imagePlan: undefined };
      },
    });
    const base = server.url;
    const post = (path: string, body: unknown) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-lca-review": "1" },
        body: JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, data: (await r.json()) as Record<string, unknown> }));
    for (const g of session.snapshot().groups) session.confirmGroup(g.surface, g.role);

    const applying = post("/api/apply", {});
    await renderGate;
    // the page's 停止 button: shutdown inside the apply window
    const stopRes = await post("/api/shutdown", {});
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.data.ok, true);
    assert.equal(stopRes.data.stopping, true, "response says an apply was in flight");

    const applyRes = await applying;
    assert.equal(applyRes.status, 422);
    assert.equal(applyRes.data.error, "review_session_closed", "in-flight apply aborts with the named code");
    assert.ok(!existsSync(outPath), "nothing published");
    assert.equal(session.applied, false, "session not marked applied");
    // fail-closed: decisions stay archived, nothing half-written
    const events = JSON.parse(await import("node:fs").then((fs) => fs.readFileSync(reviewEventsPath(vault, "t36c"), "utf8")));
    assert.ok(events.events.some((e: { kind: string }) => e.kind === "confirm_group"));
    assert.ok(!events.events.some((e: { kind: string }) => e.kind === "apply"), "no apply event archived");
    await engine.dispose();
  } finally {
    await server?.close();
    rmSync(vault, { recursive: true, force: true });
  }
});

test("票36 停止语义不回归: 空闲期 shutdown 照常 200 关闭", async () => {
  const vault = tempVault();
  let server;
  try {
    const { engine, session } = await makeSession(vault, "t36d");
    server = await startReviewServer({ session, engine, outPath: join(vault, "合成.sanitized.txt"), vaultRoot: vault, port: 0 });
    const res = await fetch(`${server.url}/api/shutdown`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-lca-review": "1" },
      body: "{}",
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { ok: boolean; stopping?: boolean };
    assert.equal(data.ok, true);
    assert.equal(data.stopping, undefined, "idle shutdown reports no in-flight apply");
    await engine.dispose();
  } finally {
    await server?.close();
    rmSync(vault, { recursive: true, force: true });
  }
});
