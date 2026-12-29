import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { createEngine } from "../src/engine.ts";
import { verifyReviewApproval } from "../src/review/approval.ts";
import { prepareVisualReview, startVisualReviewServer } from "../src/review/visual.ts";

test("a duplicate visual apply cannot unlock an in-flight retry or admit an edit", async () => {
  const root = mkdtempSync(join(tmpdir(), "visual-apply-"));
  const vaultRoot = join(root, "vault"), outPath = join(root, "copy.png"), matterId = "synthetic-retry";
  const input = await sharp({ create: { width: 240, height: 160, channels: 3, background: "white" } }).png().toBuffer();
  const session = await prepareVisualReview(input, { format: "image" });
  const engine = createEngine({ mode: "alias" });
  let plan: unknown;
  const server = await startVisualReviewServer({
    session, vaultRoot, outPath, matterId, onPlan: value => { plan = value; },
  });
  const api = server.url + "api/";
  const post = (path: string, body: object = {}) => fetch(api + path, {
    method: "POST", body: JSON.stringify(body),
    headers: { origin: new URL(api).origin, "x-lca-review": "1", "content-type": "application/json" },
  });
  const state = async () => (await (await fetch(api + "state")).json()) as ReturnType<typeof session.snapshot>;
  const rescan = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  try {
    await session.detect(engine, { vaultRoot });
    const box = { x: 42, y: 35, width: 32, height: 16, shape: "rect" };
    const edit = { op: "add", page: 0, box, revision: (await state()).pages[0]!.revision };
    assert.equal((await post("decision", edit)).status, 200);
    const revision = (await state()).pages[0]!.revision;
    const view = async (kind: string) => {
      const response = await fetch(api + "page?page=0&revision=" + revision + "&view=" + kind);
      assert.equal(response.status, 200);
      return Buffer.from(await response.arrayBuffer());
    };
    const original = await view("original"), candidate = await view("candidate");
    assert.ok(!original.equals(candidate));
    assert.equal((await post("decision", { op: "confirm", page: 0, revision })).status, 200);

    // A real destination conflict must preserve the previous file and allow retry.
    writeFileSync(outPath, "existing", { flag: "wx" });
    const conflict = await post("apply");
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { error: "visual_save_failed" });
    assert.equal(readFileSync(outPath, "utf8"), "existing");
    assert.equal((await state()).phase, "reviewing");
    unlinkSync(outPath);

    // Control only when the real detector returns. Never substitute its answer.
    const detect = engine.detectText.bind(engine);
    engine.detectText = async (...args) => {
      const actual = await detect(...args);
      rescan.resolve();
      await resume.promise;
      return actual;
    };
    const first = post("apply");
    await Promise.race([rescan.promise, first.then(r => assert.fail("early apply " + r.status))]);
    assert.equal((await state()).phase, "applying");
    const duplicate = await post("apply");
    const phase = (await state()).phase;
    const change = await post("decision", { ...edit, revision, box: { ...box, x: 130 } });
    assert.equal(existsSync(outPath), false);
    resume.resolve();
    const signed = await first;
    assert.deepEqual(
      { duplicate: duplicate.status, phase, edit: change.status, first: signed.status },
      { duplicate: 409, phase: "applying", edit: 409, first: 200 },
    );
    const done = await state();
    assert.equal(done.phase, "applied");
    assert.equal(done.pages[0]!.revision, revision);
    const output = readFileSync(outPath);
    assert.ok(candidate.equals(output));
    verifyReviewApproval(vaultRoot, input, output, plan, matterId);
  } finally {
    resume.resolve();
    server.close();
    await server.closed;
    await engine.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
