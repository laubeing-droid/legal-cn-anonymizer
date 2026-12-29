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
import { backupRecords, personalBackup, readBackupRecords, readPersonalBackup, type PersonalParts } from "../src/review/studio-backup.ts";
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

test("project transfer preserves separate tables, empty parts and chunk boundaries", async () => {
  const password = randomBytes(24).toString("hex");
  const records: PersonalParts[] = [
    [Buffer.from("header"), Buffer.alloc(123), Buffer.alloc(0), Buffer.alloc(0)],
    [Buffer.from("another"), randomBytes(4 * 1024 * 1024), Buffer.alloc(37), randomBytes(512)],
  ];
  const frames = await Array.fromAsync(backupRecords(records,password));
  const file = Buffer.concat(frames);
  assert.equal(frames.length,2);
  const copy = await readBackupRecords(file,password);
  assert.equal(copy.length,2);
  for (const [i,item] of copy.entries())
    assert.ok(item.every((part,j) => part.equals(records[i]![j]!)));
  await assert.rejects(readPersonalBackup(file,password));
  await assert.rejects(readBackupRecords(frames[0]!,password));
  await assert.rejects(readBackupRecords(Buffer.concat([...frames,...frames]),password));
});

test("restart repairs interrupted retirement and explicit cleanup also works after a damaged snapshot", async () => {
  const { editionStore } = await import("../src/review/edition-store.ts");
  const { sha } = await import("../src/review/edition.ts");
  const { ensurePrivateVault } = await import("../src/ledger/security.ts");
  const { approvalPath, saveReviewApproval } = await import("../src/review/approval.ts");
  const { existsSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "lca-retirement-"));
  try {
    ensurePrivateVault(root);
    const store = editionStore(root);
    const id = randomUUID(),
      bytes = Buffer.from("合成材料");
    const first = store.create(
      {
        id,
        sourceId: id,
        revision: 1,
        recipient: "AI",
        terms: [],
        name: "测试.txt",
        ext: ".txt",
        size: bytes.length,
        created: 1,
        hash: sha(bytes),
      },
      bytes,
    );
    const second = store.create({ ...first, id: randomUUID(), revision: 2 }, bytes);
    const listed = store.load();
    assert.ok(listed.get(first.id)?.retired && !listed.get(second.id)?.retired);
    const copy = Buffer.from("副本");
    for (const item of [first, second]) saveReviewApproval(root, bytes, copy, {}, item.id);
    writeFileSync(store.result(first), copy);
    writeFileSync(store.source(first), Buffer.from("损坏的原件"));
    store.hide(first, true);
    store.purge(first);
    assert.ok(!existsSync(approvalPath(root, first.id, bytes, copy)));
    assert.ok(existsSync(approvalPath(root, second.id, bytes, copy)));
    assert.ok(store.original(second).equals(bytes));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("project scope separates recipients and homonyms without sharing signed tables", async () => {
  const {projectLabel,projectNamespace} = await import("../src/review/edition.ts");
  const a=edition({id:randomUUID(),sourceId:randomUUID(),revision:1,created:1,terms:[],ext:".txt",
    hash:"0".repeat(64),name:"证据.txt",size:123,recipient:"AI",
    project:{name:"合成材料",seed:randomBytes(32).toString("hex")}});
  const b=edition({...a,id:randomUUID(),sourceId:randomUUID()});
  const role=projectLabel(projectNamespace(a)!);
  const same=projectLabel(projectNamespace(b)!);
  const other=projectLabel(projectNamespace({...a,recipient:"同事"})!);
  const next=projectLabel(projectNamespace({...a,project:{name:a.project!.name,seed:randomBytes(32).toString("hex")}})!);
  assert.equal(role("甲","原告"),same("甲","原告"));
  assert.equal(new Set([role("甲","原告"),role("乙","原告"),role("甲","被告"),other("甲","原告"),next("甲","原告")]).size,5);
  assert.notEqual(editionHash(a),editionHash({...a,maskCounsel:true}));
  assert.notEqual(editionHash(a),editionHash({...a,extraOcr:true}));
  assert.throws(()=>edition({...a,project:{name:"",seed:"no"}}));
});
