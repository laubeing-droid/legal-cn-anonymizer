// Matter record advisory lock (the exit-4 "busy" contract of the CLI). One
// writer per matter record: the lock file lives beside the code table inside
// the vault directory (the containment boundary) and carries the owning pid.
// A lock whose pid is no longer alive is stale and may be taken over; a live
// holder makes the record busy. Best-effort advisory guard — the fail-closed
// hardening of the vault lock ships with the release-face ticket.

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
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
 *  lock (dead pid) is taken over.
 *
 *  Release-face hardening (ticket 25, 版本漂移机制 #4): the lock file is
 *  created with exclusive-create (O_EXCL `wx`), so two copies racing on the
 *  same matter record cannot both "win" the exists-then-write window — the
 *  loser lands in the EEXIST branch and reads the winner's live pid. */
export function acquireMatterLock(vaultRoot: string, matterId: string): string {
  const path = matterLockPath(vaultRoot, matterId);
  const payload: LockPayload = {
    schemaVersion: MATTER_LOCK_SCHEMA,
    matterId,
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
  };
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  mkdirSync(dirname(path), { recursive: true });
  // Bounded takeover loop: EEXIST -> inspect the holder -> live = busy /
  // stale or corrupt = take over (unlink then re-create exclusively). The
  // second EEXIST after a takeover attempt is re-inspected, so a losing
  // racer always ends at busy against the real winner, never a double hold.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let fd: number;
    try {
      fd = openSync(path, "wx"); // exclusive create: the race lands here
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const held = JSON.parse(readFileSync(path, "utf8")) as Partial<LockPayload>;
        if (
          held.schemaVersion === MATTER_LOCK_SCHEMA &&
          typeof held.pid === "number" &&
          pidAlive(held.pid)
        ) {
          throw new MatterBusyError(matterId, held.pid);
        }
        // stale (dead pid) or schema-drifted payload: take over
        unlinkSync(path);
      } catch (inner) {
        if (inner instanceof MatterBusyError) throw inner;
        // unreadable/corrupt lock file, or the stale file vanished under our
        // unlink (another takeover won the race): clear and retry via loop
        try {
          unlinkSync(path);
        } catch {
          // already gone — the loop's exclusive create decides the winner
        }
      }
      continue;
    }
    try {
      writeSync(fd, body, 0, "utf8");
    } finally {
      closeSync(fd);
    }
    return path;
  }
  // Loop exhausted under repeated takeover races: report whoever holds now.
  try {
    const held = JSON.parse(readFileSync(path, "utf8")) as Partial<LockPayload>;
    if (held.schemaVersion === MATTER_LOCK_SCHEMA && typeof held.pid === "number") {
      throw new MatterBusyError(matterId, held.pid);
    }
  } catch (error) {
    if (error instanceof MatterBusyError) throw error;
  }
  throw new Error(`matter_lock_race: ${matterId} lock could not be acquired after repeated races`);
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
