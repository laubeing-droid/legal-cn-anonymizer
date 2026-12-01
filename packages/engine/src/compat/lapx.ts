// .lapx portable project envelope (ticket 24, 旧仓融合; aggregated ledger
// row D8 "我们 .lapx 为主"). Byte-compatible port of the old repo's
// application/portable_service.py: Scrypt (N=2^14, r=8, p=1) + AES-256-GCM,
// random 16-byte salt and 12-byte nonce, associated data binding
// schema_version + matter_id over canonical JSON, canonical plaintext.
//
// Old envelope field contract (逐字段, schema_version "1.0"):
//   { schema_version, matter_id, kdf: "scrypt",
//     kdf_params: {n, r, p}, cipher: "aes-256-gcm",
//     salt_b64, nonce_b64, ciphertext_b64, created_at }
//   created_at = UTC "%Y-%m-%dT%H:%M:%SZ"
//   AESGCM output = ciphertext || 16-byte auth tag (single base64 blob)
//
// Failure contract: wrong password and tampered file are indistinguishable —
// one named error, `portable_project_authentication_failed`, never a reason
// disclosure. Structural envelope problems fail closed with named reasons.
//
// Migration direction (old matter → this engine): the sealed private state is
// the old matter-line shape
//   { schema_version, matter_id, matter_secret_b64 (hex!), entities[],
//     identifier_aliases[], original_filename_map{}, decisions[] }
// and migrates deterministically into a code-table-v1 matter record
// (entries keyed by surface; display/displayHistory carry the old aliases so
// previously sanitized documents restore).

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { canonicalJsonBytes } from "./canonical.ts";

export const LAPX_SCHEMA_VERSION = "1.0";
export const LAPX_SCRYPT = { n: 2 ** 14, r: 8, p: 1 } as const;

/** Uniform authentication failure (wrong password ≡ tampered file). */
export class PortableError extends Error {
  readonly errorCode = "portable_project_authentication_failed";
  constructor(message: string) {
    super(message);
    this.name = "PortableError";
  }
}

export interface LapxEnvelope {
  schema_version: string;
  matter_id: string;
  kdf: string;
  kdf_params: { n: number; r: number; p: number };
  cipher: string;
  salt_b64: string;
  nonce_b64: string;
  ciphertext_b64: string;
  created_at: string;
}

/** UTC timestamp in the old envelope format. */
export function lapxNow(date: Date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function deriveKey(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32, {
    N: LAPX_SCRYPT.n,
    r: LAPX_SCRYPT.r,
    p: LAPX_SCRYPT.p,
    maxmem: 64 * 1024 * 1024,
  });
}

/** Seal a private state object into an envelope (fields exactly per the old
 *  contract). Password never appears in any output field. */
export function sealLapx(
  state: unknown,
  matterId: string,
  password: string,
  opts?: { now?: () => string },
): LapxEnvelope {
  if (typeof password !== "string" || password.length === 0) {
    throw new PortableError("empty password");
  }
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = deriveKey(password, salt);
  const aad = canonicalJsonBytes({
    schema_version: LAPX_SCHEMA_VERSION,
    matter_id: matterId,
  });
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([
    cipher.update(canonicalJsonBytes(state)),
    cipher.final(),
    cipher.getAuthTag(), // old AESGCM.encrypt appends the 16-byte tag
  ]);
  return {
    schema_version: LAPX_SCHEMA_VERSION,
    matter_id: matterId,
    kdf: "scrypt",
    kdf_params: { ...LAPX_SCRYPT },
    cipher: "aes-256-gcm",
    salt_b64: salt.toString("base64"),
    nonce_b64: nonce.toString("base64"),
    ciphertext_b64: ciphertext.toString("base64"),
    created_at: opts?.now?.() ?? lapxNow(),
  };
}

/** Validate the envelope's structural fields (fail-closed, named). */
function requireEnvelope(envelope: unknown): LapxEnvelope {
  if (typeof envelope !== "object" || envelope === null) {
    throw new PortableError("envelope is not an object");
  }
  const env = envelope as Partial<LapxEnvelope>;
  const bad = (what: string): PortableError =>
    new PortableError(`envelope field invalid: ${what}`);
  if (env.schema_version !== LAPX_SCHEMA_VERSION) throw bad("schema_version");
  if (typeof env.matter_id !== "string" || env.matter_id.length === 0) throw bad("matter_id");
  if (env.kdf !== "scrypt") throw bad("kdf");
  const p = env.kdf_params;
  if (
    typeof p !== "object" || p === null ||
    p.n !== LAPX_SCRYPT.n || p.r !== LAPX_SCRYPT.r || p.p !== LAPX_SCRYPT.p
  ) {
    throw bad("kdf_params");
  }
  if (env.cipher !== "aes-256-gcm") throw bad("cipher");
  for (const field of ["salt_b64", "nonce_b64", "ciphertext_b64"] as const) {
    const value = env[field];
    if (typeof value !== "string" || value.length === 0) throw bad(field);
    if (!/^[A-Za-z0-9+/]+=*$/.test(value)) throw bad(field);
  }
  if (Buffer.from(env.salt_b64 ?? "", "base64").length !== 16) throw bad("salt_b64");
  if (Buffer.from(env.nonce_b64 ?? "", "base64").length !== 12) throw bad("nonce_b64");
  if (typeof env.created_at !== "string") throw bad("created_at");
  return env as LapxEnvelope;
}

