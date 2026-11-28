// Markdown anchor writeback (station 5, aggregated ledger row B5, ticket 11):
// MD sanitize + export + anchor write-back + the MD export residual check,
// plus the visual-draft fallback when the MD export of a pseudonym draft
// fails.
//
// MD is plain text — raw offsets are text-flow offsets (no docx-style offset
// map). What MD adds is structure that must survive and the anchor seam:
//
//   fence protection  — fenced code blocks keep their delimiter lines
//                       byte-exact (asserted, fail-closed on alteration).
//                       Fence content is sanitized like any other text (the
//                       export residual check must stay zero-miss), but a
//                       code block receives no inline anchor: an HTML comment
//                       inside a code block is literal text and would corrupt
//                       code semantics.
//   anchor write-back — every replacement site in prose carries a stable
//                       HTML-comment anchor <!--lca:N--> (invisible in the
//                       rendered document) — a per-occurrence restore point
//                       written back into the deliverable; the result maps
//                       each anchor back to its input-text offsets.
//   residual check    — the delivery-grade privacy residual scan runs over
//                       the FINAL exported MD artifact (anchors included):
//                       sensitive information never leaks into the export
//                       text, regardless of which pass produced it.
//   visual fallback   — a pseudonym draft with no usable text layer (e.g. a
//                       scanned PDF/image draft) cannot export to MD: the
//                       already-sanitized visual artifact is delivered
//                       instead, named fallbackReason=markdown_unavailable.

import type { Action } from "../modes.ts";
import type { CodeLedger } from "../ledger/ledger.ts";
import { renderMask } from "./text.ts";
import { scanSurfaceResiduals } from "../verify/verify.ts";

// ─── fence structure (fence protection) ──────────────────────────────────────

export interface MdFenceSegment {
  start: number;
  end: number;
  char: "`" | "~";
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})\s*$/;

interface MdLine {
  start: number;
  end: number;
  text: string;
}

function mdLines(text: string): MdLine[] {
  const lines: MdLine[] = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf("\n", start);
    const end = nl === -1 ? text.length : nl + 1;
    lines.push({
      start,
      end,
      text: text.slice(start, nl === -1 ? text.length : nl),
    });
    if (nl === -1) break;
    start = end;
  }
  return lines;
}

interface FenceWalk {
  fences: MdFenceSegment[];
  /** Recognized delimiter lines (opening + closing), raw text, in order. */
  delimiters: string[];
}

function walkFences(text: string): FenceWalk {
  const fences: MdFenceSegment[] = [];
  const delimiters: string[] = [];
  let open: { char: "`" | "~"; run: number; start: number } | null = null;
  for (const line of mdLines(text)) {
    if (open === null) {
      const m = FENCE_OPEN_RE.exec(line.text);
      if (m === null) continue;
      const run = m[1]!;
      const char = run[0] as "`" | "~";
      // CommonMark: the info string of a backtick fence must not contain `.
      if (char === "`" && m[2]!.includes("`")) continue;
      open = { char, run: run.length, start: line.start };
      delimiters.push(line.text);
    } else {
      const m = FENCE_CLOSE_RE.exec(line.text);
      if (m !== null && m[1]![0] === open.char && m[1]!.length >= open.run) {
        fences.push({ start: open.start, end: line.end, char: open.char });
        delimiters.push(line.text);
        open = null;
      }
    }
  }
  // Unclosed fence runs to EOF (still a fence — and still a delimiter line).
  if (open !== null) {
    fences.push({ start: open.start, end: text.length, char: open.char });
  }
  return { fences, delimiters };
}

export function scanMdFences(text: string): MdFenceSegment[] {
  return walkFences(text).fences;
}

export function mdFenceDelimiters(text: string): string[] {
  return walkFences(text).delimiters;
}

// ─── MD export residual check (MD export residual check) ──────────────────

export interface MdResidualReport {
  status: "pass" | "blocked";
  ruleResidual: number;
  ledgerSurfaceResidual: number;
}

/** The export-grade residual gate over the FINAL MD artifact: sensitive
 *  information must never leak into the exported text — a fresh rule-class
 *  hit and a ledger-known writing both block. */
