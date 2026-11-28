// Ticket-25 dual-form release face — fast unit level (the full install /
// pack / host-mount machine run lives in tools/verify-dualform.ts, wired as
// the `verify:dualform` script). Covered here: the single-version-source
// identity triple, the receipt/ledger creator signature (版本漂移机制 #1/#2),
// the plugin-face module shape (name/inject/status/apply named refusal),
// and the hardened matter-lock exclusive create (机制 #4). All material is
// synthetic; temp dirs under the OS temp dir. Run: npm test (node --test).

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import {
  CodeLedger,
  createEngine,
  creatorTag,
  DSH_CHANNEL,
  identityTriple,
  PACKAGE_NAME,
  RuntimeDependencyError,
  acquireMatterLock,
  releaseMatterLock,
  MatterBusyError,
  matterLedgerPath,
  MATTER_LOCK_SCHEMA,
} from "../src/index.ts";
import * as dshFace from "../src/dsh.ts";

const here = import.meta.dirname;
const tempRoots: string[] = [];
after(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

function freshRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

test("identity: package.json is the single version source (机制 #1)", () => {
  const pkg = JSON.parse(
    readFileSync(join(here, "..", "package.json"), "utf8"),
  ) as { name: string; version: string; dsh: { channel: string } };
  assert.equal(PACKAGE_NAME, pkg.name);
  assert.equal(DSH_CHANNEL, pkg.dsh.channel);
  const triple = identityTriple();
  assert.equal(triple.package, pkg.name);
  assert.equal(triple.version, pkg.version);
  assert.equal(triple.channel, pkg.dsh.channel);
  // modelReleaseTag is an honest display value, never a made-up number
  assert.equal(typeof triple.modelReleaseTag, "string");
  assert.ok(triple.modelReleaseTag.length > 0);
});

test("identity: creator tag is <pkg>@<version> (机制 #2)", () => {
  assert.equal(creatorTag(), `${PACKAGE_NAME}@${identityTriple().version}`);
});

test("receipt: scrub receipt signs creator + schema version", async () => {
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const result = await engine.scrubText("联系电话13812345678，请归档。");
    assert.equal(result.receipt.schemaVersion, "sanitization-report-v1");
    assert.equal(result.receipt.creator, creatorTag());
  } finally {
    await engine.dispose();
  }
});

test("ledger: saved code-table header carries creator (机制 #2)", () => {
  const dir = freshRoot("lca-dualform-ledger-");
  const path = matterLedgerPath(dir, "matter-sign");
  const ledger = new CodeLedger("matter-sign");
  ledger.allocateFor({ surface: "13812345678", splitTag: null }, "电话号码", "fileA");
  ledger.save(path);
  const raw = JSON.parse(readFileSync(path, "utf8")) as { creator?: unknown; schemaVersion?: unknown };
  assert.equal(raw.creator, creatorTag());
  assert.equal(raw.schemaVersion, "code-table-v1");
  // v1 (and any file with extra header fields) still loads — 向后兼容一版.
  const loaded = CodeLedger.load(path);
  assert.equal(loaded.matterId, "matter-sign");
});

test("dsh face: module shape (name/inject/status triple) per the host contract", async () => {
  assert.equal(dshFace.name, PACKAGE_NAME);
  assert.deepEqual(dshFace.inject, ["tools"]);
  const status = await dshFace.status();
  const triple = identityTriple();
  assert.deepEqual(status, triple);
});

test("dsh face: apply without the host-provided shim = named refusal (fail-closed)", async () => {
  const calls: unknown[] = [];
  await assert.rejects(
    () =>
      dshFace.apply(
        { tools: { register: (d: unknown) => void calls.push(d) } },
        { vaultDir: freshRoot("lca-dualform-vault-") },
      ),
    /dsh_tools_absent/,
  );
  assert.equal(calls.length, 0, "no half-mounted tool registrations");
});

test("RuntimeDependencyError is the named soft-failure carrier", () => {
  const error = new RuntimeDependencyError("detail");
  assert.match(error.message, /^runtime_dependency_absent:/);
});

test("matter lock: exclusive create — second holder in-process is busy (机制 #4)", () => {
  const dir = freshRoot("lca-dualform-lock-");
  const first = acquireMatterLock(dir, "matter-lock-a");
  assert.ok(existsSync(first));
  assert.throws(() => acquireMatterLock(dir, "matter-lock-a"), MatterBusyError);
  releaseMatterLock(first);
  // after release the record is free again
  const again = acquireMatterLock(dir, "matter-lock-a");
  releaseMatterLock(again);
});

test("matter lock: a lock file that already exists (race loser path) = busy for a live holder", () => {
  const dir = freshRoot("lca-dualform-lock2-");
  const path = matterLedgerPath(dir, "matter-lock-b");
  const lockPath = join(dirname(path), "lock.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    lockPath,
    `${JSON.stringify({ schemaVersion: MATTER_LOCK_SCHEMA, matterId: "matter-lock-b", pid: process.pid, acquiredAt: "synthetic" })}\n`,
    "utf8",
  );
  assert.throws(() => acquireMatterLock(dir, "matter-lock-b"), MatterBusyError);
});

test("matter lock: stale (dead pid) lock is taken over; corrupt lock is taken over", () => {
  const dir = freshRoot("lca-dualform-lock3-");
  const path = matterLedgerPath(dir, "matter-lock-c");
  const lockPath = join(dirname(path), "lock.json");
  mkdirSync(dirname(path), { recursive: true });
  // dead pid (no live process carries 2**31 - 1)
  writeFileSync(
    lockPath,
    `${JSON.stringify({ schemaVersion: MATTER_LOCK_SCHEMA, matterId: "matter-lock-c", pid: 2 ** 31 - 1, acquiredAt: "synthetic" })}\n`,
    "utf8",
  );
  const taken = acquireMatterLock(dir, "matter-lock-c");
  assert.equal(JSON.parse(readFileSync(taken, "utf8")).pid, process.pid);
  releaseMatterLock(taken);
  // corrupt payload: not a live holder — takeover
  writeFileSync(lockPath, "not-json", "utf8");
  const recovered = acquireMatterLock(dir, "matter-lock-c");
  assert.equal(JSON.parse(readFileSync(recovered, "utf8")).pid, process.pid);
  releaseMatterLock(recovered);
});
