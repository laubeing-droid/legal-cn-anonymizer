// Main orchestrator (the "main process" role of the main + ner-worker
// layout): rules scan -> NER spans via the ner-worker -> merge/arbitrate ->
// per-span action by mode -> ledger codes for alias -> plain-text writeback ->
// honest receipt.
//
// Spine of the pipeline; later tickets extend it without renaming the seams:
//   ticket 4+ document-format writebacks replace the plain-text path
//   ticket 5  placeholder ledger becomes the project code table
//   ticket 6  review sink becomes the interactive review loop
//   ticket 7  receipt graduates to the signed delivery contract
//
// Ticket 3 NER wiring: the ner-worker runs the ticket-3 pipeline (sentence
// split, batch 16 dynamic padding, purity gate, full-document second pass,
// continuation/page-seam stitch) and returns document-offset spans for the
// three model classes PER/ORG/address. Merge/arbitration keeps the minimal
// deterministic form of the station-3 priority chain — deterministic rule hits
// win overlaps, NER fills the rest; the full confidence-tiered arbitration
// (honest three-tier receipt) lands with the station-3 ticket.
//
// Fail-closed: an unavailable model or a worker failure keeps the rules-only
// path and the receipt reports the named reason — never a silent pass.
//
// Ticket 5 ledger seam: the placeholder ledger becomes the project code
// table. One writing (SurfaceKey = surface + role tag) = one code; role words
// governing a name span override the code prefix (原告张三 -> <原告A>, the
// zero-trust vendor's role-aware naming) and split homonyms into distinct
// unknowns. The replace track is reversible through the ledger; the mask
// track is irreversible at type level (declared per span in the receipt);
// the keep track is booked and untouched. Callers may pass a shared ledger
// (EngineOptions.ledger) for project-level cross-file consistency.

import { actionFor, type Action, type Mode, type Track } from "./modes.ts";
import { runRules, type RuleSpan } from "./rules/engine.ts";
import { loadCanon, type Canon } from "./rules/canon.ts";
import { CodeLedger, type LedgerStats, type SurfaceKey } from "./ledger/ledger.ts";
import { nullReviewSink, type ReviewSink } from "./review/hook.ts";
import { NerWorkerClient, type InferMeta } from "./ner/client.ts";
import type { NerSpan } from "./ner/continuation.ts";
import {
  applyReplacements,
  renderMask,
  type RenderedSpan,
} from "./writeback/text.ts";

export interface ReceiptSpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  provenance: "rule" | "model" | "manual";
  /** Type-level reversibility declaration: replace-track codes are
   *  restorable through the ledger; mask/erase classes are not; keep spans
   *  were never altered. */
  reversible: boolean;
  ruleId?: string;
  code?: string;
  // Never the original surface — offsets and actions only.
}

export type NerReceipt =
  | { available: true; modelSource: "vault" | "master"; modelReleaseTag: string }
  | {
      available: false;
      reason:
        | "disabled"
        | "model_unavailable"
        | "ner_inference_failed"
        | "ner_worker_failed";
    };

export interface ReceiptLedgerStats extends LedgerStats {
  /** "shared" = caller-supplied project ledger (cross-file consistent);
   *  "run" = fresh per-run ledger. */
  scope: "shared" | "run";
}

export interface ScrubReceipt {
  schemaVersion: "engine-receipt-v0";
  mode: Mode;
  ner: NerReceipt;
  spans: ReceiptSpan[];
  counts: Record<Action, number>;
  /** Code-table bookkeeping numbers (counts only — never surfaces). */
  ledger: ReceiptLedgerStats;
  /** NER pipeline numbers from the last run (undefined when NER did not run). */
  nerMeta?: InferMeta;
}

export interface ScrubResult {
  text: string;
  receipt: ScrubReceipt;
  /** The code table used by this run. When a shared ledger was passed in,
   *  this is the same instance (cross-file consistency); otherwise it is the
   *  fresh per-run ledger. Restore: result.ledger.restore(result.text). */
  ledger: CodeLedger;
}

export interface NerEngineOptions {
  /** Explicit model directory override (bypasses vault/master resolution). */
  modelDir?: string;
  /** Vault root override (tests use temp vaults). */
  vaultRoot?: string;
  /** Page seam offsets for 跨页缝合. */
  seams?: readonly number[];
  /** Full-document second pass (台账 A11). Default true. */
  secondPass?: boolean;
}

