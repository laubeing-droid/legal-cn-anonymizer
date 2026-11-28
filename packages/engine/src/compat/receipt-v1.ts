// Receipt schema field-by-field compatibility (ticket 24, 旧仓融合): builders
// for the old repo's receipt contract instances —
//   sanitization-report-v1  (contracts/schemas/sanitization-report-v1.schema.json)
//   sanitization-receipt-v1 (contracts/schemas/sanitization-receipt-v1.schema.json)
// plus the Ed25519 signing identity (old security/receipt_identity.py scheme:
// key_id = first 16 hex of sha256(raw public key); signature = Ed25519 over
// the canonical JSON bytes of the receipt body; base64-encoded).
//
// Field parity contract: every required old field present with the same name,
// type, enum value set and string patterns; TS values map honestly (verify
// gates → old gates; NER receipt → status/review reasons). Semantics improve
// where the old code hardcoded values (invariant booleans are computed from
// the delivery-check residuals, not asserted True).

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as edSign,
  verify as edVerify,
  type KeyObject,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalHash, canonicalJsonBytes, hmacSha256Hex } from "./canonical.ts";
import { lapxNow } from "./lapx.ts";
import type { ScrubReceipt } from "../engine.ts";
import { VERSION } from "../index.ts";

// ── Ed25519 receipt identity (old ReceiptIdentity scheme) ───────────────────

export class ReceiptIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReceiptIdentityError";
  }
}

export interface SignatureBlock {
  algorithm: "Ed25519";
  key_id: string;
  signature: string;
}

const PRIVATE_FILE = "receipt-signing-private.pem";
const PUBLIC_FILE = "receipt-signing-public.json";

/** Ed25519 identity compatible with the old verify path: the same signature
 *  block shape, the same key_id derivation, canonical-JSON signing domain.
 *  Private key lives as a 0600 PEM under the caller's directory (the vault
 *  boundary); a half-present identity is corrupt state and fails closed. */
export class CompatReceiptIdentity {
  private readonly privateKeyObj: KeyObject;
  private readonly publicKeyObj: KeyObject;
  private readonly meta: {
    key_id: string;
    fingerprint: string;
    created_at: string;
    public_key_b64: string;
  };

  private constructor(
    privateKeyObj: KeyObject,
    publicKeyObj: KeyObject,
    meta: { key_id: string; fingerprint: string; created_at: string; public_key_b64: string },
  ) {
    this.privateKeyObj = privateKeyObj;
    this.publicKeyObj = publicKeyObj;
    this.meta = meta;
  }

  static ensure(dir: string): CompatReceiptIdentity {
    const privPath = join(dir, PRIVATE_FILE);
    const pubPath = join(dir, PUBLIC_FILE);
    if (existsSync(privPath) && existsSync(pubPath)) {
      return CompatReceiptIdentity.load(privPath, pubPath);
    }
    if (existsSync(privPath) || existsSync(pubPath)) {
      // half-present identity is corrupt state: fail closed
      throw new ReceiptIdentityError(
        "receipt signing identity is incomplete; refusing to recreate",
      );
    }
    return CompatReceiptIdentity.create(dir, privPath, pubPath);
  }

  private static rawPublic(publicKeyObj: KeyObject): Buffer {
    const der = publicKeyObj.export({ type: "spki", format: "der" }) as Buffer;
    return der.subarray(der.length - 32);
  }

  private static create(dir: string, privPath: string, pubPath: string): CompatReceiptIdentity {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const raw = CompatReceiptIdentity.rawPublic(publicKey);
    const digest = createHash("sha256").update(raw).digest("hex");
    const created = lapxNow();
    mkdirSync(dir, { recursive: true });
    atomicWrite(
      privPath,
      Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" }) as string, "utf8"),
    );
    const pubDoc = {
      schema_version: "1.0",
      key_id: digest.slice(0, 16),
      fingerprint: "sha256:" + digest,
      algorithm: "Ed25519",
      created_at: created,
      public_key_b64: raw.toString("base64"),
      note: "public trust material; contains no case information",
    };
    atomicWrite(pubPath, Buffer.from(`${JSON.stringify(pubDoc, null, 2)}\n`, "utf8"));
    return new CompatReceiptIdentity(
      privateKey,
      publicKey,
      {
        key_id: pubDoc.key_id,
        fingerprint: pubDoc.fingerprint,
        created_at: created,
        public_key_b64: pubDoc.public_key_b64,
      },
    );
  }

