// Review-loop shared types (ticket 6). Every human decision in the review
// panel becomes an archived decision event (the reference implementation
// archives reviewDecisionEvents inside its project record; ours archives
// them in the matter record under the vault directory — the mapping and the
// archive never leave the vault boundary). Whitelist exemptions are archived
// alongside the events and enforced on later sessions of the same matter.

export const REVIEW_EVENTS_SCHEMA = "review-events-v1";
export const REVIEW_STATE_SCHEMA = "review-state-v0";
export const REVIEW_APPLY_SCHEMA = "review-apply-receipt-v0";

export type ReviewDecisionKind =
  | "session_open"
  | "confirm"
  | "confirm_group"
  | "patch_add"
  | "annotate"
  | "exempt"
  | "unexempt"
  | "drop"
  | "rename_code"
  | "undo"
  | "redo"
  | "apply";

export interface ReviewDecisionEvent {
  /** Monotonic per-matter sequence, 1..n with no gaps (continuity is
   *  re-checked on load; a broken archive fails closed). */
  seq: number;
  ts: string;
  kind: ReviewDecisionKind;
  actor: "human" | "engine";
  /** Decision target (span offsets, type, surface) or rename pair. */
  target?: Record<string, unknown>;
  /** Extra numbers (counts, output path, session stats). */
  detail?: Record<string, unknown>;
}

export interface WhitelistEntry {
  surface: string;
  addedAtSeq: number;
  addedAt: string;
}