// Ticket 6 review seam: a detection result the review loop can hold, edit
// through human decisions, and hand back for rendering. DetectedSpan carries
// the role tag computed once at detection (the scrub render path reuses it
// so the reviewed view and the rendered output always agree).
export interface DetectedSpan {
  start: number;
  end: number;
  type: string;
  track: Track;
  provenance: "rule" | "model";
  ruleId?: string;
  codeLabel: string;
  /** Role override for name spans (原告/律师/...) — split tag + code prefix. */
  role: string | null;
}

export interface DetectResult {
  spans: DetectedSpan[];
  ner: NerReceipt;
  nerMeta?: InferMeta;
}

/** One span in a review render plan: an explicit action per span (the global
 *  mode is already baked in by the session, per-span overrides applied). */
export interface RenderPlanSpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  provenance: "rule" | "model" | "manual";
  ruleId?: string;
  codeLabel: string;
  role: string | null;
}

export interface RenderPlan {
  spans: readonly RenderPlanSpan[];
  ner: NerReceipt;
  nerMeta?: InferMeta;
}

export interface ScrubTextOptions {
  /** Render exactly this reviewed plan instead of detecting again (review
   *  loop apply step: the human decided on these very spans). */
  plan?: RenderPlan;
}

export interface EngineOptions {
  mode?: Mode;
  reviewSink?: ReviewSink;
  /** NER wiring: false disables; omitted/true uses default model resolution. */
  ner?: boolean | NerEngineOptions;
  /** Shared project code table (C1 cross-file consistency). Omitted = a
   *  fresh per-run ledger. The mapping never leaves the process/vault. */
  ledger?: CodeLedger;
  /** File label recorded in ledger occurrences (rename-sync bookkeeping). */
  file?: string;
}

export interface Engine {
  readonly mode: Mode;
  /** Rules + NER + merge + role tags, without rendering. The review loop
   *  (ticket 6) drives this, edits the result through human decisions, and
   *  hands it back to scrubText as a render plan. */
  detectText(text: string): Promise<DetectResult>;
  scrubText(text: string, options?: ScrubTextOptions): Promise<ScrubResult>;
  dispose(): Promise<void>;
}

const EMPTY_COUNTS: Record<Action, number> = {
  code: 0,
  partialMask: 0,
  fullMask: 0,
  erase: 0,
  keep: 0,
};

// NER model classes map onto the field-universe categories; PER has no rule
// category (names are NER/grammar-only per the universe), so its label lives
// here. Tracks follow the universe disposition: names/orgs swap (replace),
// addresses mask.
const NER_CATEGORY_FALLBACKS: Record<string, { type: string; label: string; track: Track }> = {
  PER: { type: "name", label: "姓名", track: "replace" },
  ORG: { type: "org_suffix", label: "机构名", track: "replace" },
  address: { type: "address_label", label: "住址", track: "mask" },
};

function nerCategory(canon: Canon, nerType: string): { type: string; label: string; track: Track } | null {
  const fallback = NER_CATEGORY_FALLBACKS[nerType];
  if (fallback === undefined) return null;
  const category = canon.categories.get(fallback.type);
  if (category !== undefined) {
    return { type: fallback.type, label: category.label, track: category.track };
  }
  return fallback;
}

interface MergedSpan {
  start: number;
  end: number;
  type: string;
  track: Track;
  provenance: "rule" | "model";
  ruleId?: string;
  codeLabel: string;
}

// Role-override prefixes (aggregated ledger row C4): a name span governed by
// a role word takes the role as its code prefix and its split tag (原告张三
// -> <原告A>; the vendor's role-aware naming, owner-pinned homonym split).
// The word table is the canon lexicon data (procedural + transaction role
// words), longest match first; connectors may sit between role and name.
const ROLE_CONNECTORS = "：:为系即·、,， \t";

function roleTagWords(canon: Canon): string[] {
  const words: string[] = [];
  for (const lexicon of canon.lexicons) {
    if (lexicon.name === "role_words" || lexicon.name === "trade_roles") {
      words.push(...lexicon.words);
    }
  }
  return words.sort((a, b) => b.length - a.length || a.localeCompare(b));
}

