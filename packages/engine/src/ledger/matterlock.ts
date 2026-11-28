// Matter record advisory lock (the exit-4 "busy" contract of the CLI). One
// writer per matter record: the lock file lives beside the code table inside
// the vault directory (the containment boundary) and carries the owning pid.
// A lock whose pid is no longer alive is stale and may be taken over; a live
// holder makes the record busy. Best-effort advisory guard — the fail-closed
// hardening of the vault lock ships with the release-face ticket.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { matterLedgerPath } from "./ledger.ts";

export const MATTER_LOCK_SCHEMA = "matter-lock-v1";

/** Raised when the matter record is held by a live process (CLI exit 4). */
export class MatterBusyError extends Error {
  constructor(matterId: string, pid: number) {
    super(`matter_busy: ${matterId} is locked by pid ${pid}`);
    this.name = "MatterBusyError";
  }
}

interface LockPayload {
  schemaVersion: string;
  matterId: string;
  pid: number;
  acquiredAt: string;
}

// Lock sits beside the code table; the matter-id guard comes from
// matterLedgerPath so both paths share the same fail-closed validation.
export function matterLockPath(vaultRoot: string, matterId: string): string {
  const ledgerPath = matterLedgerPath(vaultRoot, matterId); // validates the id
  return join(dirname(ledgerPath), "lock.json");
}

function pidAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Acquire the advisory lock for a matter record. Returns the lock path.
 *  Throws MatterBusyError when a live process holds the record; a stale
 *  lock (dead pid) is taken over. */
export function acquireMatterLock(vaultRoot: string, matterId: string): string {
  const path = matterLockPath(vaultRoot, matterId);
  if (existsSync(path)) {
    try {
      const held = JSON.parse(readFileSync(path, "utf8")) as Partial<LockPayload>;
      if (
        held.schemaVersion === MATTER_LOCK_SCHEMA &&
        typeof held.pid === "number" &&
        pidAlive(held.pid)
      ) {
        throw new MatterBusyError(matterId, held.pid);
      }
    } catch (error) {
      if (error instanceof MatterBusyError) throw error;
      // unreadable/corrupt lock file: not a live holder — take over
    }
  }
  const payload: LockPayload = {
    schemaVersion: MATTER_LOCK_SCHEMA,
    matterId,
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return path;
}

/** Release a lock this process owns (never deletes a foreign holder's file). */
export function releaseMatterLock(path: string): void {
  if (!existsSync(path)) return;
  try {
    const held = JSON.parse(readFileSync(path, "utf8")) as Partial<LockPayload>;
    if (held.pid !== process.pid) return;
    rmSync(path, { force: true });
  } catch {
    // unreadable lock at release time: leave it — a stale lock is taken over
  }
}
