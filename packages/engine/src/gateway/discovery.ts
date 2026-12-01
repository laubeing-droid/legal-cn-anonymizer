// Gateway discovery file (ticket 22, AI collaboration gateway): the
// application side publishes one discovery record per adapter identity under
// the vault — pipeName + 64-hex sessionSecret + gateway pid — and a connector
// validates the pid is alive before trusting the record. The sessionSecret is
// credential material, so the file lives inside the vault directory (the
// containment boundary) and never leaves it.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensurePrivateVault } from '../ledger/security.ts';

/** The three adapter identities the gateway serves. Each adapter gets its
 *  own discovery record; presenting one adapter's config under another
 *  identity is the mismatch case the handshake rejects. */
export const GATEWAY_ADAPTERS = ["cli", "mcp", "dsh"] as const;
export type GatewayAdapter = (typeof GATEWAY_ADAPTERS)[number];

export const GATEWAY_DISCOVERY_SCHEMA = "lca-gateway-discovery-v1";
export const GATEWAY_PROTOCOL_VERSION = "lca-gateway-v1";

export interface GatewayDiscovery {
  schema: string;
  pipeName: string;
  /** 64 hex characters = 32 random bytes. */
  sessionSecret: string;
  /** Gateway process id — liveness is checked before the record is trusted. */
  pid: number;
  adapter: GatewayAdapter;
  startedAt: string;
}

/** Named gateway failure: every rejection carries a code, never an empty
 *  success (the same discipline as the MCP face). */
export class GatewayError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message === undefined ? code : `${code}: ${message}`);
    this.name = "GatewayError";
    this.code = code;
  }
}

export function gatewayDir(vaultRoot: string): string {
  return join(vaultRoot, "gateway");
}

export function discoveryPath(vaultRoot: string, adapter: GatewayAdapter): string {
  return join(gatewayDir(vaultRoot), `discovery-${adapter}.json`);
}

export function isGatewayAdapter(value: unknown): value is GatewayAdapter {
  return typeof value === "string" && (GATEWAY_ADAPTERS as readonly string[]).includes(value);
}

export function isSessionSecretShape(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

export function isPipeNameShape(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,120}$/.test(value);
}

/** Write the discovery record atomically (tmp file + rename) so a connector
 *  never observes a half-written record. Creates the vault gateway dir. */
export function writeDiscovery(vaultRoot: string, record: GatewayDiscovery): string {
  ensurePrivateVault(vaultRoot);
  const path = discoveryPath(vaultRoot, record.adapter);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
  return path;
}

/** Read and shape-validate a discovery record. Throws GatewayError with code
 *  "gateway_discovery_missing" / "gateway_discovery_invalid". */
export function readDiscovery(vaultRoot: string, adapter: GatewayAdapter, discoveryPathOverride?: string): GatewayDiscovery {
  const path = discoveryPathOverride ?? discoveryPath(vaultRoot, adapter);
  if (!existsSync(path)) {
    throw new GatewayError("gateway_discovery_missing", `no discovery record for adapter ${adapter}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new GatewayError("gateway_discovery_invalid", `discovery record is not JSON: ${path}`);
  }
  if (typeof raw !== "object" || raw === null) {
    throw new GatewayError("gateway_discovery_invalid", `discovery record is not an object: ${path}`);
  }
  const record = raw as Partial<GatewayDiscovery>;
  const invalid = (why: string): GatewayError =>
    new GatewayError("gateway_discovery_invalid", `discovery record ${path}: ${why}`);
  if (record.schema !== GATEWAY_DISCOVERY_SCHEMA) throw invalid(`wrong schema tag`);
  if (!isPipeNameShape(record.pipeName)) throw invalid("pipeName is not a safe name");
  if (!isSessionSecretShape(record.sessionSecret)) throw invalid("sessionSecret is not 64 hex characters");
  if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0) {
    throw invalid("pid is not a positive integer");
  }
  if (typeof record.startedAt !== "string") throw invalid("startedAt is missing");
  // NOTE: the record's bound adapter is deliberately NOT checked against the
  // reading process's declared identity here — the authoritative identity
  // gate is the gateway handshake ("connector_mismatch" at initialize), so a
  // connector holding another adapter's config must still reach the gateway
  // and be rejected there, not silently by its own pre-flight check.
  return record as GatewayDiscovery;
}

/** True when the process is running: kill(pid, 0) succeeds (or reports
 *  EPERM — alive but owned by another user). ESRCH and invalid pids are
 *  dead. */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The pid-liveness gate from the mechanism: a discovery record whose
 *  gateway process is gone is stale and must never be trusted. Throws
 *  GatewayError "gateway_stale". */
export function assertDiscoveryAlive(record: GatewayDiscovery): void {
  if (!pidAlive(record.pid)) {
    throw new GatewayError("gateway_stale", `gateway pid ${record.pid} is not running`);
  }
}