export function roleTagFor(canon: Canon, text: string, start: number): string | null {
  return scanRoleTag(roleTagWords(canon), text, start);
}

function scanRoleTag(words: readonly string[], text: string, start: number): string | null {
  let head = start;
  while (head > 0 && ROLE_CONNECTORS.includes(text[head - 1]!)) head -= 1;
  if (head === 0) return null;
  const before = text.slice(0, head);
  for (const word of words) {
    if (before.endsWith(word)) return word;
  }
  return null;
}

// Minimal deterministic form of the station-3 priority chain: deterministic
// rule hits win overlaps, NER fills the rest. Greedy over (start, longer
// first, rule before model).
export function mergeRuleAndNerSpans(
  ruleSpans: readonly RuleSpan[],
  nerSpans: readonly NerSpan[],
  canon: Canon,
): MergedSpan[] {
  interface Candidate extends MergedSpan {
    rank: number;
  }
  const candidates: Candidate[] = [
    ...ruleSpans.map((span) => ({
      start: span.start,
      end: span.end,
      type: span.type,
      track: span.track,
      provenance: "rule" as const,
      ruleId: span.ruleId,
      codeLabel: span.codeLabel,
      rank: 0,
    })),
    ...nerSpans.flatMap((span) => {
      const category = nerCategory(canon, span.type);
      if (category === null) return [];
      return [
        {
          start: span.start,
          end: span.end,
          type: category.type,
          track: category.track,
          provenance: "model" as const,
          codeLabel: category.label,
          rank: 1,
        },
      ];
    }),
  ];
  candidates.sort(
    (a, b) =>
      a.start - b.start ||
      b.end - b.start - (a.end - a.start) ||
      a.rank - b.rank,
  );
  const out: Candidate[] = [];
  let lastEnd = -1;
  for (const candidate of candidates) {
    if (candidate.start >= lastEnd) {
      out.push(candidate);
      lastEnd = candidate.end;
    }
  }
  return out;
}