export function verifyMdExport(md: string, ledger: CodeLedger): MdResidualReport {
  const { ruleResidual, ledgerSurfaceResidual } = scanSurfaceResiduals(md, ledger);
  return {
    status: ruleResidual === 0 && ledgerSurfaceResidual === 0 ? "pass" : "blocked",
    ruleResidual,
    ledgerSurfaceResidual,
  };
}

// ─── scrub + anchor write-back ───────────────────────────────────────────────

export interface MdSpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  code?: string;
}

// The engine satisfies this structurally (same seam as the docx writeback).
interface MdSpanSource {
  scrubText(
    text: string,
    options?: { ledger?: CodeLedger },
  ): Promise<{
    text: string;
    receipt: { spans: readonly MdSpan[]; mode: string };
    ledger: CodeLedger;
  }>;
}

export interface MdAnchor {
  /** 1-based occurrence order among the anchors written into the MD. */
  seq: number;
  /** Input-text offsets of the replaced occurrence (map back to the source). */
  start: number;
  end: number;
  type: string;
  action: Action;
  code?: string;
}

export interface MdScrubOptions {
  /** Shared code table (cross-file consistency); omitted = per-run ledger. */
  ledger?: CodeLedger;
}

export interface MdScrubResult {
  /** The sanitized + anchored MD deliverable. */
  md: string;
  /** The engine scrub receipt — typed here as the writeback-relevant
   *  subset; the caller's engine instance carries the full
   *  sanitization-report-v1 (with the delivery check inside). */
  receipt: { spans: readonly MdSpan[]; mode: string };
  ledger: CodeLedger;
  anchors: MdAnchor[];
  anchorsInjected: number;
  /** Replaced sites inside fenced code: sanitized, but no inline anchor. */
  anchorsSkippedInFence: number;
  fences: number;
  /** MD export residual check over the final artifact (this very md). */
  residual: MdResidualReport;
}

function replacementFor(text: string, span: MdSpan): string {
  const surface = text.slice(span.start, span.end);
  if (span.action === "code") {
    if (span.code === undefined) throw new Error("md_span_missing_code");
    return span.code;
  }
  if (span.action === "keep") return surface;
  return renderMask(span.action, span.type, surface);
}

export async function scrubMd(
  text: string,
  engine: MdSpanSource,
  options: MdScrubOptions = {},
): Promise<MdScrubResult> {
  const scrub = await engine.scrubText(
    text,
    options.ledger !== undefined ? { ledger: options.ledger } : undefined,
  );
  const sanitized = scrub.text;
  const { fences } = walkFences(sanitized);

  // Output-text end offset per receipt span (input offsets + replacement
  // deltas); every replaced site gets an anchor, keep spans stay untouched.
  const sorted = [...scrub.receipt.spans].sort((a, b) => a.start - b.start);
  interface Mark {
    at: number;
    anchor: string;
    span: MdSpan;
  }
  const marks: Mark[] = [];
  let delta = 0;
  for (const span of sorted) {
    const replacement = replacementFor(text, span);
    delta += replacement.length - (span.end - span.start);
    // `at` = the sanitized-text offset just after this span's replacement
    // (input end + cumulative deltas including this span's own).
    const at = span.end + delta;
    if (span.action !== "keep") marks.push({ at, anchor: "", span });
  }
  marks.sort((a, b) => a.at - b.at);
  const anchors: MdAnchor[] = [];
  let anchorsSkippedInFence = 0;
  for (const mark of marks) {
    const inFence = fences.some((f) => mark.at >= f.start && mark.at < f.end);
    if (inFence) {
      anchorsSkippedInFence += 1;
      continue;
    }
    mark.anchor = `<!--lca:${anchors.length + 1}-->`;
    anchors.push({
      seq: anchors.length + 1,
      start: mark.span.start,
      end: mark.span.end,
      type: mark.span.type,
      action: mark.span.action,
      ...(mark.span.code !== undefined ? { code: mark.span.code } : {}),
    });
  }
  // Inject descending so earlier offsets stay valid.
  let md = sanitized;
  for (let k = marks.length - 1; k >= 0; k -= 1) {
    const mark = marks[k]!;
    if (mark.anchor === "") continue;
    md = md.slice(0, mark.at) + mark.anchor + md.slice(mark.at);
  }

  // Fence structure evidence: every delimiter line survives byte-exact (a
  // replacement that ate or altered a delimiter line fails closed here).
  const before = mdFenceDelimiters(text);
  const after = mdFenceDelimiters(md);
  if (
    before.length !== after.length ||
    before.some((line, i) => line !== after[i])
  ) {
    throw new Error("md_fence_delimiter_altered");
  }

  const residual = verifyMdExport(md, scrub.ledger);
  return {
    md,
    receipt: scrub.receipt,
    ledger: scrub.ledger,
    anchors,
    anchorsInjected: anchors.length,
    anchorsSkippedInFence,
    fences: fences.length,
    residual,
  };
}

