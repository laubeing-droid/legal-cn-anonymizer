// One OS-backed writer transaction per matter; process death releases it.
// lock.json is diagnostic/legacy metadata, never the mutual-exclusion primitive.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { matterLedgerPath } from "./ledger.ts";
import { atomicWriteFileSync } from "../storage.ts";
import { ensurePrivateVault,assertVaultPath } from './security.ts';

export const MATTER_LOCK_SCHEMA = "matter-lock-v1";
export class MatterBusyError extends Error {
  constructor(matterId: string, pid: number) {
    super(`matter_busy: ${matterId} is locked by pid ${pid}`);
    this.name = "MatterBusyError";
  }
}
interface LockPayload { schemaVersion: string; matterId: string; pid: number; acquiredAt: string }
const heldLocks = new Map<string, DatabaseSync>();
export function matterLockPath(vaultRoot: string, matterId: string): string {
  matterLedgerPath(vaultRoot, matterId); // validates the public matter id
  return join(vaultRoot, ".locks", `${matterId}.json`);
}
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
function readOwner(path: string): Partial<LockPayload> {
  if (!existsSync(path)) return {};
  try { return JSON.parse(readFileSync(path, "utf8")) as Partial<LockPayload>; }
  catch (error) { if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
}
export function acquireMatterLock(vaultRoot: string, matterId: string, operation?: "lapx-export"): string {
  const path = matterLockPath(vaultRoot, matterId);
  if (heldLocks.has(path)) throw new MatterBusyError(matterId, process.pid);
  ensurePrivateVault(vaultRoot);
  for(const target of [path,`${path}.sqlite`,`${path}.sqlite-journal`,`${path}.sqlite-wal`,`${path}.sqlite-shm`,matterLedgerPath(vaultRoot,matterId)])assertVaultPath(vaultRoot,target);
  mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(`${path}.sqlite`);
  try {
    // A short concurrent save can finish before the CLI reads either half
    // of an export. Wait only in that CLI process. Editors, imports and
    // competing writers must still see busy immediately.
    database.exec(operation === "lapx-export"
      ? "PRAGMA busy_timeout=150; BEGIN IMMEDIATE"
      : "PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
    const legacyPath = join(dirname(matterLedgerPath(vaultRoot, matterId)), "lock.json");
    if (existsSync(legacyPath)) {
      const legacy = readOwner(legacyPath);
      if (typeof legacy.pid !== "number" || pidAlive(legacy.pid)) throw new MatterBusyError(matterId, legacy.pid ?? 0);
    }
    const owner = readOwner(path);
    // Honor a still-running older application that only knows lock.json.
    if (owner.schemaVersion === MATTER_LOCK_SCHEMA && typeof owner.pid === "number" && pidAlive(owner.pid)) {
      throw new MatterBusyError(matterId, owner.pid);
    }
    atomicWriteFileSync(path, JSON.stringify({ schemaVersion: MATTER_LOCK_SCHEMA, matterId, pid: process.pid, acquiredAt: new Date().toISOString() }));
    heldLocks.set(path, database);
    return path;
  } catch (error) {
    database.close();
    // Busy is established by the OS lock; diagnostic JSON may be renamed meanwhile.
    if (((error as { errcode?: number }).errcode ?? 0) % 256 === 5) throw new MatterBusyError(matterId, 0);
    throw error;
  }
}
export function releaseMatterLock(path: string): void {
  const database = heldLocks.get(path);
  if (database === undefined) return;
  try { assertVaultPath(dirname(dirname(path)),path);if (readOwner(path).pid === process.pid) rmSync(path, { force: true }); }
  finally { database.close(); heldLocks.delete(path); }
}