export function createEngine(options: EngineOptions = {}): Engine {
  const mode: Mode = options.mode ?? "alias";
  const reviewSink: ReviewSink = options.reviewSink ?? nullReviewSink;
  const sharedLedger = options.ledger ?? null;
  const fileLabel = options.file ?? "";
  const nerDisabled = options.ner === false;
  const nerOptions: NerEngineOptions =
    options.ner === true || options.ner === undefined || options.ner === false
      ? {}
      : options.ner;
  const nerClient = nerDisabled ? null : new NerWorkerClient(nerOptions);

  const runNer = async (
    text: string,
  ): Promise<{ spans: NerSpan[]; receipt: NerReceipt; meta?: InferMeta }> => {
    if (nerClient === null) {
      return { spans: [], receipt: { available: false, reason: "disabled" } };
    }
    const result = await nerClient.infer(text, {
      ...(nerOptions.seams !== undefined ? { seams: nerOptions.seams } : {}),
      ...(nerOptions.secondPass !== undefined
        ? { secondPass: nerOptions.secondPass }
        : {}),
    });
    if (result.ok) {
      return {
        spans: result.spans,
        receipt: {
          available: true,
          modelSource: result.meta.modelSource,
          modelReleaseTag: result.meta.modelReleaseTag,
        },
        meta: result.meta,
      };
    }
    return {
      spans: [],
      receipt: { available: false, reason: result.code },
    };
  };

  // Detection phase: rules + NER + merge + role tags, no rendering. Role tags
  // are computed once here; the scrub render path and the review loop both
  // consume the same tags, so the reviewed view and the rendered output agree.
  const detect = async (text: string): Promise<DetectResult> => {
    const ruleSpans = runRules(text);
    reviewSink.onSpans(ruleSpans);

    const ner = await runNer(text);
    const canon = loadCanon();
    const merged = mergeRuleAndNerSpans(ruleSpans, ner.spans, canon);
    const roleWords = roleTagWords(canon);
    const spans: DetectedSpan[] = merged.map((span) => ({
      start: span.start,
      end: span.end,
      type: span.type,
      track: span.track,
      provenance: span.provenance,
      ...(span.ruleId !== undefined ? { ruleId: span.ruleId } : {}),
      codeLabel: span.codeLabel,
      role: span.type === "name" ? scanRoleTag(roleWords, text, span.start) : null,
    }));
    return {
      spans,
      ner: ner.receipt,
      ...(ner.meta !== undefined ? { nerMeta: ner.meta } : {}),
    };
  };

  interface RenderInputSpan {
    start: number;
    end: number;
    type: string;
    action: Action;
    provenance: "rule" | "model" | "manual";
    ruleId?: string;
    codeLabel: string;
    role: string | null;
  }

  return {
    mode,
    detectText: detect,
    async scrubText(text: string, options?: ScrubTextOptions): Promise<ScrubResult> {
      const ledger = sharedLedger ?? new CodeLedger();
      let inputs: RenderInputSpan[];
      let nerReceipt: NerReceipt;
      let nerMeta: InferMeta | undefined;
      if (options?.plan !== undefined) {
        // Review-loop apply step: render exactly the reviewed plan. The
        // pipeline does not detect again — the human decided on these spans.
        inputs = options.plan.spans.map((span) => ({ ...span }));
        nerReceipt = options.plan.ner;
        nerMeta = options.plan.nerMeta;
      } else {
        const detection = await detect(text);
        inputs = detection.spans.map((span) => ({
          start: span.start,
          end: span.end,
          type: span.type,
          action: actionFor(mode, span.track),
          provenance: span.provenance,
          ...(span.ruleId !== undefined ? { ruleId: span.ruleId } : {}),
          codeLabel: span.codeLabel,
          role: span.role,
        }));
        nerReceipt = detection.ner;
        nerMeta = detection.nerMeta;
      }

      const rendered = inputs.map((span) => {
        const action = span.action;
        const surface = text.slice(span.start, span.end);
        const baseKey: SurfaceKey = { surface, splitTag: null };
        if (action === "code") {
          // Role override: a name span governed by a role word is its own
          // unknown (split tag = role) and takes the role as code prefix.
          const role = span.role;
          const key: SurfaceKey =
            role !== null ? { surface, splitTag: role } : baseKey;
          const prefix = role ?? span.codeLabel;
          const alloc = ledger.allocateFor(key, prefix, fileLabel);
          const out: RenderedSpan = {
            start: span.start,
            end: span.end,
            type: span.type,
            action,
            replacement: alloc.code,
          };
          return { span, action, out, code: alloc.code, reversible: true };
        }
        if (action === "keep") {
          ledger.recordKeep(baseKey, fileLabel);
          const out: RenderedSpan = {
            start: span.start,
            end: span.end,
            type: span.type,
            action,
            replacement: surface,
          };
          return { span, action, out, reversible: true };
        }
        // Mask track: partial/full/erase — irreversible at type level, booked
        // in the table and declared so per span in the receipt.
        const replacement = renderMask(action, span.type, surface);
        ledger.recordMask(baseKey, action, replacement, fileLabel);
        const out: RenderedSpan = {
          start: span.start,
          end: span.end,
          type: span.type,
          action,
          replacement,
        };
        return { span, action, out, reversible: false };
      });

      const receiptSpans: ReceiptSpan[] = rendered.map(
        ({ span, action, out, code, reversible }) => ({
          start: span.start,
          end: span.end,
          type: span.type,
          action,
          provenance: span.provenance,
          reversible,
          ...(span.ruleId !== undefined ? { ruleId: span.ruleId } : {}),
          ...(code !== undefined ? { code } : {}),
        }),
      );

      const counts = { ...EMPTY_COUNTS };
      for (const span of receiptSpans) counts[span.action] += 1;

      const output = applyReplacements(
        text,
        rendered.map((r) => r.out),
      );

      return {
        text: output,
        receipt: {
          schemaVersion: "engine-receipt-v0",
          mode,
          ner: nerReceipt,
          ledger: { ...ledger.stats(), scope: sharedLedger !== null ? "shared" : "run" },
          ...(nerMeta !== undefined ? { nerMeta } : {}),
          spans: receiptSpans,
          counts,
        },
        ledger,
      };
    },
    async dispose(): Promise<void> {
      if (nerClient !== null) await nerClient.dispose();
    },
  };
}
