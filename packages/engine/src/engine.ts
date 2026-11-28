// Main orchestrator (the "main process" role of the main + ner-worker
// layout): rules scan -> review hook -> per-span action by mode -> ledger
// codes for alias -> plain-text writeback -> honest receipt.
//
// Spine of the pipeline; later tickets extend it without renaming the seams:
//   ticket 2  merged-canon YAML ruleset replaces the stub scanner
//   ticket 3  NER spans join via the ner-worker client, merge/arbitrate
//   ticket 4+ document-format writebacks replace the plain-text path
//   ticket 5  placeholder ledger becomes the project code table
//   ticket 6  review sink becomes the interactive review loop
//   ticket 7  receipt graduates to the signed delivery contract

import { actionFor, type Action, type Mode } from "./modes.ts";
import { runRules, type RuleSpan } from "./rules/engine.ts";
import { PlaceholderLedger } from "./ledger/ledger.ts";
import { nullReviewSink, type ReviewSink } from "./review/hook.ts";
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
  provenance: "rule";
  ruleId: string;
  code?: string;
  // Never the original surface — offsets and actions only.
}

export interface ScrubReceipt {
  schemaVersion: "engine-receipt-v0";
  mode: Mode;
  ner: { available: false; reason: "not_wired" };
  spans: ReceiptSpan[];
  counts: Record<Action, number>;
}

export interface ScrubResult {
  text: string;
  receipt: ScrubReceipt;
}

export interface EngineOptions {
  mode?: Mode;
  reviewSink?: ReviewSink;
}

export interface Engine {
  readonly mode: Mode;
  scrubText(text: string): ScrubResult;
}

const EMPTY_COUNTS: Record<Action, number> = {
  code: 0,
  partialMask: 0,
  fullMask: 0,
  erase: 0,
  keep: 0,
};

export function createEngine(options: EngineOptions = {}): Engine {
  const mode: Mode = options.mode ?? "alias";
  const reviewSink: ReviewSink = options.reviewSink ?? nullReviewSink;

  return {
    mode,
    scrubText(text: string): ScrubResult {
      const spans: RuleSpan[] = runRules(text);
      reviewSink.onSpans(spans);

      const ledger = new PlaceholderLedger();
      const rendered = spans.map((span) => {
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
          ruleId: span.ruleId,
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
          ner: { available: false, reason: "not_wired" },
          spans: receiptSpans,
          counts,
        },
      };
    },
  };
}
