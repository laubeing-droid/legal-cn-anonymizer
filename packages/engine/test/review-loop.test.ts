// Review-loop tests (ticket 6). Synthetic material only — never real case
// data. Covers the decision-event archive, whitelist exemption, box-select
// patching, annotation edits, undo/redo, code renames, the render plan, the
// local review server API and the CLI review command end to end.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  CodeLedger,
  createEngine,
  matterLedgerPath,
  ReviewArchive,
  REVIEW_EVENTS_SCHEMA,
  REVIEW_STATE_SCHEMA,
  reviewEventsPath,
  ReviewSession,
  startReviewServer,
} from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));

// Synthetic surfaces (invented values). The name is NER-class territory, so
// with ner:false it is not detected — the perfect box-select patch target.
const PHONE = "13812345678";
const ID = "110105199003074210";
const CASE_NO = "（2026）海民初1024号";
const NAME = "林晓梅";
const TEXT = `原告${NAME}诉某公司。联系电话${PHONE}，备用电话${PHONE}；证件号${ID}；案号${CASE_NO}。`;

function tempVault(): string {
  return mkdtempSync(join(tmpdir(), "lca-review-"));
}

/** Rules-only engine + matter record handles over a temp vault. */
function makeSession(vault: string, matterId: string, ner = false) {
  const ledgerPath = matterLedgerPath(vault, matterId);
  const ledger = CodeLedger.loadOrCreate(ledgerPath, matterId);
  const archivePath = reviewEventsPath(vault, matterId);
  const archive = ReviewArchive.loadOrCreate(archivePath, matterId);
  const engine = createEngine({ mode: "alias", ledger, ner, file: "合成.txt" });
  return { engine, ledger, ledgerPath, archive, archivePath };
}

async function detectWith(engine: ReturnType<typeof createEngine>, text: string) {
  return engine.detectText(text);
}

