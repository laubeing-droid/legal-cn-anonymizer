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

import { actionFor, type Action, type Mode, type Track } from "./modes.ts";
import { runRules, type RuleSpan } from "./rules/engine.ts";
import { loadCanon, type Canon } from "./rules/canon.ts";
import { PlaceholderLedger } from "./ledger/ledger.ts";
import { nullReviewSink, type ReviewSink } from "./review/hook.ts";
import { NerWorkerClient, type InferMeta } from "./ner/client.ts";
import type { NerSpan } from "./ner/continuation.ts";
import {
  applyReplacements,
  renderReplacement,
  type RenderedSpan,
} from "./writeback/text.ts";

export interface ReceiptSpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  provenance: "rule" | "model";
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

export interface ScrubReceipt {
  schemaVersion: "engine-receipt-v0";
  mode: Mode;
  ner: NerReceipt;
  spans: ReceiptSpan[];
  counts: Record<Action, number>;
  /** NER pipeline numbers from the last run (undefined when NER did not run). */
  nerMeta?: InferMeta;
}

export interface ScrubResult {
  text: string;
  receipt: ScrubReceipt;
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

export interface EngineOptions {
  mode?: Mode;
  reviewSink?: ReviewSink;
  /** NER wiring: false disables; omitted/true uses default model resolution. */
  ner?: boolean | NerEngineOptions;
}

export interface Engine {
  readonly mode: Mode;
  scrubText(text: string): Promise<ScrubResult>;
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

  return {
    mode,
    async scrubText(text: string): Promise<ScrubResult> {
      const ruleSpans = runRules(text);
      reviewSink.onSpans(ruleSpans);

      const ner = await runNer(text);
      const canon = loadCanon();
      const merged = mergeRuleAndNerSpans(ruleSpans, ner.spans, canon);

      const ledger = new PlaceholderLedger();
      const rendered = merged.map((span) => {
        const action = actionFor(mode, span.track);
        const surface = text.slice(span.start, span.end);
        const { replacement, code } = renderReplacement(
          action,
          span.type,
          span.codeLabel,
          surface,
          ledger,
        );
        const out: RenderedSpan = {
          start: span.start,
          end: span.end,
          type: span.type,
          action,
          replacement,
          ...(code !== undefined ? { code } : {}),
        };
        return { span, action, out };
      });

      const receiptSpans: ReceiptSpan[] = rendered.map(
        ({ span, action, out }) => ({
          start: span.start,
          end: span.end,
          type: span.type,
          action,
          provenance: span.provenance,
          ...(span.ruleId !== undefined ? { ruleId: span.ruleId } : {}),
          ...(out.code !== undefined ? { code: out.code } : {}),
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
          ner: ner.receipt,
          ...(ner.meta !== undefined ? { nerMeta: ner.meta } : {}),
          spans: receiptSpans,
          counts,
        },
      };
    },
    async dispose(): Promise<void> {
      if (nerClient !== null) await nerClient.dispose();
    },
  };
}
