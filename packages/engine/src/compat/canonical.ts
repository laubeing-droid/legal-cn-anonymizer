// Canonical JSON (ticket 24, 旧仓融合): byte-compatible port of the old
// repo's contracts/canonical.py profile. The .lapx envelope AAD, the sealed
// plaintext and the Ed25519 receipt signatures are all defined over these
// bytes, so a TS-produced value must be byte-identical to the Python one:
//   json.dumps(value, ensure_ascii=False, sort_keys=True,
//              separators=(",", ":"), allow_nan=False).encode("utf-8")
// with dict keys sorted by Unicode code point and floats forbidden.

import { createHash, createHmac } from "node:crypto";

export class CanonicalizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanonicalizationError";
  }
}

/** Code-point order (Python str comparison), not UTF-16 code-unit order. */
function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(j)!;
    if (ca !== cb) return ca < cb ? -1 : 1;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  if (i >= a.length && j >= b.length) return 0;
  return i >= a.length ? -1 : 1;
}

function canonicalize(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new CanonicalizationError("float is forbidden in canonical structures");
    }
    if (!Number.isInteger(value)) {
      throw new CanonicalizationError(
        "non-integer number is not canonicalizable; use a decimal string",
      );
    }
    return String(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "bigint") {
    throw new CanonicalizationError("bigint is not canonicalizable; use a string");
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort(compareCodePoints);
    const body = keys
      .map((key) => `${JSON.stringify(key)}:${canonicalize((value as Record<string, unknown>)[key])}`)
      .join(",");
    return `{${body}}`;
  }
  throw new CanonicalizationError(
    `type ${typeof value} is not canonicalizable; convert it explicitly`,
  );
}

/** Canonical JSON text for a value (compact separators, code-point key order). */
export function canonicalJson(value: unknown): string {
  return canonicalize(value);
}

/** Canonical UTF-8 bytes — the byte domain of every old-repo commitment. */
export function canonicalJsonBytes(value: unknown): Buffer {
  return Buffer.from(canonicalJson(value), "utf8");
}

/** sha256 over canonical bytes; schema_version participates when given
 *  (canonical_json({"schema_version": v}) + b":" + payload), "sha256:" prefixed
 *  — the old canonical_hash convention. */
export function canonicalHash(value: unknown, schemaVersion?: string): string {
  let payload = canonicalJsonBytes(value);
  if (schemaVersion !== undefined) {
    payload = Buffer.concat([
      canonicalJsonBytes({ schema_version: schemaVersion }),
      Buffer.from(":", "utf8"),
      payload,
    ]);
  }
  return "sha256:" + createHash("sha256").update(payload).digest("hex");
}

/** HMAC-SHA256 commitment over canonical bytes (bare hex, no hash notation) —
 *  the old mapping/source-set commitment convention. */
export function hmacSha256Hex(key: Buffer, value: unknown): string {
  return createHmac("sha256", key).update(canonicalJsonBytes(value)).digest("hex");
}
