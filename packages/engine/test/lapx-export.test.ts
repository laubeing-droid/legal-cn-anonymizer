import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { exportCodeTableToLapx, migrateLapxPrivateToCodeTable, unsealLapx } from "../src/compat/lapx.ts";
import { createEngine } from "../src/index.ts";
const here = fileURLToPath(new URL(".", import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, "fixtures/oldrepo-portable-sample.lapx"), "utf8"));
const password = "synthetic-pass-тExperiment-01";

test("F18 old -> TS -> old preserves every legacy private field and crypto contract", () => {
  const state = unsealLapx(fixture, password).state as Record<string, unknown>;
  const table = JSON.parse(migrateLapxPrivateToCodeTable(state).codeTableJson);
  const { envelope, differences } = exportCodeTableToLapx(table, "new-pass", { legacyState: state, receipts: [{ status: "REVIEW_REQUIRED" }] });
  const back = unsealLapx(envelope, "new-pass").state as Record<string, unknown>;
  const { lca_portable, ...legacy } = back;
  assert.deepEqual(legacy, state);
  assert.deepEqual((lca_portable as any).receipts.map(JSON.parse), [{ status: "REVIEW_REQUIRED" }]);
  assert.deepEqual(JSON.parse(migrateLapxPrivateToCodeTable(back).codeTableJson), table);
  assert.deepEqual(envelope.kdf_params, fixture.kdf_params);
  assert.equal(differences.length, 3);
  assert.throws(() => unsealLapx(envelope, password));
});

test("F18 native TS table retains split tags, history, mask/keep records and real engine receipts", async () => {
  const engine = createEngine({ ner: false });
  let receipt;
  try { receipt = (await engine.scrubText("合成联系13812345678")).receipt; } finally { await engine.dispose(); }
  const table = { schemaVersion: "code-table-v1", matterId: "native-demo", entries: [
    { surface: "合成人名", display: "人物B", displayHistory: ["人物A", "人物B"], splitTag: "role", prefix: "人物", sequence: 1, code: "人物A", occurrences: { doc: 2 } },
  ], records: [{ track: "keep", surface: "合成日期", splitTag: null, occurrences: {} }] };
  const { envelope } = exportCodeTableToLapx(table, "pw", { receipts: [receipt] });
  const back = unsealLapx(envelope, "pw").state as any;
  assert.equal(back.identifier_aliases.length, 2);
  assert.match(back.matter_secret_b64, /^[0-9a-f]{64}$/);
  assert.deepEqual(JSON.parse(migrateLapxPrivateToCodeTable(back).codeTableJson), table);
  assert.deepEqual(JSON.parse(back.lca_portable.receipts[0]), JSON.parse(JSON.stringify(receipt)));
  assert.throws(() => exportCodeTableToLapx(table, "pw", { legacyState: { matter_id: "wrong" } }));
});

test("F18 CLI import/export preserves snapshot and refuses overwrite", () => {
  const dir = mkdtempSync(join(tmpdir(), "lca-f18-cli-"));
  try {
    const cli = join(here, "../src/cli/lca.ts");
    const env = { ...process.env, LCA_VAULT_ROOT: join(dir, "vault") };
    const run = (args: string[], pw: string) => spawnSync(process.execPath, [cli, "lapx", ...args, "--password-stdin"], { env, input: pw + "\n", encoding: "utf8" });
    const input = join(dir, "in.lapx"); const output = join(dir, "out.lapx");
    writeFileSync(input, JSON.stringify(fixture));
    assert.equal(run(["import", "--in", input], password).status, 0);
    assert.equal(run(["export", "--matter", "compat-demo-0001", "--out", output], "fresh").status, 0);
    const back = unsealLapx(JSON.parse(readFileSync(output, "utf8")), "fresh").state as any;
    delete back.lca_portable;
    assert.deepEqual(back, unsealLapx(fixture, password).state);
    assert.equal(run(["export", "--matter", "compat-demo-0001", "--out", output], "fresh").status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("F18 Python imports TS and reexports unchanged fields (Windows DPAPI, Unix memory only)", () => {
  const dir = mkdtempSync(join(tmpdir(), "lca-f18-old-"));
  try {
    const state = unsealLapx(fixture, password).state as Record<string, unknown>;
    const table = JSON.parse(migrateLapxPrivateToCodeTable(state).codeTableJson);
    const { envelope } = exportCodeTableToLapx(table, "cross-pass", { legacyState: state });
    const input = join(dir, "in.lapx"); const output = join(dir, "out.lapx");
    writeFileSync(input, JSON.stringify(envelope));
    const windows = process.platform === "win32";
    const script = windows ? ["import sys", "from pathlib import Path", "sys.path.insert(0, sys.argv[1])", "from legal_anonymizer.application.portable_service import import_portable, export_portable", "root=Path(sys.argv[2])/'vault'", "mid=import_portable(root, Path(sys.argv[2])/'in.lapx', password='cross-pass')", "export_portable(root, mid, Path(sys.argv[2])/'out.lapx', password='back-pass')", "print('OLD_IMPORT_EXPORT_OK')"].join("\n") : `import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from legal_anonymizer.application.portable_service import import_portable, read_envelope, write_envelope
from legal_anonymizer.security.dpapi_vault import VaultError
d = Path(sys.argv[2])
source = d/'in.lapx'
import os, stat
os.umask(0o022)  # common desktop default must not create a readable vault
try:
    import_portable(d/'vault', source, password='cross-pass')
except VaultError as exc:
    assert exc.code == 'mapping_vault_unavailable'
else:
    raise RuntimeError('must not persist a private vault without DPAPI')
assert stat.S_IMODE((d/'vault').stat().st_mode) == 0o700
assert stat.S_IMODE((d/'vault'/'compat-demo-0001').stat().st_mode) == 0o700
assert not list((d/'vault').rglob('private.dpapi'))
mid, snapshot = read_envelope(source, password='cross-pass')
write_envelope(snapshot, mid, d/'out.lapx', password='back-pass')
print('OLD_IMPORT_EXPORT_OK')`;
    const scriptPath = join(dir, "bridge.py"); writeFileSync(scriptPath, script);
    const stdout = execFileSync(windows ? "py" : "python3", [...(windows ? ["-3"] : []), scriptPath, join(here, "../../../src"), dir], { encoding: "utf8" });
    assert.match(stdout, /OLD_IMPORT_EXPORT_OK/);
    const back = unsealLapx(JSON.parse(readFileSync(output, "utf8")), "back-pass").state as any;
    delete back.lca_portable;
    assert.deepEqual(back, state);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