// ─── restore (anchor roundtrip) ──────────────────────────────────────────────

const MD_ANCHOR_RE = /<!--lca:\d+-->/g;

export interface MdRestoreResult {
  text: string;
  /** Code occurrences resolved back to their writings. */
  restored: number;
  anchorsStripped: number;
  leftover: string[];
}

/** Restore an anchored MD deliverable through the code table: strip the
 *  occurrence anchors, then resolve every code alias back to its writing.
 *  Mask/erase classes are irreversible at type level and stay as rendered. */
export function restoreMd(md: string, ledger: CodeLedger): MdRestoreResult {
  let anchorsStripped = 0;
  const deanchored = md.replace(MD_ANCHOR_RE, () => {
    anchorsStripped += 1;
    return "";
  });
  const restored = ledger.restore(deanchored);
  return {
    text: restored.text,
    restored: restored.restored,
    anchorsStripped,
    leftover: restored.leftover,
  };
}

// ─── delivery with the visual fallback ───────────────────────────────────────

/** A blocked (leaky) MD export must never silently become another artifact. */
export class MdDeliveryBlockedError extends Error {
  constructor(report: MdResidualReport) {
    super(
      `md_delivery_blocked(ruleResidual=${report.ruleResidual},ledgerSurfaceResidual=${report.ledgerSurfaceResidual})`,
    );
    this.name = "MdDeliveryBlockedError";
  }
}

export interface MdDeliveryDraft {
  /** The pseudonym draft's text layer; empty/absent = no usable text layer
   *  (scanned drafts) — the MD export is unavailable. */
  text?: string | null;
  /** Already-sanitized visual artifact (the ticket-8/9 output) kept as the
   *  fallback deliverable; delivered untouched on the fallback path. */
  visual?: Uint8Array;
  visualKind?: string;
}

export type MdDelivery =
  | { delivered: "md"; md: string; result: MdScrubResult }
  | {
      delivered: "visual";
      fallbackReason: "markdown_unavailable";
      visual: Uint8Array;
      visualKind: string;
    };

export interface MdDeliveryOptions {
  ledger?: CodeLedger;
}

/** MD delivery of a pseudonym draft: MD export first (sanitize + anchors +
 *  residual gate); a draft with no usable text layer — or a failing MD
 *  export — falls back to the already-sanitized visual artifact
 *  (fallbackReason=markdown_unavailable). A residual block fails closed:
 *  a blocked delivery is never re-packaged as the visual fallback. */
export async function deliverMd(
  draft: MdDeliveryDraft,
  engine: MdSpanSource,
  options: MdDeliveryOptions = {},
): Promise<MdDelivery> {
  const hasText = typeof draft.text === "string" && draft.text.length > 0;
  const hasVisual = draft.visual instanceof Uint8Array && draft.visual.length > 0;
  if (!hasText) {
    if (!hasVisual) throw new Error("md_delivery_no_visual_fallback");
    return {
      delivered: "visual",
      fallbackReason: "markdown_unavailable",
      visual: draft.visual!,
      visualKind: draft.visualKind ?? "unknown",
    };
  }
  try {
    const result = await scrubMd(draft.text as string, engine, options);
    if (result.residual.status === "blocked") {
      throw new MdDeliveryBlockedError(result.residual);
    }
    return { delivered: "md", md: result.md, result };
  } catch (error) {
    if (error instanceof MdDeliveryBlockedError) throw error;
    if (!hasVisual) throw error;
    return {
      delivered: "visual",
      fallbackReason: "markdown_unavailable",
      visual: draft.visual!,
      visualKind: draft.visualKind ?? "unknown",
    };
  }
}