/** Unseal an envelope. Every cryptographic failure (wrong password, truncated
 *  ciphertext, tampered tag/AAD) raises the SAME uniform PortableError. */
export function unsealLapx(envelope: unknown, password: string): {
  matterId: string;
  state: unknown;
} {
  const env = requireEnvelope(envelope);
  if (typeof password !== "string" || password.length === 0) {
    throw new PortableError("empty password");
  }
  let key: Buffer;
  let sealed: Buffer;
  try {
    key = deriveKey(password, Buffer.from(env.salt_b64, "base64"));
    sealed = Buffer.from(env.ciphertext_b64, "base64");
  } catch {
    throw new PortableError("authentication failed");
  }
  if (sealed.length < 17) throw new PortableError("authentication failed"); // ct + 16B tag minimum
  const body = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  const aad = canonicalJsonBytes({
    schema_version: env.schema_version,
    matter_id: env.matter_id,
  });
  let plain: Buffer;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(env.nonce_b64, "base64"));
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new PortableError("authentication failed");
  }
  let state: unknown;
  try {
    state = JSON.parse(plain.toString("utf8"));
  } catch {
    throw new PortableError("authentication failed");
  }
  return { matterId: env.matter_id, state };
}

// ── migration: old matter private state → code-table-v1 ─────────────────────

// Old matter-line alias prefix tables (contracts lineage): entity types and
// identifier kinds render aliases as `<prefix><letters>` (自然人A / 邮箱A).
const OLD_ENTITY_ALIAS_PREFIX: Record<string, string> = {
  PERSON: "自然人",
  LEGAL_PERSON: "法人",
  UNINCORPORATED_ORG: "非法人组织",
  PUBLIC_AUTHORITY: "机关",
  COURT: "法院",
  LAW_FIRM: "律师事务所",
  PROJECT_DEPARTMENT: "项目部",
  PROJECT: "项目",
  LOCATION: "某地",
  ACCOUNT: "账户",
  DOCUMENT: "文件",
  OTHER_PROTECTED: "主体",
};

const OLD_IDENTIFIER_ALIAS_PREFIX: Record<string, string> = {
  email: "邮箱",
  credit_code: "信用代码",
  weixin: "微信号",
  case_number: "案号",
  url: "网址",
  plate: "车牌",
  ip: "IP",
};

