// Review-loop hook point. The human review loop (span panel, box-select
// patching, decision-event archive, workbench integration) is ticket 6.
// Until it lands the pipeline hands the detected spans to the sink and never
// blocks on it — the default sink is a no-op passthrough.

import type { RuleSpan } from "../rules/engine.ts";

export interface ReviewSink {
  onSpans(spans: readonly RuleSpan[]): void;
}

export const nullReviewSink: ReviewSink = {
  onSpans() {},
};