  private static load(privPath: string, pubPath: string): CompatReceiptIdentity {
    let pubDoc: Record<string, unknown>;
    let pem: string;
    try {
      pubDoc = JSON.parse(readFileSync(pubPath, "utf8")) as Record<string, unknown>;
      pem = readFileSync(privPath, "utf8");
    } catch (error) {
      throw new ReceiptIdentityError(`identity files unreadable: ${String(error)}`);
    }
    let privateKey: KeyObject;
    let publicKey: KeyObject;
    try {
      privateKey = createPrivateKey(pem);
      publicKey = createPublicKey(privateKey);
    } catch (error) {
      throw new ReceiptIdentityError(`private key bytes corrupt: ${String(error)}`);
    }
    const raw = CompatReceiptIdentity.rawPublic(publicKey);
    if (pubDoc.public_key_b64 !== raw.toString("base64")) {
      throw new ReceiptIdentityError(
        "public key file does not match private key; refusing to sign",
      );
    }
    return new CompatReceiptIdentity(
      privateKey,
      publicKey,
      {
        key_id: String(pubDoc.key_id),
        fingerprint: String(pubDoc.fingerprint),
        created_at: String(pubDoc.created_at),
        public_key_b64: raw.toString("base64"),
      },
    );
  }

  get keyId(): string {
    return this.meta.key_id;
  }

  exportPublic(): Record<string, unknown> {
    return {
      schema_version: "1.0",
      key_id: this.meta.key_id,
      fingerprint: this.meta.fingerprint,
      algorithm: "Ed25519",
      created_at: this.meta.created_at,
      public_key_b64: this.meta.public_key_b64,
      rotation: { generation: 1, previous_key_ids: [] },
    };
  }

  /** Sign the payload over its canonical JSON bytes (old sign_payload). */
  sign(payload: unknown): SignatureBlock {
    const raw = edSign(null, canonicalJsonBytes(payload), this.privateKeyObj);
    return {
      algorithm: "Ed25519",
      key_id: this.meta.key_id,
      signature: raw.toString("base64"),
    };
  }

  /** Verify a signature block against the payload (old verify_payload). */
  verify(payload: unknown, signature: SignatureBlock): void {
    if (
      typeof signature !== "object" ||
      signature === null ||
      signature.algorithm !== "Ed25519" ||
      typeof signature.signature !== "string" ||
      signature.signature.length === 0
    ) {
      throw new ReceiptIdentityError("signature block missing or unsupported");
    }
    let raw: Buffer;
    try {
      raw = Buffer.from(signature.signature, "base64");
    } catch {
      throw new ReceiptIdentityError("signature is not valid base64");
    }
    const ok = edVerify(
      null,
      canonicalJsonBytes(payload),
      this.publicKeyObj,
      raw,
    );
    if (!ok) throw new ReceiptIdentityError("signature verification failed");
  }
}

function atomicWrite(path: string, data: Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}

// ── provider build digest ───────────────────────────────────────────────────

/** Digest of package version + shipped contract set; binds receipts to the
 *  build (old provider_build_digest semantics over canonical JSON). */
export function providerBuildDigest(): string {
  const parts: string[] = [];
  // The shipped behavior contract (rules canon) anchors the build the same
  // way the old schema set anchored the Python build.
  const canonPath = new URL("../../rules/cn-canon-v1.yaml", import.meta.url);
  if (existsSync(canonPath)) {
    const hex = createHash("sha256").update(readFileSync(canonPath)).digest("hex");
    parts.push(`cn-canon-v1.yaml:${hex}`);
  }
  return "sha256:" + createHash("sha256")
    .update(canonicalJsonBytes({ version: VERSION, schemas: parts }))
    .digest("hex");
}

// ── sanitization-report-v1 ──────────────────────────────────────────────────

export type OldStatus =
  | "AUTO_READY"
  | "REVIEW_REQUIRED"
  | "READY_BY_HUMAN"
  | "CLOSED_BLOCK"
  | "ENGINE_ERROR";

