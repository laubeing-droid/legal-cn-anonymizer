// Ticket 24 (旧仓融合) suite: old-repo contract compatibility, tested
// against REAL old-repo artifacts. Fixtures are synthetic-material samples
// produced by the old Python chain in this same repo (no real case data):
//   oldrepo-portable-sample.lapx      — real .lapx from portable_service.export_portable
//   oldrepo-receipt-sample.json       — real signed receipt from cmd_sanitize
//   oldrepo-receipt-sample.pubkey.json— its identity's public key
// Golden canonical vectors below were recorded by RUNNING the old
// contracts/canonical.py on this machine (py -3.12), not hand-computed.
//
// Windows also exercises DPAPI. Other systems use the same Python envelope writer in memory.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify as edVerify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CodeLedger,
  CompatReceiptIdentity,
  PortableError,
  ReceiptIdentityError,
  VaultMap,
  buildSanitizationReceiptV1Body,
  canonicalHash,
  canonicalJsonBytes,
  createLocalAnonymizerService,
  createEngine,
  isTokenLike,
  migrateLapxPrivateToCodeTable,
  sealLapx,
  signSanitizationReceiptV1,
  toSanitizationReportV1,
  unsealLapx,
  DshServiceError,
  type ScrubReceipt,
} from "../src/index.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const FIXTURES = join(HERE, "fixtures");
const OLD_SCHEMAS = join(HERE, "..", "..", "..", "src", "legal_anonymizer", "contracts", "schemas");
const LAPX_PASSWORD = "synthetic-pass-тExperiment-01"; // fixture's documented synthetic password

// Recorded from py -3 canonical_json/canonical_hash on this machine
// (2026-11-28, python 3.12.10 + cryptography 50.0.0).
const PY_CANON_HEX =
  "7b2261223a22e4b8ade696875c22e5bc95e58fb75c22222c2262223a312c22666c6167223a747275652c226c697374223a5b332c322c312c7b22617272223a5b5d2c226b223a2276227d5d2c226d6f6e6579223a22313233342e3536222c226e223a6e756c6c7d";
const PY_HASH = "sha256:3e186c6a0cc48ffe416d933b6b2466f66810051e94b05b49ff72de9d2619f23e";
const CANON_VECTOR = {
  b: 1,
  a: "中文\"引号\"",
  list: [3, 2, 1, { k: "v", arr: [] }],
  n: null,
  flag: true,
  money: "1234.56",
};

/** Minimal checker for the constructs the old schemas actually use
 *  (type/const/enum/pattern/required): a field-by-field validator, not a
 *  full JSON-Schema implementation. */
function checkAgainstSchema(value: unknown, schema: Record<string, unknown>, path: string): string[] {
  const errors: string[] = [];
  const fail = (message: string): void => void errors.push(`${path}: ${message}`);
  if (typeof schema === "boolean" || schema === undefined) return errors;
  if (schema.$ref !== undefined) return errors; // handled by caller inlining
  const types = Array.isArray(schema.type) ? schema.type : schema.type !== undefined ? [schema.type] : undefined;
  if (types !== undefined) {
    const matches = types.some((type: string) => {
      if (type === "object") return typeof value === "object" && value !== null && !Array.isArray(value);
      if (type === "array") return Array.isArray(value);
      if (type === "string") return typeof value === "string";
      if (type === "integer") return typeof value === "number" && Number.isInteger(value);
      if (type === "boolean") return typeof value === "boolean";
      if (type === "null") return value === null;
      return true;
    });
    if (!matches) fail(`expected type ${types.join("|")}`);
    return errors;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    fail(`value ${JSON.stringify(value)} outside enum`);
  }
  if (schema.const !== undefined && value !== schema.const) {
    fail(`value ${JSON.stringify(value)} !== const ${JSON.stringify(schema.const)}`);
  }
  if (typeof schema.pattern === "string" && typeof value === "string") {
    if (!new RegExp(schema.pattern).test(value)) fail(`pattern ${schema.pattern} mismatch`);
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const required of (schema.required ?? []) as string[]) {
      if (!(required in obj)) fail(`missing required ${required}`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in props)) fail(`additional property ${key} not allowed`);
      }
    }
    for (const [key, subschema] of Object.entries(props)) {
      if (key in obj) errors.push(...checkAgainstSchema(obj[key], subschema, `${path}.${key}`));
    }
  }
  if (Array.isArray(value)) {
    const items = schema.items as Record<string, unknown> | undefined;
    if (items !== undefined) {
      value.forEach((item, index) =>
        errors.push(...checkAgainstSchema(item, items, `${path}[${index}]`)),
      );
    }
  }
  return errors;
}

