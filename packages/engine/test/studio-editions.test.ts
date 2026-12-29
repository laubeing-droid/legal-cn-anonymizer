import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { CodeLedger } from "../src/ledger/ledger.ts";
import { renderCode } from "../src/writeback/gaps.ts";
import {
  edition,
  editionHash,
  signedTextFields,
  restoreFields,
  rewriteFields,
} from "../src/review/edition.ts";
import { personalBackup, readPersonalBackup } from "../src/review/studio-backup.ts";
import type { RenderPlan } from "../src/engine.ts";

test("the signed destination, rule list, exact snapshot and revision have independent identities", () => {
  const id = randomUUID();
  const item = edition({
    id,
    name: "样例.txt",
    ext: ".txt",
    sourceId: id,
    revision: 1,
    created: 1,
    recipient: "AI",
    terms: ["合成项"],
    size: 12,
    hash: "a".repeat(64),
  });
  const original = editionHash(item);
  assert.equal(editionHash(JSON.parse(JSON.stringify(item))), original);
  for (const change of [
    { recipient: "同事" as const },
    { terms: [] },
    { hash: "b".repeat(64) },
    { sourceId: randomUUID() },
    { revision: 2 },
  ])
    assert.notEqual(editionHash({ ...item, ...change }), original);
  for (const name of ["../sample.txt", "a\\sample.txt", "a.bat", "a\u202e.txt"])
    assert.throws(() => edition({ ...item, name }));
});

test("signed replacements never restore a literal duplicate or an unrendered entry, rewritten text requires selected fields", () => {
  const ledger = new CodeLedger(randomUUID());
  const surface = "皇甫\n虚甲";
  const code = ledger.allocateFor({ surface, splitTag: "原告" }, "原告").code;
  const unused = ledger.allocateFor({ surface: "另一人", splitTag: null }, "被告").code;
  const encoded = renderCode(surface, code);
  const source = surface + "支付本金，附引文 " + encoded;
  const result = encoded + source.slice(surface.length);
  const plan = {
    spans: [{ start: 0, end: surface.length, role: "原告", type: "name", action: "code" }],
  } as RenderPlan;
  const fields = signedTextFields(source, result, plan, ledger);
  assert.equal(fields.length, 1);
  assert.ok(restoreFields(result, fields).text === source);
  const changed = [encoded, code, unused, encoded, code + "〔1〕"].join(" ");
  const proposed = rewriteFields(changed, fields);
  assert.equal(proposed.length, 2);
  assert.ok(
    restoreFields(changed, [proposed[1]!]).text ===
      [encoded, code, unused, surface, code + "〔1〕"].join(" "),
  );
  assert.throws(() => signedTextFields(source, result, plan, new CodeLedger(randomUUID())));
  assert.throws(() => signedTextFields(source, result + "!", plan, ledger));
});

test("personal transfer refuses a wrong password, corrupted data and reordered or missing LAPX records", async () => {
  const password = randomBytes(24).toString("hex");
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 1, 0x42);
  const parts: [Buffer, Buffer, Buffer, Buffer] = [
    Buffer.from("{}"),
    bytes,
    Buffer.from("prepared"),
    Buffer.alloc(0),
  ];
  const frames: Buffer[] = [];
  for await (const frame of personalBackup(parts, password)) frames.push(frame);
  assert.equal(frames.length, 2);
  const file = Buffer.concat(frames);
  assert.ok(!file.includes(password));
  const restored = await readPersonalBackup(file, password);
  assert.ok(restored.every((piece, index) => piece.equals(parts[index]!)));
  await assert.rejects(readPersonalBackup(file, password + "!"));
  await assert.rejects(readPersonalBackup(frames[0]!, password));
  await assert.rejects(readPersonalBackup(Buffer.concat([frames[1]!, frames[0]!]), password));
  const altered = Buffer.from(file);
  altered[500] ^= 1;
  await assert.rejects(readPersonalBackup(altered, password));
});