/** Inverse of the ledger letterSequence (bijective base-26: A=1, Z=26, AA=27). */
function sequenceFromSuffix(alias: string): number {
  const match = /([A-Z]+)$/.exec(alias);
  if (match === null) return 0;
  let n = 0;
  for (const ch of match[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export interface MigratedMatter {
  matterId: string;
  /** Serialized code-table-v1 payload — write it to matterLedgerPath() and
   *  load with CodeLedger.load (its UNIQUE/corruption gates re-check it). */
  codeTableJson: string;
  counts: { entities: number; identifierAliases: number };
}

/** Deterministically migrate an unsealed old private state into a code-table
 *  payload. The old alias becomes the entry's stable code/display (and stays
 *  in displayHistory), so documents sanitized by the old repo restore through
 *  the migrated table. Raw entity alias spellings are not restorable targets
 *  (old sanitized output embedded display aliases only) and are not booked. */
export function migrateLapxPrivateToCodeTable(state: unknown): MigratedMatter {
  if (typeof state !== "object" || state === null) {
    throw new PortableError("sealed state is not an object");
  }
  const priv = state as {
    matter_id?: unknown;
    entities?: unknown;
    identifier_aliases?: unknown;
  };
  if (typeof priv.matter_id !== "string" || priv.matter_id.length === 0) {
    throw new PortableError("sealed state has no matter_id");
  }
  const extension = (state as Record<string, unknown>).lca_portable as
    { codeTable?: { schemaVersion?: string; matterId?: string }; receipts?: unknown[] } | undefined;
  if (extension !== undefined) {
    if (extension.codeTable?.schemaVersion !== "code-table-v1" || extension.codeTable.matterId !== priv.matter_id) {
      throw new PortableError("portable code table mismatch");
    }
    return { matterId: priv.matter_id, codeTableJson: `${JSON.stringify(extension.codeTable, null, 2)}\n`,
      counts: { entities: Array.isArray(priv.entities) ? priv.entities.length : 0,
        identifierAliases: Array.isArray(priv.identifier_aliases) ? priv.identifier_aliases.length : 0 } };
  }
  const entries: Array<Record<string, unknown>> = [];
  const usedSequences = new Map<string, Set<number>>();
  const takeSequence = (prefix: string, alias: string): number => {
    let seq = sequenceFromSuffix(alias);
    if (seq === 0) {
      const used = usedSequences.get(prefix);
      seq = used === undefined ? 1 : Math.max(...used) + 1;
    }
    let used = usedSequences.get(prefix);
    if (used === undefined) {
      used = new Set<number>();
      usedSequences.set(prefix, used);
    }
    while (used.has(seq)) seq += 1;
    used.add(seq);
    return seq;
  };
  const addEntry = (surface: unknown, prefix: string, alias: unknown): void => {
    if (typeof surface !== "string" || surface.length === 0) return;
    if (typeof alias !== "string" || alias.length === 0) return;
    const sequence = takeSequence(prefix, alias);
    entries.push({
      surface,
      splitTag: null,
      prefix,
      sequence,
      code: alias,
      display: alias,
      displayHistory: [alias],
      occurrences: {},
    });
  };

  let entityCount = 0;
  if (Array.isArray(priv.entities)) {
    for (const item of priv.entities) {
      if (typeof item !== "object" || item === null) continue;
      const entity = item as {
        entity_type?: unknown;
        canonical_surface?: unknown;
        display_alias?: unknown;
      };
      const prefix =
        typeof entity.entity_type === "string"
          ? OLD_ENTITY_ALIAS_PREFIX[entity.entity_type] ?? "主体"
          : "主体";
      addEntry(entity.canonical_surface, prefix, entity.display_alias);
      entityCount += 1;
    }
  }
  let aliasCount = 0;
  if (Array.isArray(priv.identifier_aliases)) {
    for (const item of priv.identifier_aliases) {
      if (typeof item !== "object" || item === null) continue;
      const alias = item as { kind?: unknown; surface?: unknown; alias?: unknown };
      const prefix =
        typeof alias.kind === "string"
          ? OLD_IDENTIFIER_ALIAS_PREFIX[alias.kind] ??
            alias.kind.charAt(0).toUpperCase() + alias.kind.slice(1)
          : "X";
      addEntry(alias.surface, prefix, alias.alias);
      aliasCount += 1;
    }
  }

  const codeTable = {
    schemaVersion: "code-table-v1",
    matterId: priv.matter_id,
    entries,
    records: [],
  };
  return {
    matterId: priv.matter_id,
    codeTableJson: `${JSON.stringify(codeTable, null, 2)}\n`,
    counts: { entities: entityCount, identifierAliases: aliasCount },
  };
}

/** Export the complete TS table and receipts in an encrypted extension, while
 * keeping old-reader restoration pairs in the old private-state fields.
 * legacyState is the vault-only snapshot retained at import, never a public receipt. */
export function exportCodeTableToLapx(
  codeTable: { schemaVersion: string; matterId: string; entries: Array<{
    surface: string; display: string; displayHistory: string[];
  }>; records: unknown[] },
  password: string,
  options: { legacyState?: Record<string, unknown>; receipts?: unknown[] } = {},
): { envelope: LapxEnvelope; differences: string[] } {
  if (codeTable.schemaVersion !== "code-table-v1" || !codeTable.matterId || !Array.isArray(codeTable.entries)) {
    throw new PortableError("unsupported code table");
  }
  const state = structuredClone(options.legacyState ?? {
    schema_version: "1.0", matter_id: codeTable.matterId,
    matter_secret_b64: randomBytes(32).toString("hex"), entities: [],
    identifier_aliases: [], original_filename_map: {}, decisions: [],
  });
  if (state.matter_id !== codeTable.matterId) throw new PortableError("portable matter mismatch");
  const entities = state.entities as Array<{ canonical_surface: string; display_alias: string }>;
  const aliases = state.identifier_aliases as Array<{ kind: string; surface: string; alias: string }>;
  if (!Array.isArray(entities) || !Array.isArray(aliases)) throw new PortableError("invalid legacy mapping");
  const pairs = new Map<string, string>();
  for (const e of entities) pairs.set(e.display_alias, e.canonical_surface);
  for (const a of aliases) pairs.set(a.alias, a.surface);
  for (const entry of codeTable.entries) {
    for (const alias of new Set([entry.display, ...entry.displayHistory])) {
      if (pairs.has(alias) && pairs.get(alias) !== entry.surface) throw new PortableError("portable alias conflict");
      if (!pairs.has(alias)) {
        aliases.push({ kind: "other", surface: entry.surface, alias });
        pairs.set(alias, entry.surface);
      }
    }
  }
  const previous = state.lca_portable as { receipts?: unknown[] } | undefined;
  // Receipt JSON is opaque: the old canonical profile bans fractional numbers,
  // while real engine receipts contain confidence/timing fractions.
  state.lca_portable = { codeTable, receipts: options.receipts?.map((receipt) => JSON.stringify(receipt)) ?? previous?.receipts ?? [] };
  return { envelope: sealLapx(state, codeTable.matterId, password), differences: [
    "Envelope salt, nonce, ciphertext and timestamp are regenerated.",
    "lca_portable preserves TS table/receipts; old readers retain but do not execute TS mask/keep, split tags or receipts.",
    "New display/history aliases are appended as old identifier aliases; existing legacy fields are retained.",
  ] };
}