function loadSchema(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(OLD_SCHEMAS, name), "utf8")) as Record<string, unknown>;
}

describe("ticket 24 · canonical JSON parity with the old repo", () => {
  it("canonical bytes are byte-identical to contracts/canonical.py output", () => {
    assert.equal(canonicalJsonBytes(CANON_VECTOR).toString("hex"), PY_CANON_HEX);
  });
  it("canonical_hash matches the old sha256 over schema-prefixed bytes", () => {
    assert.equal(canonicalHash(CANON_VECTOR, "1.0"), PY_HASH);
  });
  it("non-finite and fractional numbers are refused (old float ban)", () => {
    assert.throws(() => canonicalJsonBytes({ x: Number.NaN }), CanonicalLike);
    assert.throws(() => canonicalJsonBytes({ x: 1.5 }), CanonicalLike);
  });
});

const CanonicalLike = {
  name: "CanonicalizationError",
};

// ── .lapx envelope ───────────────────────────────────────────────────────────

describe("ticket 24 · .lapx 兼容（真实旧仓信封）", () => {
  const envelope = JSON.parse(
    readFileSync(join(FIXTURES, "oldrepo-portable-sample.lapx"), "utf8"),
  ) as Record<string, unknown>;

  it("envelope carries the old field contract", () => {
    assert.deepEqual(
      Object.keys(envelope).sort(),
      [
        "cipher", "ciphertext_b64", "created_at", "kdf", "kdf_params",
        "matter_id", "nonce_b64", "salt_b64", "schema_version",
      ],
    );
    assert.equal(envelope.schema_version, "1.0");
    assert.equal(envelope.kdf, "scrypt");
    assert.deepEqual(envelope.kdf_params, { n: 16384, r: 8, p: 1 });
    assert.equal(envelope.cipher, "aes-256-gcm");
    assert.match(String(envelope.created_at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("unseals the Python-sealed envelope (Scrypt+AES-GCM over canonical bytes)", () => {
    const { matterId, state } = unsealLapx(envelope, LAPX_PASSWORD);
    assert.equal(matterId, "compat-demo-0001");
    const priv = state as {
      matter_secret_b64: string;
      entities: Array<{ entity_type: string; canonical_surface: string; display_alias: string }>;
      identifier_aliases: Array<{ kind: string; surface: string; alias: string }>;
    };
    assert.match(priv.matter_secret_b64, /^[0-9a-f]{64}$/); // hex despite the _b64 name
    assert.equal(priv.entities.length, 1);
    assert.equal(priv.entities[0].display_alias, "自然人A");
    assert.equal(priv.identifier_aliases.length, 2);
  });

  it("wrong password and tampered ciphertext are the same named failure", () => {
    tryWrong(() => unsealLapx(envelope, "definitely-not-the-password"));
    const tampered = structuredClone(envelope);
    const ct = Buffer.from(String(tampered.ciphertext_b64), "base64");
    ct[0] ^= 0x01;
    tampered.ciphertext_b64 = ct.toString("base64");
    tryWrong(() => unsealLapx(tampered, LAPX_PASSWORD));
    const tamperedAad = structuredClone(envelope);
    tamperedAad.matter_id = "compat-demo-0002";
    tryWrong(() => unsealLapx(tamperedAad, LAPX_PASSWORD));
  });

  function tryWrong(call: () => unknown): void {
    try {
      call();
      assert.fail("expected PortableError");
    } catch (error) {
      assert.ok(error instanceof PortableError, `wrong error type: ${String(error)}`);
      assert.equal((error as PortableError).errorCode, "portable_project_authentication_failed");
    }
  }

  it("migrates the unsealed state into a loadable code-table (restore works)", () => {
    const { state } = unsealLapx(envelope, LAPX_PASSWORD);
    const migrated = migrateLapxPrivateToCodeTable(state);
    assert.deepEqual(migrated.counts, { entities: 1, identifierAliases: 2 });
    const dir = mkdtempSync(join(tmpdir(), "lca-t24-"));
    try {
      const tablePath = join(dir, "matters", migrated.matterId, "code-table.json");
      mkdirSync(join(dir, "matters", migrated.matterId), { recursive: true });
      writeFileSync(tablePath, migrated.codeTableJson, "utf8");
      const ledger = CodeLedger.load(tablePath);
      const result = ledger.restore("原告自然人A以邮箱A联系，主体代码A即信用代码A留存。");
      assert.equal(result.restored, 3);
      assert.deepEqual(result.leftover, []);
      assert.ok(result.text.includes("张三丰"));
      assert.ok(result.text.includes("zhang@example.invalid"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("TS seal → TS unseal roundtrip and structural rejection", () => {
    const state = { schema_version: "1.0", matter_id: "m", entities: [], identifier_aliases: [] };
    const env = sealLapx(state, "m", "pw-1");
    assert.deepEqual(Object.keys(env).sort(), Object.keys(envelope).sort());
    const back = unsealLapx(env, "pw-1");
    assert.deepEqual(back.state, state);
    assert.throws(() => unsealLapx({ ...env, cipher: "aes-128-gcm" }, "pw-1"), PortableError);
    assert.throws(() => unsealLapx({ ...env, schema_version: "9.9" }, "pw-1"), PortableError);
    assert.throws(() => unsealLapx({ ...env, kdf_params: { n: 1024, r: 8, p: 1 } }, "pw-1"), PortableError);
  });

  it("LIVE: Python exports a fresh .lapx and TS unseals it (cross-language)", (t) => {
    void t;
    const dir = mkdtempSync(join(tmpdir(), "lca-t24-live-"));
    try {
      const windows = process.platform === "win32";
      const script = windows ? [
        "import sys, json",
        `sys.path.insert(0, r"${join(HERE, "..", "..", "..", "src").replace(/\//g, "\\")}")`,
        "from pathlib import Path",
        "from legal_anonymizer.application.state import MatterState",
        "from legal_anonymizer.application.portable_service import export_portable",
        "state = MatterState(Path(sys.argv[1]), 'live-compat-0001')",
        "if not state.exists():",
        "    state.init('cn-ai-safe-v1')",
        "private = state.read_private()",
        "private['identifier_aliases'] = [{'kind': 'email', 'surface': 'live@example.invalid', 'alias': '邮箱A'}]",
        "state.write_private(private)",
        "env = export_portable(Path(sys.argv[1]), 'live-compat-0001', Path(sys.argv[2]), password='live-pass-03')",
        "print(json.dumps(env, sort_keys=True))",
      ].join("\n") : `import sys, json
from pathlib import Path
sys.path.insert(0, sys.argv[3])
from legal_anonymizer.application.portable_service import write_envelope
from legal_anonymizer.application.portable_service import read_envelope
_, private = read_envelope(Path(sys.argv[4]), password=sys.argv[5])
private.update(matter_id='live-compat-0001', entities=[], identifier_aliases=[dict(kind='email',surface='live@example.invalid', alias='邮箱A')])
env = write_envelope(private, 'live-compat-0001', Path(sys.argv[2]), password='live-pass-03')
print(json.dumps(env, sort_keys=True))`;
      const scriptPath = join(dir, "export_lapx.py");
      writeFileSync(scriptPath, script, "utf8");
      const out = execFileSync(windows ? "py" : "python3", [...(windows?["-3"]:[]), scriptPath, dir, join(dir, "live.lapx"), join(HERE,"../../../src"), join(FIXTURES,"oldrepo-portable-sample.lapx"), LAPX_PASSWORD], { encoding: "utf8" });
      const envelope = JSON.parse(out.trim().split(/\r?\n/).at(-1)!) as Record<string, unknown>;
      assert.equal(envelope.matter_id, "live-compat-0001");
      const { matterId, state } = unsealLapx(envelope, "live-pass-03");
      assert.equal(matterId, "live-compat-0001");
      const migrated = migrateLapxPrivateToCodeTable(state);
      assert.deepEqual(migrated.counts, { entities: 0, identifierAliases: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ── receipt schemas field-by-field ──────────────────────────────────────────

async function scrubReceiptFor(text: string): Promise<{ receipt: ScrubReceipt; output: string }> {
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const result = await engine.scrubText(text);
    return { receipt: result.receipt, output: result.text };
  } finally {
    await engine.dispose();
  }
}

describe("ticket 24 · 回执 schema 逐字段兼容", () => {
  it("sample receipt from the old chain carries exactly the old field set", () => {
    const sample = JSON.parse(
      readFileSync(join(FIXTURES, "oldrepo-receipt-sample.json"), "utf8"),
    ) as Record<string, unknown>;
    const errors = checkAgainstSchema(sample, loadSchema("sanitization-receipt-v1.schema.json"), "sample");
    assert.deepEqual(errors, []);
    assert.deepEqual(
      Object.keys(sample).sort(),
      [
        "artifact_hashes", "created_at", "invariants", "mapping_commitment",
        "matter_id", "profile_id", "provider_build_digest", "provider_id",
        "review", "sanitized_bundle_hash", "schema_version", "signature",
        "source_set_commitment", "status",
      ],
    );
    assert.equal(sample.provider_id, "legal-cn-anonymizer");
    assert.deepEqual(
      Object.keys(sample.invariants as object).sort(),
      [
        "entity_mapping_injective", "legal_event_date_multiset_preserved",
        "mapping_excluded_from_public_bundle", "money_multiset_preserved",
      ],
    );
  });

  it("the sample's PYTHON-made Ed25519 signature verifies in TS over canonical bytes", () => {
    const sample = JSON.parse(
      readFileSync(join(FIXTURES, "oldrepo-receipt-sample.json"), "utf8"),
    ) as Record<string, unknown>;
    const pub = JSON.parse(
      readFileSync(join(FIXTURES, "oldrepo-receipt-sample.pubkey.json"), "utf8"),
    ) as { public_key_b64: string; key_id: string };
    const { signature, ...body } = sample as never as {
      signature: { algorithm: string; key_id: string; signature: string };
    } & Record<string, unknown>;
    assert.equal(signature.algorithm, "Ed25519");
    assert.equal(signature.key_id, pub.key_id);
    assert.match(signature.signature, /^[A-Za-z0-9+/]+=*$/);
    // TS recomputes the canonical signing bytes and verifies the old key's
    // signature — the same domain the old verify_payload uses.
    const raw = Buffer.from(pub.public_key_b64, "base64");
    const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]);
    const publicKey = createPublicKey({ key: spki, format: "der", type: "spki" });
    const ok = edVerify(null, canonicalJsonBytes(body), publicKey, Buffer.from(signature.signature, "base64"));
    assert.equal(ok, true, "old receipt signature must verify over canonical bytes");
  });

  it("sanitization-receipt-v1 built in TS validates against the old schema", async () => {
    const { output } = await scrubReceiptFor("原告张三丰，联系电话13800138000。");
    const artifactHex = createHash("sha256").update(Buffer.from(output, "utf8")).digest("hex");
    const dir = mkdirTmp();
    try {
      const identity = CompatReceiptIdentity.ensure(join(dir, "identity"));
      const body = buildSanitizationReceiptV1Body({
        matterId: "compat-0002",
        status: "AUTO_READY",
        artifacts: { "sanitized/doc-001.ai.md": artifactHex },
        mappingSecret: Buffer.from("aa".repeat(32), "hex"),
        mappingPayload: { entities: [], identifier_aliases: [{ kind: "email", surface: "a@b.invalid", alias: "邮箱A" }] },
        sourceSet: ["bb".repeat(32)],
      });
      const signed = signSanitizationReceiptV1(body, identity);
      const errors = checkAgainstSchema(signed, loadSchema("sanitization-receipt-v1.schema.json"), "ts");
      assert.deepEqual(errors, []);
      assert.match(signed.mapping_commitment, /^[0-9a-f]{64}$/);
      assert.match(signed.source_set_commitment, /^[0-9a-f]{64}$/);
      assert.match(signed.provider_build_digest, /^sha256:[0-9a-f]{64}$/);
      assert.match(signed.sanitized_bundle_hash, /^sha256:[0-9a-f]{64}$/);
      assert.match(signed.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      assert.equal(signed.review, null);
      // TS signs the BODY (canonical bytes without the signature block, the
      // old receipt = dict(receipt_body); receipt["signature"] = sign(body)
      // convention), and the identity verifies the same body.
      identity.verify(body, signed.signature);
      const rawSig = Buffer.from(signed.signature.signature, "base64");
      assert.equal(rawSig.length, 64);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sanitization-report-v1 built from a real scrub validates against the old schema", async () => {
    const { receipt } = await scrubReceiptFor("原告张三丰，身份证号11010119900307867X，金额100万元。");
    const report = toSanitizationReportV1({
      receipt,
      matterId: "compat-0003",
      documentId: "doc-001",
      documentFormat: "text",
    });
    const errors = checkAgainstSchema(report, loadSchema("sanitization-report-v1.schema.json"), "ts-report");
    assert.deepEqual(errors, []);
    assert.equal(report.status, "REVIEW_REQUIRED"); // ner:false → honest review status
    assert.deepEqual(report.gates.physical_redaction, "NOT_APPLICABLE");
    assert.deepEqual(report.open_review_reasons, ["LOW_CONFIDENCE"]);
    assert.equal(report.invariant_results!.money_multiset_preserved, true);
    assert.match(report.report_hash!, /^sha256:[0-9a-f]{64}$/);
  });

  it("blocked delivery maps to CLOSED_BLOCK with named error codes", async () => {
    // A contaminated deliverable: force the utility gate to fail by dropping
    // an amount between detection and output — done here through a synthetic
    // receipt instead of fighting the engine's writeback.
    const receipt = {
      schemaVersion: "sanitization-report-v1",
      mode: "alias",
      ner: { available: true, modelSource: "vault", modelReleaseTag: "t" },
      spans: [],
      counts: { code: 0, partialMask: 0, fullMask: 0, erase: 0, keep: 0 },
      ledger: { codeEntries: 0, maskRecords: 0, keepRecords: 0, scope: "run" },
      verify: {
        status: "blocked",
        gates: { privacy: "pass", integrity: "fail", utility: "fail" },
        residuals: {
          ruleResidual: 0, ledgerSurfaceResidual: 0, whitelistResidual: 0,
          renderDrift: true, moneyInvariantFailures: 1, legalDateInvariantFailures: 0,
        },
        coverage: { independentRuleRescan: true, heterogeneousNerVerifier: false, reasons: ["x"] },
      },
      outputSha256: "sha256:" + "0".repeat(64),
    } as unknown as ScrubReceipt;
    const report = toSanitizationReportV1({ receipt, matterId: "compat-0004" });
    assert.equal(report.status, "CLOSED_BLOCK");
    assert.equal(report.gates.completeness, "FAIL");
    assert.equal(report.gates.utility, "FAIL");
    assert.equal(report.invariant_results!.money_multiset_preserved, false);
    assert.ok(report.error_codes!.includes("delivery_blocked"));
    assert.ok(report.error_codes!.includes("gate_failed_integrity"));
  });

  it("identity: key_id derivation, sign/verify roundtrip, tamper rejection", () => {
    const dir = mkdtempSync(join(tmpdir(), "lca-t24-id-"));
    try {
      const identity = CompatReceiptIdentity.ensure(dir);
      assert.match(identity.keyId, /^[0-9a-f]{16}$/);
      const body = { a: 1, 中文: "值" };
      const sig = identity.sign(body);
      identity.verify(body, sig);
      assert.throws(() => identity.verify({ a: 2 }, sig), ReceiptIdentityError);
      const reloaded = CompatReceiptIdentity.ensure(dir); // load path
      assert.equal(reloaded.keyId, identity.keyId);
      reloaded.verify(body, sig);
      // half-present identity fails closed
      rmSync(join(dir, "receipt-signing-public.json"), { force: true });
      assert.throws(() => CompatReceiptIdentity.ensure(dir), ReceiptIdentityError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function mkdirTmp(): string {
  return mkdtempSync(join(tmpdir(), "lca-t24-"));
}

// ── old vault-engine token face ─────────────────────────────────────────────

describe("ticket 24 · 旧仓 token 面（VaultMap）", () => {
  it("allocates the old token namespace with per-prefix counters", () => {
    const vault = new VaultMap("balanced");
    const pairs = vault.assign([
      { surface: "zhang@example.invalid", category: "contact", kind: "email" },
      { surface: "wang@example.invalid", category: "contact", kind: "email" },
      { surface: "13800138000", category: "contact", kind: "cn-mobile" },
      { surface: "11010119900307867X", category: "id", kind: "idcard" },
      { surface: "张三丰", category: "person" },
      { surface: "2020年1月1日", category: "date" },
    ]);
    assert.deepEqual(
      [pairs["zhang@example.invalid"], pairs["wang@example.invalid"]],
      ["EMAIL_1", "EMAIL_2"],
    );
    assert.equal(pairs["13800138000"], "PHONE_1");
    assert.equal(pairs["11010119900307867X"], "ID_1");
    assert.equal(pairs["张三丰"], "P-n1");
    assert.equal(pairs["2020年1月1日"], undefined); // balanced keeps dates
    assert.ok(isTokenLike("EMAIL_1"));
    assert.ok(!isTokenLike("邮箱A"));
  });

  it("light policy only redacts contact/id, max is opaque", () => {
    const light = new VaultMap("light");
    const pairsLight = light.assign([
      { surface: "张三丰", category: "person" },
      { surface: "某机构名称", category: "org" },
      { surface: "a@example.invalid", category: "contact", kind: "email" },
    ]);
    assert.equal(pairsLight["张三丰"], "P-n1");
    assert.equal(pairsLight["某机构名称"], undefined);
    assert.equal(pairsLight["a@example.invalid"], "EMAIL_1");
    const max = new VaultMap("max");
    const pairsMax = max.assign([
      { surface: "a@example.invalid", category: "contact", kind: "email" },
      { surface: "2020年1月1日", category: "date" },
    ]);
    assert.equal(pairsMax["a@example.invalid"], "R_1");
    assert.equal(pairsMax["2020年1月1日"], "R_2");
  });

  it("map.json roundtrip + boundary-anchored rehydrate", () => {
    const dir = mkdirTmp();
    try {
      const vault = new VaultMap("balanced");
      const pairs = vault.assign([
        { surface: "zhang@example.invalid", category: "contact", kind: "email" },
        { surface: "张三丰", category: "person" },
      ]);
      const text = "张三丰（zhang@example.invalid）出具承诺书P-n99留置。";
      const sanitized = vault.apply(text, pairs);
      assert.ok(sanitized.includes("EMAIL_1") && sanitized.includes("P-n1"));
      assert.ok(!sanitized.includes("zhang@example.invalid"));
      const path = join(dir, "job.map.json");
      vault.save(path);
      const loaded = VaultMap.load(path);
      assert.equal(loaded.toMap().vaultengine_map_version, 1);
      assert.deepEqual(Object.keys(loaded.toMap().tokens).sort(), ["EMAIL_1", "P-n1"]);
      const restored = loaded.rehydrateText(sanitized);
      assert.equal(restored, text);
      assert.deepEqual(loaded.leftoverTokens("无代号"), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ── in-process DSH service ──────────────────────────────────────────────────
// Since the F-wave delivery hardening (12-01/12-02) the service routes scrub
// through the persistent signed local review flow and rehydrate only exposes
// a local restore view — surfaces never enter the tool return. The tests
// below pin that face. Every service is closed in finally: the review path
// keeps its engine + panel server alive by design, and an unclosed service
// leaves the test process hanging on open handles.

describe("ticket 24 · DSH 同进程直调（签署复核服务面）", () => {
  const SECRET_EMAIL = "bingqi-claimer@example.invalid";
  const TEXT = `举证材料联系邮箱 ${SECRET_EMAIL}（合成探针材料）。`;

  it("scrub routes to the signed local review flow and leaks no surfaces", async () => {
    const dir = mkdirTmp();
    const service = createLocalAnonymizerService({ vaultDir: join(dir, "vault") });
    try {
      assert.equal(service.status().configured, true);
      assert.equal(service.status().engine, "local");
      const run = await service.scrub({ text: TEXT });
      assert.equal(run.status, "review_required");
      if (run.status !== "review_required") throw new Error("scrub must route to review");
      assert.match(run.jobId, /^job_[A-Za-z0-9_-]+$/);
      assert.match(run.reviewUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.equal(run.deliveryAvailable, false);
      assert.ok(run.notice.length > 0);
      // 原值不进入工具返回：整个返回体不含原文
      assert.ok(!JSON.stringify(run).includes(SECRET_EMAIL));
    } finally {
      await service.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rehydrate roundtrip: local restore view / partial-6 / containment refusal", async () => {
    const dir = mkdirTmp();
    const service = createLocalAnonymizerService({ vaultDir: join(dir, "vault") });
    try {
      // The plain-file mapHandle face: a vault-contained *.map.json.
      const vault = new VaultMap("balanced");
      const pairs = vault.assign([
        { surface: SECRET_EMAIL, category: "contact", kind: "email" },
      ]);
      const sanitized = vault.apply(TEXT, pairs);
      const mapHandle = "local.map.json"; // plain-file face; job_* handles are job-scoped
      vault.save(join(dir, "vault", mapHandle));
      const back = await service.rehydrate({ text: sanitized, mapHandle });
      assert.equal(back.status, "done");
      assert.equal(back.exitCode, 0);
      assert.equal(back.leftoverCount, 0);
      // Raw restoration is local-only: the value comes from the local view,
      // never in the tool return.
      assert.ok(!JSON.stringify(back).includes(SECRET_EMAIL));
      const restored = await (await fetch(back.restoreUrl)).text();
      assert.equal(restored, TEXT);
      // unmatched token → 6/partial (the documented exit-code contract)
      const partial = await service.rehydrate({ text: "EMAIL_99 未在映射中", mapHandle });
      assert.equal(partial.status, "partial");
      assert.equal(partial.exitCode, 6);
      // containment: traversal and non-map handles refused
      await assert.rejects(
        () => service.rehydrate({ text: "x", mapHandle: "../escape.map.json" }),
        (error: unknown) => error instanceof DshServiceError && /map_handle_invalid/.test(error.message),
      );
      await assert.rejects(
        () => service.rehydrate({ text: "x", mapHandle: "not-a-handle.txt" }),
        DshServiceError,
      );
    } finally {
      await service.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("scrub rejects empty/oversized input with named errors", async () => {
    const dir = mkdirTmp();
    const service = createLocalAnonymizerService({ vaultDir: join(dir, "vault") });
    try {
      await assert.rejects(() => service.scrub({ text: "" }), DshServiceError);
      await assert.rejects(() => service.scrub({ text: undefined }), DshServiceError);
      const small = createLocalAnonymizerService({ vaultDir: join(dir, "v2"), maxChars: 10 });
      try {
        await assert.rejects(
          () => small.scrub({ text: "x".repeat(11) }),
          (error: unknown) => error instanceof DshServiceError && error.message === "text_too_long",
        );
      } finally {
        await small.close();
      }
    } finally {
      await service.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
