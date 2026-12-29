// Decision-event archive + whitelist registry for the review loop (ticket 6).
// One matter record file under the vault directory holds the append-only
// event list and the current whitelist section; events are numbered 1..n
// without gaps and the loader fails closed on a corrupt file.
//
// Safe boundary: the archive lives under <vaultRoot>/matters/<matterId>/ —
// the same containment rule as the code table.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { atomicWriteFileSync } from "../storage.ts";
import { dirname, join } from "node:path";
import {assertVaultPath} from '../ledger/security.ts';
import {
  REVIEW_EVENTS_SCHEMA,
  type ReviewDecisionEvent,
  type ReviewDecisionKind,
  type WhitelistEntry,
} from "./types.ts";

/** Matter archive path under the vault root; the matter id is validated
 *  fail-closed exactly like the code-table path (no traversal). */
export function reviewEventsPath(vaultRoot: string, matterId: string): string {
  if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/.test(matterId)) {
    throw new Error(`review_bad_matter_id: ${matterId}`);
  }
  return join(vaultRoot, "matters", matterId, "review-decision-events.json");
}

export class ReviewArchive {
  readonly matterId: string;
  private readonly path: string | null;
  private readonly events: ReviewDecisionEvent[] = [];
  private whitelist: WhitelistEntry[] = [];

  private constructor(matterId: string, path: string | null) {
    this.matterId = matterId;
    this.path = path;
  }

  /** path=null keeps an ephemeral in-memory archive (no vault write). */
  static loadOrCreate(path: string | null, matterId: string): ReviewArchive {
    if(path!==null)assertVaultPath(dirname(path),path);
    const archive = new ReviewArchive(matterId, path);
    if (path !== null && existsSync(path)) archive.loadFrom(path);
    return archive;
  }

  private loadFrom(path: string): void {
    const raw = JSON.parse(readFileSync(path, "utf8")) as {
      schemaVersion?: string;
      matterId?: string;
      events?: unknown;
      whitelist?: unknown;
    };
    if (raw.schemaVersion !== REVIEW_EVENTS_SCHEMA) {
      throw new Error(`review_events_schema_unsupported: ${String(raw.schemaVersion)}`);
    }
    if (raw.matterId !== this.matterId) {
      throw new Error(`review_events_matter_mismatch: ${String(raw.matterId)} != ${this.matterId}`);
    }
    if (!Array.isArray(raw.events)) throw new Error("review_events_corrupt");
    this.events.push(
      ...raw.events.map((item, i) => {
        const event = item as Partial<ReviewDecisionEvent>;
        if (
          event.seq !== i + 1 ||
          typeof event.ts !== "string" ||
          typeof event.kind !== "string" ||
          (event.actor !== "human" && event.actor !== "engine")
        ) {
          throw new Error(`review_events_corrupt_seq: ${i}`);
        }
        return event as ReviewDecisionEvent;
      }),
    );
    if (!Array.isArray(raw.whitelist)) throw new Error("review_events_corrupt");
    this.whitelist.push(
      ...raw.whitelist.map((item) => {
        const entry = item as Partial<WhitelistEntry>;
        if (typeof entry.surface !== "string" || typeof entry.addedAtSeq !== "number") {
          throw new Error("review_events_corrupt_whitelist");
        }
        return { surface: entry.surface, addedAtSeq: entry.addedAtSeq, addedAt: entry.addedAt ?? "" };
      }),
    );
  }

  append(
    kind: ReviewDecisionKind,
    target?: Record<string, unknown>,
    detail?: Record<string, unknown>,
    actor: "human" | "engine" = "human",
  ): ReviewDecisionEvent {
    const event: ReviewDecisionEvent = {
      seq: this.events.length + 1,
      ts: new Date().toISOString(),
      kind,
      actor,
      ...(target !== undefined ? { target } : {}),
      ...(detail !== undefined ? { detail } : {}),
    };
    this.events.push(event);
    return event;
  }

  /** Rewrite the whitelist section to the session's current truth (exempt /
   *  unexempt / undo / redo). addedAt bookkeeping survives round trips. */
  replaceWhitelist(surfaces: readonly string[]): void {
    const now = new Date().toISOString();
    const kept = new Map(this.whitelist.map((entry) => [entry.surface, entry]));
    this.whitelist = surfaces.map((surface) => {
      const existing = kept.get(surface);
      return existing ?? { surface, addedAtSeq: this.events.length, addedAt: now };
    });
  }

  whitelistSurfaces(): string[] {
    return this.whitelist.map((entry) => entry.surface);
  }

  eventsView(): readonly ReviewDecisionEvent[] {
    return this.events;
  }

  eventsCount(): number {
    return this.events.length;
  }

  /** An append-only decision batch is durable as one atomic write. A
   * failed write must not count as a human approval in the live session. */
  appendBatch(record:()=>void):void {
    const before=this.events.length;
    try {
      record();
      this.save();
    }catch(error){
      this.events.length=before;
      throw error;
    }
  }

  /** Write-through persistence; a no-op for the ephemeral archive. */
  save(): void {
    if (this.path === null) return;
    assertVaultPath(dirname(this.path),this.path);
    const payload = {
      schemaVersion: REVIEW_EVENTS_SCHEMA,
      matterId: this.matterId,
      events: this.events,
      whitelist: this.whitelist,
    };
    mkdirSync(dirname(this.path), { recursive: true });
    atomicWriteFileSync(this.path, `${JSON.stringify(payload, null, 2)}\n`);
  }
}
