import { createEngine } from "../../../../packages/engine/src/index.ts";
import { openStudioDraft } from "../../../../packages/engine/src/review/draft.ts";
import { prepareVisualReview } from "../../../../packages/engine/src/review/visual.ts";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const engineDir = new URL("../../../../packages/engine/", import.meta.url);
const { PDFDocument } = createRequire(new URL("package.json", engineDir))(
  "@cantoo/pdf-lib",
);
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { deepEqual, equal, throws } from "node:assert/strict";

if (!process.argv[2]) throw Error("请指定 image.py 的输出目录");
const dir = resolve(process.argv[2]) + "/";
process.chdir(fileURLToPath(engineDir));
const root = mkdtempSync(tmpdir() + "/visual-");
const id = randomUUID(),
  store = () => openStudioDraft(root, id, "a".repeat(64), "visual");
const pdf = await PDFDocument.create();
const img = await pdf.embedPng(readFileSync(dir + "付款凭证.png"));
for (let i = 0; i < 2; i++)
  pdf
    .addPage([485, 285])
    .drawImage(img, { x: 0, y: 0, width: 485, height: 285 });
const src = await pdf.save();
writeFileSync(dir + "twins.pdf", src);
const engine = createEngine({ mode: "alias" });
const open = () => prepareVisualReview(src, { format: "pdf" });
const session = await open();
let next;
try {
  await session.detect(engine);
  session.attachManualDraft(store());
  function edit(op, page, box) {
    session.decision({
      op,
      page,
      box,
      revision: session.snapshot().pages[page].revision,
    });
  }
  edit("add", 0, { x: 60, y: 422, width: 85, height: 68, shape: "rect" });
  edit("add", 1, { x: 60, y: 45, width: 85, height: 67, shape: "rect" });
  edit("undo", 1);
  edit("redo", 1);
  const expected = session
    .snapshot()
    .pages.map((p) =>
      p.boxes.filter((b) => b.kind === "manual").map((b) => b.y),
    );
  await session.dispose();
  next = await open();
  const work = next.detect(engine, { pageConcurrency: 1 });
  await next.panelReady();
  next.attachManualDraft(store());
  console.log(
    JSON.stringify({
      atPanelOpen: next.snapshot().pages.map((p) => !!p.assessment),
      expected,
    }),
  );
  await work;
  const actual = next
    .snapshot()
    .pages.map((p) =>
      p.boxes.filter((b) => b.kind === "manual").map((b) => b.y),
    );
  console.log(JSON.stringify({ actual, status: next.snapshot().manualDraft }));
  deepEqual(expected, [[422], [45]]);
  deepEqual(actual, expected);
  for (const p of next.snapshot().pages) {
    equal(p.confirmed, false);
    const cmd = { op: "confirm", page: p.index, revision: p.revision };
    throws(() => next.decision(cmd), /visual_actual_preview_required/);
    await next.original(p.index);
    await next.preview(p.index, p.revision);
    next.decision(cmd);
  }
  const { output, plan } = await next.renderApproved();
  writeFileSync(dir + "output.pdf", output);
  console.log(
    JSON.stringify({
      freshPreviewRequired: true,
      bytes: output.length,
      verification: plan.verification.status,
    }),
  );
} finally {
  await session.dispose();
  await next?.dispose();
  await engine.dispose();
  rmSync(root, { force: true, recursive: true });
}