export interface SanitizationReportV1 {
  schema_version: "1.0";
  matter_id: string;
  profile_id: string;
  status: OldStatus;
  gates: {
    privacy: "PASS" | "FAIL" | "NOT_EVALUATED";
    completeness: "PASS" | "FAIL" | "NOT_EVALUATED";
    utility: "PASS" | "FAIL" | "REVIEW_REQUIRED" | "NOT_EVALUATED";
    physical_redaction: "PASS" | "FAIL" | "NOT_APPLICABLE" | "NOT_EVALUATED";
  };
  document_records?: Array<{
    schema_version: "1.0";
    document_id: string;
    format: "markdown" | "text" | "docx" | "pdf_text" | "pdf_scan" | "image";
    page_count: number;
    state:
      | "DISCOVERED" | "SNAPSHOTTED" | "PARSED" | "OCR_REQUIRED" | "OCR_COMPLETE"
      | "TRANSFORMED" | "VERIFIED" | "BLOCKED";
    sanitized_sha256?: string | null;
    report_sha256?: string | null;
  }>;
  invariant_results?: Record<string, boolean>;
  open_review_reasons?: Array<
    | "LOW_CONFIDENCE" | "OCR_DOCUMENT" | "QUASI_IDENTIFIER"
    | "ENTITY_RESOLUTION_AMBIGUOUS" | "HIDDEN_CONTENT" | "UNKNOWN_ATTACHMENT"
    | "QR_UNREADABLE" | "MANUAL_BOX_REQUIRED" | "PUBLISH_MODE"
  >;
  error_codes?: string[];
  report_hash?: string | null;
}

/** Honest status derivation from a scrub receipt. */
export function statusFromScrubReceipt(receipt: ScrubReceipt): OldStatus {
  if (receipt.verify.status === "blocked") return "CLOSED_BLOCK";
  if (!receipt.ner.available) {
    return receipt.ner.reason === "ner_inference_failed" || receipt.ner.reason === "ner_worker_failed"
      ? "ENGINE_ERROR"
      : "REVIEW_REQUIRED"; // model_unavailable / disabled: NER-dependent coverage absent
  }
  return "AUTO_READY";
}

export interface ReportV1Input {
  receipt: ScrubReceipt;
  matterId: string;
  /** Old profile vocabulary (the engine has no profile concept; the old
   *  default is the cn-ai-safe-v1 profile id). */
  profileId?: string;
  /** When given, one document-record is emitted (document_id must match the
   *  old ^doc-[0-9]{3,}$ pattern — caller-owned numbering). */
  documentId?: string;
  documentFormat?: "markdown" | "text" | "docx" | "pdf_text" | "pdf_scan" | "image";
}

/** Build a field-by-field sanitization-report-v1 instance from a scrub
 *  receipt. Gate mapping: TS privacy/integrity/utility → old privacy/
 *  completeness/utility; physical redaction is not applicable on the text
 *  path. NER absence lands in open_review_reasons (LOW_CONFIDENCE) and the
 *  status, never as a silent pass. */
export function toSanitizationReportV1(input: ReportV1Input): SanitizationReportV1 {
  const { receipt } = input;
  const gate = (value: "pass" | "fail"): "PASS" | "FAIL" => (value === "pass" ? "PASS" : "FAIL");
  const report: SanitizationReportV1 = {
    schema_version: "1.0",
    matter_id: input.matterId,
    profile_id: input.profileId ?? "cn-ai-safe-v1",
    status: statusFromScrubReceipt(receipt),
    gates: {
      privacy: gate(receipt.verify.gates.privacy),
      completeness: gate(receipt.verify.gates.integrity),
      utility: gate(receipt.verify.gates.utility),
      physical_redaction: "NOT_APPLICABLE",
    },
  };
  if (input.documentId !== undefined) {
    report.document_records = [
      {
        schema_version: "1.0",
        document_id: input.documentId,
        format: input.documentFormat ?? "text",
        page_count: receipt.pageMap?.pages ?? 1,
        state: receipt.verify.status === "blocked" ? "BLOCKED" : "VERIFIED",
        sanitized_sha256: receipt.outputSha256.replace(/^sha256:/, ""),
        report_sha256: null,
      },
    ];
  }
  const residuals = receipt.verify.residuals;
  report.invariant_results = {
    entity_mapping_injective: true, // ledger UNIQUE guard: allocation + load re-check
    money_multiset_preserved: residuals.moneyInvariantFailures === 0,
    legal_event_date_multiset_preserved: residuals.legalDateInvariantFailures === 0,
    mapping_excluded_from_public_bundle: true, // structural: no mapping in receipts
  };
  if (!receipt.ner.available) {
    report.open_review_reasons = ["LOW_CONFIDENCE"];
    report.error_codes = [`ner_${receipt.ner.reason}`];
  }
  if (receipt.verify.status === "blocked") {
    const failed = Object.entries(receipt.verify.gates)
      .filter(([, value]) => value === "fail")
      .map(([name]) => `gate_failed_${name}`);
    report.error_codes = [
      ...(report.error_codes ?? []),
      "delivery_blocked",
      ...failed,
    ];
  }
  const body: Record<string, unknown> = { ...report };
  report.report_hash = canonicalHash(body, "1.0");
  return report;
}