test("review session: detection views, grouping, code pre-allocation", async () => {
  const vault = tempVault();
  try {
    const { engine, ledger } = makeSession(vault, "m1");
    const detection = await detectWith(engine, TEXT);
    const session = new ReviewSession({
      text: TEXT,
      detection,
      mode: "alias",
      ledger,
      archive: ReviewArchive.loadOrCreate(null, "m1"),
      file: "合成.txt",
    });
    const snapshot = session.snapshot();
    assert.equal(snapshot.schemaVersion, REVIEW_STATE_SCHEMA);
    assert.ok(snapshot.text === TEXT);
    const types = snapshot.spans.map((s) => s.type);
    assert.ok(types.includes("phone"), "phone hits detected");
    assert.ok(types.includes("id_card"), "id_card hit detected");
    assert.ok(types.includes("case_no"), "case_no hit detected");
    // grouped hit panel: every active span appears in exactly one group
    const grouped = snapshot.groups.flatMap((g) => g.indices);
    assert.equal(grouped.length, snapshot.spans.length);
    // alias mode pre-allocates codes for replace/mask-track spans
    const codeSpans = snapshot.spans.filter((s) => s.action === "code");
    assert.ok(codeSpans.length >= 2);
    for (const span of codeSpans) {
      assert.match(span.code ?? "", /^<.+>$/, "code allocated at session open");
    }
    // keep-track spans (case_no) stay untouched
    const caseSpan = snapshot.spans.find((s) => s.type === "case_no")!;
    assert.equal(caseSpan.action, "keep");
    assert.equal(caseSpan.code, null);
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("review session: confirm / exempt / drop / annotate archive events", async () => {
  const vault = tempVault();
  try {
    const { engine, ledger, archive } = makeSession(vault, "m2");
    const detection = await detectWith(engine, TEXT);
    const session = new ReviewSession({
      text: TEXT, detection, mode: "alias", ledger, archive,
    });
    const spans = session.snapshot().spans;
    const phoneIndex = spans.findIndex((s) => s.type === "phone");
    const idIndex = spans.findIndex((s) => s.type === "id_card");

    session.confirm(phoneIndex);
    session.exempt(phoneIndex);
    session.drop(idIndex);
    session.annotate(idIndex, "keep");

    const snapshot = session.snapshot();
    // exempt is surface-wide: both phone occurrences are exempt
    const phoneSpans = snapshot.spans.filter((s) => s.surface === PHONE);
    assert.equal(phoneSpans.length, 2);
    assert.ok(phoneSpans.every((s) => s.status === "exempt"));
    assert.equal(snapshot.spans[idIndex]!.status, "dropped");
    assert.deepEqual(snapshot.whitelist, [PHONE]);

    const kinds = snapshot.events.map((e) => e.kind);
    assert.deepEqual(kinds, ["session_open", "confirm", "exempt", "drop", "annotate"]);
    assert.ok(snapshot.events.every((e, i) => e.seq === i + 1), "seq 1..n no gaps");
    // exempt event carries the surface (archive lives inside the vault)
    const exemptEvent = snapshot.events.find((e) => e.kind === "exempt")!;
    assert.equal(exemptEvent.target!.surface, PHONE);
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("review session: plan compilation honors decisions; engine renders it exactly", async () => {
  const vault = tempVault();
  try {
    const { engine, ledger } = makeSession(vault, "m3");
    const detection = await detectWith(engine, TEXT);
    const session = new ReviewSession({
      text: TEXT, detection, mode: "alias", ledger, archive: ReviewArchive.loadOrCreate(null, "m3"),
    });
    const spans = session.snapshot().spans;
    const phoneIndex = spans.findIndex((s) => s.type === "phone");
    const idIndex = spans.findIndex((s) => s.type === "id_card");
    // box-select patch on the NER-only name, disposition = code
    const nameStart = TEXT.indexOf(NAME);
    session.patchAdd({ start: nameStart, end: nameStart + NAME.length, type: "name", action: "code" });
    session.exempt(phoneIndex);
    session.annotate(idIndex, "keep");

    const plan = session.buildPlan();
    const planTypes = plan.spans.map((s) => s.type);
    assert.ok(!planTypes.includes("phone"), "exempt span excluded from the plan");
    assert.ok(planTypes.includes("name"), "manual patch included");
    const idPlan = plan.spans.find((s) => s.type === "id_card")!;
    assert.equal(idPlan.action, "keep", "annotation override baked into the plan");
    const namePlan = plan.spans.find((s) => s.type === "name")!;
    assert.equal(namePlan.provenance, "manual");
    assert.equal(namePlan.role, "原告", "role word before the patch sets the code prefix");

    const result = await engine.scrubText(TEXT, { plan });
    // exempt phone stays; the other occurrence of the same surface also stays
    assert.equal(result.text.split(PHONE).length - 1, 2, "whitelisted surface untouched");
    assert.ok(result.text.includes("原告<原告A>"), "patch rendered with role prefix");
    assert.ok(result.text.includes(ID), "annotated-keep id stays");
    assert.ok(!result.text.includes("<身份证号"), "no code for the keep-annotated id");
    assert.ok(result.text.includes(CASE_NO), "keep-track case number stays");
    const receipt = result.receipt;
    assert.equal(receipt.counts.code, 1);
    assert.equal(receipt.counts.keep, 2);
    const manualReceipt = receipt.spans.find((s) => s.provenance === "manual")!;
    assert.equal(manualReceipt.code, "<原告A>");
    // the receipt never carries original surfaces
    assert.ok(!JSON.stringify(receipt).includes(PHONE));
    assert.ok(!JSON.stringify(receipt).includes(ID));
    // alias roundtrip: codes restore; exempt/keep spans were never altered
    const restored = result.ledger.restore(result.text);
    assert.equal(restored.text, TEXT);
    assert.equal(restored.restored, 1);
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("review session: plan without decisions equals the plain scrub (parity)", async () => {
  const vault = tempVault();
  try {
    const plainEngine = createEngine({ mode: "alias", ner: false });
    const plain = await plainEngine.scrubText(TEXT);
    await plainEngine.dispose();

    const { engine, ledger } = makeSession(vault, "m4");
    const detection = await detectWith(engine, TEXT);
    const session = new ReviewSession({
      text: TEXT, detection, mode: "alias", ledger, archive: ReviewArchive.loadOrCreate(null, "m4"),
    });
    const planned = await engine.scrubText(TEXT, { plan: session.buildPlan() });
    assert.equal(planned.text, plain.text);
    assert.deepEqual(planned.receipt.counts, plain.receipt.counts);
    // pre-allocation is uncounted: the render books exactly one occurrence
    // per rendered span (the phone appears twice -> its entry counts 2)
    const occurrences = [...planned.ledger.entriesView()].flatMap((e) => Object.values(e.occurrences));
    assert.deepEqual([...occurrences].sort((a, b) => a - b), [1, 2], `occurrences=${JSON.stringify(occurrences)}`);
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("review session: undo/redo restores decision state incl. whitelist", async () => {
  const vault = tempVault();
  try {
    const { engine, ledger, archive } = makeSession(vault, "m5");
    const detection = await detectWith(engine, TEXT);
    const session = new ReviewSession({
      text: TEXT, detection, mode: "alias", ledger, archive,
    });
    const phoneIndex = session.snapshot().spans.findIndex((s) => s.type === "phone");
    const idIndex = session.snapshot().spans.findIndex((s) => s.type === "id_card");
    const nameStart = TEXT.indexOf(NAME);

    session.exempt(phoneIndex);
    session.patchAdd({ start: nameStart, end: nameStart + NAME.length, type: "name", action: "code" });
    session.annotate(idIndex, "erase");
    assert.equal(session.snapshot().whitelist.length, 1);

    session.undo(); // annotate reverted
    assert.equal(session.snapshot().spans[idIndex]!.action, "code");
    session.undo(); // patch reverted
    assert.ok(!session.snapshot().spans.some((s) => s.provenance === "manual"));
    session.undo(); // exempt reverted
    assert.deepEqual(session.snapshot().whitelist, []);
    assert.throws(() => session.undo(), /review_undo_empty/);

    session.redo(); // exempt again
    assert.deepEqual(session.snapshot().whitelist, [PHONE]);
    session.redo(); // patch again
    session.redo(); // annotate again
    assert.equal(session.snapshot().spans[idIndex]!.action, "erase");
    assert.throws(() => session.redo(), /review_redo_empty/);

    // undo/redo events are archived too
    const kinds = session.snapshot().events.map((e) => e.kind);
    assert.deepEqual(kinds, [
      "session_open", "exempt", "patch_add", "annotate", "undo", "undo", "undo", "redo", "redo", "redo",
    ]);
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("review session: rename code (per-entity edit) with UNIQUE guard", async () => {
  const vault = tempVault();
  try {
    const { engine, ledger } = makeSession(vault, "m6");
    const detection = await detectWith(engine, TEXT);
    const session = new ReviewSession({
      text: TEXT, detection, mode: "alias", ledger, archive: ReviewArchive.loadOrCreate(null, "m6"),
    });
    const codeSpans = session.snapshot().spans.filter((s) => s.action === "code" && s.status === "active");
    const first = codeSpans[0]!;
    const renamed = session.renameCode(first.code!, "〈改名甲〉");
    assert.equal(renamed, "〈改名甲〉");
    assert.equal(session.snapshot().spans.find((s) => s.index === first.index)!.code, "〈改名甲〉");
    // collision: renaming onto a taken display fails with the named ledger error
    // (pick a code from a different entry — the last code span is a different
    // writing than the renamed first one)
    const otherCode = codeSpans.at(-1)!.code!;
    assert.notEqual(otherCode, "〈改名甲〉");
    assert.throws(() => session.renameCode(otherCode, "〈改名甲〉"), /ledger_display_taken/);
    // rename events archived
    assert.ok(session.snapshot().events.some((e) => e.kind === "rename_code" && e.target!.to === "〈改名甲〉"));
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("review session: whitelist is inherited by the next session of the matter", async () => {
  const vault = tempVault();
  try {
    const first = makeSession(vault, "m7");
    const detection = await detectWith(first.engine, TEXT);
    const sessionA = new ReviewSession({
      text: TEXT, detection, mode: "alias", ledger: first.ledger, archive: first.archive,
    });
    const phoneIndex = sessionA.snapshot().spans.findIndex((s) => s.type === "phone");
    sessionA.exempt(phoneIndex);
    const eventCountA = first.archive.eventsCount();
    first.engine.dispose();

    // second session over the same matter record: the phone surface starts
    // exempt (archived whitelist), no new exempt events
    const second = makeSession(vault, "m7");
    const detectionB = await detectWith(second.engine, TEXT);
    const sessionB = new ReviewSession({
      text: TEXT, detection: detectionB, mode: "alias", ledger: second.ledger, archive: second.archive,
    });
    assert.deepEqual(sessionB.snapshot().whitelist, [PHONE]);
    assert.ok(
      sessionB.snapshot().spans.filter((s) => s.surface === PHONE).every((s) => s.status === "exempt"),
    );
    assert.equal(second.archive.eventsCount(), eventCountA + 1, "only session_open appended");
    assert.equal(sessionB.buildPlan().spans.filter((s) => s.type === "phone").length, 0);
    // archive on disk: schema gate + whitelist section persisted
    const raw = JSON.parse(readFileSync(second.archivePath!, "utf8")) as {
      schemaVersion: string; events: { kind: string }[]; whitelist: { surface: string }[];
    };
    assert.equal(raw.schemaVersion, REVIEW_EVENTS_SCHEMA);
    assert.ok(raw.events.length === eventCountA + 1);
    assert.deepEqual(raw.whitelist.map((w) => w.surface), [PHONE]);
    await second.engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("review session: patch overlap and bad ranges fail closed", async () => {
  const vault = tempVault();
  try {
    const { engine, ledger } = makeSession(vault, "m8");
    const detection = await detectWith(engine, TEXT);
    const session = new ReviewSession({
      text: TEXT, detection, mode: "alias", ledger, archive: ReviewArchive.loadOrCreate(null, "m8"),
    });
    const phone = session.snapshot().spans.find((s) => s.type === "phone")!;
    const phoneStart = TEXT.indexOf(PHONE);
    assert.throws(
      () => session.patchAdd({ start: phoneStart, end: phoneStart + PHONE.length, type: "phone", action: "code" }),
      /review_patch_overlap/,
    );
    assert.throws(
      () => session.patchAdd({ start: -1, end: 3, type: "name", action: "code" }),
      /review_bad_patch_range/,
    );
    assert.throws(
      () => session.patchAdd({ start: 0, end: TEXT.length + 1, type: "name", action: "code" }),
      /review_bad_patch_range/,
    );
    assert.throws(
      () => session.patchAdd({ start: 0, end: 2, type: "no_such_type", action: "code" }),
      /review_unknown_type/,
    );
    // out-of-range ops and post-apply edits fail closed
    assert.throws(() => session.annotate(9999, "code"), /review_bad_span_index/);
    assert.throws(() => session.annotate(0, "explode" as never), /review_bad_action/);
    session.annotate(0, "keep");
    session.markApplied(session.snapshot() ? { code: 0 } : {}, "out.txt");
    assert.throws(() => session.annotate(0, "code"), /review_applied/);
    await engine.dispose();
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("review archive: corrupt file fails closed with named errors", () => {
  const vault = tempVault();
  try {
    const matterPath = reviewEventsPath(vault, "m9");
    mkdirSync(dirname(matterPath), { recursive: true });
    writeFileSync(matterPath, JSON.stringify({ schemaVersion: "review-events-v9", events: [] }), "utf8");
    assert.throws(() => ReviewArchive.loadOrCreate(matterPath, "m9"), /review_events_schema_unsupported/);
    writeFileSync(
      matterPath,
      JSON.stringify({
        schemaVersion: REVIEW_EVENTS_SCHEMA,
        matterId: "m9",
        events: [{ seq: 2, ts: "t", kind: "confirm", actor: "human" }],
        whitelist: [],
      }),
      "utf8",
    );
    assert.throws(() => ReviewArchive.loadOrCreate(matterPath, "m9"), /review_events_corrupt_seq/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("review server: full human-review walkthrough over HTTP", async () => {
  const vault = tempVault();
  // 票36 fixture fix: input/output live OUTSIDE the vault root — the vault
  // exclusivity check correctly refuses a vault root containing foreign
  // files, and apply-time ledger persistence fails closed on one.
  const scratch = mkdtempSync(join(tmpdir(), "lca-review-io-"));
  const inFile = join(scratch, "合同-合成.txt");
  const outFile = join(scratch, "合同-合成.sanitized.txt");
  writeFileSync(inFile, TEXT, "utf8");
  let serverHandle: Awaited<ReturnType<typeof startReviewServer>> | null = null;
  let reviewEngine: ReturnType<typeof createEngine> | undefined;
  try {
    const { engine, ledger, ledgerPath, archive } = makeSession(vault, "m10", true);
    reviewEngine = engine;
    const detection = await detectWith(engine, TEXT);
    const session = new ReviewSession({
      text: TEXT, detection, mode: "alias", ledger, archive, file: "合同-合成.txt",
    });
    serverHandle = await startReviewServer({ session, engine, outPath: outFile, ledgerPath, vaultRoot: vault, port: 0 });
    const base = serverHandle.url;

    // panel page served
    const page = await fetch(`${base}/`).then((r) => r.text());
    assert.ok(page.includes("复核面板"), "panel page served");

    // state endpoint carries the review snapshot
    const state0 = await fetch(`${base}/api/state`).then((r) => r.json());
    assert.equal(state0.schemaVersion, REVIEW_STATE_SCHEMA);
    assert.equal(state0.text, TEXT);
    assert.equal(state0.matterId, "m10");

    // write-origin guard: mutating posts without the header are refused
    const guarded = await fetch(`${base}/api/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "confirm", index: 0 }),
    });
    assert.equal(guarded.status, 403);
    assert.equal((await guarded.json()).error, "review_write_origin_guard");

    const post = (path: string, body: unknown) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-lca-review": "1" },
        body: JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, data: (await r.json()) as Record<string, unknown> }));

    // the walkthrough: confirm -> exempt -> patch (补标) -> annotate -> rename
    const spans = (state0 as { spans: { type: string; code: string | null; index: number }[] }).spans;
    const phoneIndex = spans.find((s) => s.type === "phone")!.index;
    const idIndex = spans.find((s) => s.type === "id_card")!.index;
    const idCode = spans.find((s) => s.type === "id_card")!.code!;
    const nameStart = TEXT.indexOf(NAME);

    const detectedName = session.spansView().find((s) => s.start === nameStart && s.end === nameStart + NAME.length);
    if (detectedName) assert.equal((await post("/api/decision", { op: "drop", index: detectedName.index })).status, 200);

    const confirmRes = await post("/api/decision", { op: "confirm", index: phoneIndex });
    assert.equal(confirmRes.status, 200);

    const exemptRes = await post("/api/decision", { op: "exempt", index: phoneIndex });
    assert.equal(exemptRes.status, 200);
    assert.deepEqual((exemptRes.data as { whitelist: string[] }).whitelist, [PHONE]);

    const patchRes = await post("/api/decision", {
      op: "patch_add", start: nameStart, end: nameStart + NAME.length, type: "name", action: "code",
    });
    assert.equal(patchRes.status, 200);

    const annotateRes = await post("/api/decision", { op: "annotate", index: idIndex, action: "keep" });
    assert.equal(annotateRes.status, 200);

    const renameRes = await post("/api/decision", { op: "rename_code", code: idCode, display: "〈证件甲〉" });
    assert.equal(renameRes.status, 200);

    // undo the annotation, redo it back (server round trip)
    const undoRes = await post("/api/decision", { op: "undo" });
    assert.equal(undoRes.status, 200);
    assert.equal(
      (undoRes.data as { spans: { index: number; action: string }[] }).spans.find((s) => s.index === idIndex)!.action,
      "code",
    );
    const redoRes = await post("/api/decision", { op: "redo" });
    assert.equal(redoRes.status, 200);
    assert.equal(
      (redoRes.data as { spans: { index: number; action: string }[] }).spans.find((s) => s.index === idIndex)!.action,
      "keep",
    );

    // a decision error surfaces as a named 422, not a silent pass (the exempt
    // surface blocks patches too — lift the exemption first)
    const badPatch = await post("/api/decision", {
      op: "patch_add", start: TEXT.indexOf(ID), end: TEXT.indexOf(ID) + ID.length,
      type: "name", action: "code",
    });
    assert.equal(badPatch.status, 422);
    assert.match(badPatch.data.error as string, /review_patch_overlap/);

    // Every edit invalidates prior confirmations. Confirm the final active plan.
    const confirmed = session.spansView().filter((s) => s.status === "active");
    for (const span of confirmed) assert.equal((await post("/api/decision", { op: "confirm", index: span.index })).status, 200);
    // apply: the reviewed plan is rendered and written out
    const applyRes = await post("/api/apply", {});
    assert.equal(applyRes.status, 200, JSON.stringify(applyRes.data));
    const applyData = applyRes.data as { counts: Record<string, number>; output: string; text: string };
    assert.equal(applyData.counts.code, 1);
    assert.ok(applyData.text.includes("原告<原告A>"));
    assert.equal(applyData.text.split(PHONE).length - 1, 2, "exempt surface untouched in output");
    assert.ok(existsSync(outFile), "sanitized output written");
    assert.equal(readFileSync(outFile, "utf8"), applyData.text);

    // double apply refused
    const reApply = await post("/api/apply", {});
    assert.equal(reApply.status, 422);
    assert.match(reApply.data.error as string, /review_already_applied/);

    // decisions frozen after apply
    const frozen = await post("/api/decision", { op: "undo" });
    assert.equal(frozen.status, 422);

    // the archive on disk holds the walkthrough: open/confirm/exempt/patch/
    // annotate/rename/undo/redo/apply with seq 1..n
    const raw = JSON.parse(readFileSync(reviewEventsPath(vault, "m10"), "utf8")) as {
      events: { seq: number; kind: string }[]; whitelist: { surface: string }[];
    };
    const kinds = raw.events.map((e) => e.kind);
    assert.deepEqual(kinds, [
      "session_open", ...(detectedName ? ["drop"] : []), "confirm", "exempt", "patch_add", "annotate", "rename_code", "undo", "redo", ...confirmed.map(() => "confirm"), "apply",
    ]);
    assert.ok(raw.events.every((e, i) => e.seq === i + 1));
    assert.deepEqual(raw.whitelist.map((w) => w.surface), [PHONE]);

    // the persisted code table restores the alias (whitelist untouched)
    const persisted = CodeLedger.load(ledgerPath!);
    const restored = persisted.restore(readFileSync(outFile, "utf8"));
    assert.equal(restored.text, TEXT);
    await engine.dispose();
  } finally {
    serverHandle?.close();
    await serverHandle?.closed;
    await reviewEngine?.dispose();
    rmSync(vault, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("cli: lca review serves the panel, archives decisions, exits 0 on shutdown", async () => {
  const vault = tempVault();
  // 票36 fixture fix: input/output live OUTSIDE the vault root — the vault
  // exclusivity check (ledger/security) correctly refuses a vault root that
  // contains foreign files, so a fixture inside it fails closed at startup.
  const scratch = mkdtempSync(join(tmpdir(), "lca-review-io-"));
  const inFile = join(scratch, "诉状-合成.txt");
  const outFile = join(scratch, "诉状-合成.out.txt");
  writeFileSync(inFile, TEXT, "utf8");
  const child = spawn(process.execPath, [
    join(here, "..", "src", "cli", "lca.ts"),
    "review",
    "--matter", "cli-m1",
    "--in", inFile,
    "--out", outFile,
  ], {
    env: { ...process.env, LCA_VAULT_ROOT: vault },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr!.on("data", (chunk) => { stderr += String(chunk); });
  try {
    const base = await new Promise<string>((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => reject(new Error(`no panel url; stderr=${stderr}`)), 30_000);
      child.stdout!.on("data", (chunk) => {
        out += String(chunk);
        const match = /review panel: (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]!);
        }
      });
      child.on("exit", (code) => reject(new Error(`exited early ${code}; stderr=${stderr}`)));
    });

    const post = (path: string, body: unknown) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-lca-review": "1" },
        body: JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, data: (await r.json()) as Record<string, unknown> }));

    const state = await fetch(`${base}/api/state`).then((r) => r.json()) as {
      spans: { index: number; type: string; start: number; end: number; status: string }[];
    };
    const idIndex = state.spans.find((s) => s.type === "id_card")!.index;
    const detectedName = state.spans.find((s) => s.start === TEXT.indexOf(NAME) && s.end === TEXT.indexOf(NAME) + NAME.length);
    if (detectedName) assert.equal((await post("/api/decision", { op: "drop", index: detectedName.index })).status, 200);
    const patchRes = await post("/api/decision", {
      op: "patch_add", start: TEXT.indexOf(NAME), end: TEXT.indexOf(NAME) + NAME.length,
      type: "name", action: "code",
    });
    assert.equal(patchRes.status, 200);
    const finalState = await fetch(`${base}/api/state`).then((r) => r.json()) as typeof state;
    for (const span of finalState.spans.filter((s) => s.status === "active")) assert.equal((await post("/api/decision", { op: "confirm", index: span.index })).status, 200);
    const applyRes = await post("/api/apply", {});
    assert.equal(applyRes.status, 200, `apply: ${JSON.stringify(applyRes.data)}`);
    assert.ok(applyDataIncludes(applyRes.data, "原告<原告A>"));

    // shutdown path: the CLI archives, closes and exits 0
    const shutdown = await post("/api/shutdown", {});
    assert.equal(shutdown.status, 200);
    const code = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no exit; stderr=${stderr}`)), 30_000);
      child.on("exit", (c) => { clearTimeout(timer); resolve(c ?? -1); });
    });
    assert.equal(code, 0, `exit code; stderr=${stderr}`);

    // vault matter record: code table + decision archive on disk
    assert.ok(existsSync(matterLedgerPath(vault, "cli-m1")), "code table saved at close");
    const raw = JSON.parse(readFileSync(reviewEventsPath(vault, "cli-m1"), "utf8")) as {
      events: { kind: string }[];
    };
    assert.ok(raw.events.some((e) => e.kind === "apply"), "apply event archived");
    assert.ok(existsSync(outFile), "sanitized output written");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.on("exit", () => resolve());
    });
    rmSync(vault, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("cli: review usage errors exit 2 (matter/input required)", async () => {
  const cliPath = join(here, "..", "src", "cli", "lca.ts");
  const noMatter = spawnSync(process.execPath, [cliPath, "review", "--in", "x.txt"], {
    input: "", encoding: "utf8", timeout: 30_000,
  });
  assert.equal(noMatter.status, 2);
  assert.ok(noMatter.stderr!.includes("usage error"));
  const noInput = spawnSync(process.execPath, [cliPath, "review", "--matter", "m"], {
    input: "", encoding: "utf8", timeout: 30_000,
  });
  assert.equal(noInput.status, 2);
  assert.ok(noInput.stderr!.includes("usage error"));
});

function applyDataIncludes(data: Record<string, unknown>, needle: string): boolean {
  return typeof data.text === "string" && data.text.includes(needle);
}