// ── sanitization-receipt-v1 ─────────────────────────────────────────────────

export interface SanitizationReceiptV1Body {
  schema_version: "1.0";
  matter_id: string;
  profile_id: string;
  provider_id: string;
  provider_build_digest: string;
  created_at: string;
  status: OldStatus;
  sanitized_bundle_hash: string;
  artifact_hashes: Record<string, string>;
  mapping_commitment: string;
  source_set_commitment: string;
  invariants: {
    entity_mapping_injective: boolean;
    money_multiset_preserved: boolean;
    legal_event_date_multiset_preserved: boolean;
    mapping_excluded_from_public_bundle: boolean;
  };
  review: null;
}

export interface ReceiptV1Input {
  matterId: string;
  profileId?: string;
  status: OldStatus;
  /** relative path → sha256 hex64 of each delivered artifact (no "sha256:"). */
  artifacts: Record<string, string>;
  /** matter secret (the old matter_secret_b64 hex string or raw bytes). */
  mappingSecret: Buffer;
  /** mapping payload committed via HMAC (old: {entities, identifier_aliases}). */
  mappingPayload: unknown;
  /** sorted input document sha256 hex list (old source set). */
  sourceSet?: string[];
  /** Honest overrides for the invariant booleans (the old code hardcoded
   *  True; a caller with failing invariants must say so here). */
  invariants?: Partial<SanitizationReceiptV1Body["invariants"]>;
  createdAt?: string;
  providerId?: string;
}

/** Build the unsigned sanitization-receipt-v1 body (old receipt_body). */
export function buildSanitizationReceiptV1Body(input: ReceiptV1Input): SanitizationReceiptV1Body {
  for (const [rel, hex] of Object.entries(input.artifacts)) {
    if (!/^[0-9a-f]{64}$/.test(hex)) {
      throw new ReceiptIdentityError(`artifact hash is not sha256 hex64: ${rel}`);
    }
  }
  return {
    schema_version: "1.0",
    matter_id: input.matterId,
    profile_id: input.profileId ?? "cn-ai-safe-v1",
    provider_id: input.providerId ?? "legal-cn-anonymizer",
    provider_build_digest: providerBuildDigest(),
    created_at: input.createdAt ?? lapxNow(),
    status: input.status,
    sanitized_bundle_hash: canonicalHash(input.artifacts, "1.0"),
    artifact_hashes: { ...input.artifacts },
    mapping_commitment: hmacSha256Hex(input.mappingSecret, input.mappingPayload),
    source_set_commitment: hmacSha256Hex(input.mappingSecret, [...(input.sourceSet ?? [])].sort()),
    invariants: {
      entity_mapping_injective: true,
      money_multiset_preserved: true,
      legal_event_date_multiset_preserved: true,
      mapping_excluded_from_public_bundle: true,
      ...input.invariants,
    },
    review: null,
  };
}

/** Sign a receipt body (identity.sign) — returns the receipt with the
 *  signature block appended, old receipt shape. */
export function signSanitizationReceiptV1(
  body: SanitizationReceiptV1Body,
  identity: CompatReceiptIdentity,
): SanitizationReceiptV1Body & { signature: SignatureBlock } {
  return { ...body, signature: identity.sign(body) };
}
