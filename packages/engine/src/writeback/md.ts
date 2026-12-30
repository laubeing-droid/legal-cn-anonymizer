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
//   inline syntax      — an anchor never lands where an HTML comment would
//                       corrupt inline MD syntax: link/image destinations in
//                       parentheses, autolinks and raw inline HTML in angle
//                       brackets, inline code spans, source HTML comments.
//                       Such sites take the nearest safe offset (end of the
//                       enclosing construct wins ties). The occurrence-order
//                       mapping (seq -> input offsets) carries the restore
//                       point, so a displaced anchor keeps restore-point
//                       equivalence (ticket F13 inline-syntax awareness).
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
  /** false = unclosed fence running to EOF: the region past `end` has no
   *  closing delimiter, so an insert AT `end` (text end) lands inside the
   *  block. A closed fence's `end` sits past its delimiter line — an insert
   *  there is between blocks and safe. */
  closed: boolean;
}

// A trailing \r is part of a CRLF line (the line text excludes only the \n,
// and JS `.` never matches \r) — without the `\r?` a CRLF-authored fence is
// not recognized at all and fenced sites would take prose anchors inside a
// rendered code block (CommonMark: \r\n is a line ending).
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)\r?$/;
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
        fences.push({
          start: open.start,
          end: line.end,
          char: open.char,
          closed: true,
        });
        delimiters.push(line.text);
        open = null;
      }
    }
  }
  // Unclosed fence runs to EOF (still a fence — and still a delimiter line).
  if (open !== null) {
    fences.push({
      start: open.start,
      end: text.length,
      char: open.char,
      closed: false,
    });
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

// ─── inline-syntax-aware anchor placement (ticket F13) ──────────────────────

/** Injection-offset interval where an HTML-comment anchor would corrupt
 *  inline MD syntax. Half-open [start, end): an insert at offset p is
 *  unsafe iff start <= p < end. */
export interface MdUnsafeZone {
  start: number;
  end: number;
}

interface MdPendingRun {
  start: number;
  len: number;
}

/** Merge overlapping/touching intervals: sorted output, pairwise disjoint
 *  (next.start > cur.end), so both zone.end and zone.start - 1 are safe
 *  offsets for any single zone. */
function mergeZones(zones: MdUnsafeZone[]): MdUnsafeZone[] {
  const sorted = [...zones].sort((a, b) => a.start - b.start);
  const out: MdUnsafeZone[] = [];
  for (const z of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && z.start <= last.end) {
      if (z.end > last.end) last.end = z.end;
    } else {
      out.push({ start: z.start, end: z.end });
    }
  }
  return out;
}

/** Jump over a quoted attribute value; -1 when the quote never closes. */
function skipQuoted(text: string, i: number): number {
  const q = text[i]!;
  let j = i + 1;
  while (j < text.length && text[j] !== q && text[j] !== "\n") j += 1;
  return text[j] === q ? j + 1 : -1;
}

/** Link/image destination zone for the "](" at cb: [cb+1, closeParen+1) —
 *  an anchor anywhere between the label and the closing paren (including
 *  right after "]") would break the link. Parens nest, quotes guard `)`,
 *  backslash escapes; a destination never spans a line. */
function linkDestZone(text: string, cb: number): MdUnsafeZone | null {
  let j = cb + 2;
  let depth = 1;
  while (j < text.length) {
    const c = text[j]!;
    if (c === "\n") return null;
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (depth === 1 && (c === '"' || c === "'")) {
      const after = skipQuoted(text, j);
      if (after === -1) return null;
      j = after;
      continue;
    }
    if (c === "(") depth += 1;
    else if (c === ")") {
      depth -= 1;
      if (depth === 0) return { start: cb + 1, end: j + 1 };
    }
    j += 1;
  }
  return null;
}

/** Angle-bracket construct zone at the `<` at lt: autolink, raw inline tag,
 *  HTML comment, CDATA, processing instruction, declaration — [lt+1, gt+1)
 *  (an insert just before `<` or just after `>` stays safe). `<` followed by
 *  a non-opener (CJK text, digit, whitespace — including alias codes like
 *  <手机号A>) is literal text and stays unzoned. Tags and autolinks are
 *  same-line constructs; attribute quotes guard the closing `>`; comments
 *  and CDATA may span lines. */
function angleZone(text: string, lt: number): MdUnsafeZone | null {
  const c1 = text[lt + 1] ?? "";
  if (c1 === "!" && text.startsWith("<!--", lt)) {
    const close = text.indexOf("-->", lt + 4);
    return close === -1 ? null : { start: lt + 1, end: close + 3 };
  }
  if (c1 === "!" && text.startsWith("<![", lt)) {
    const close = text.indexOf("]]>", lt + 3);
    return close === -1 ? null : { start: lt + 1, end: close + 3 };
  }
  const opens =
    c1 === "/" ||
    c1 === "!" ||
    c1 === "?" ||
    (c1 >= "a" && c1 <= "z") ||
    (c1 >= "A" && c1 <= "Z");
  if (!opens) return null;
  const lineEnd = text.indexOf("\n", lt + 1);
  const bound = lineEnd === -1 ? text.length : lineEnd;
  let j = lt + 1;
  while (j < bound) {
    const c = text[j]!;
    if (c === '"' || c === "'") {
      const after = skipQuoted(text, j);
      if (after === -1 || after > bound) return null;
      j = after;
      continue;
    }
    if (c === ">") return { start: lt + 1, end: j + 1 };
    j += 1;
  }
  return null;
}

/** The offsets where injecting an anchor would corrupt inline MD syntax:
 *  link/image destinations in parentheses, autolinks and raw inline HTML in
 *  angle brackets, source HTML comments, inline code spans. Scanned over the
 *  sanitized text; fence regions are skipped (fenced replacements receive no
 *  anchor anyway, and a fence boundary is a block edge that closes open code
 *  spans). Output merged: sorted, pairwise disjoint. */
export function scanMdInlineUnsafeZones(
  text: string,
  fences: MdFenceSegment[],
): MdUnsafeZone[] {
  const raw: MdUnsafeZone[] = [];
  const pendingRuns: MdPendingRun[] = [];
  let i = 0;
  while (i < text.length) {
    const fence = fences.find((f) => i >= f.start && i < f.end);
    if (fence !== undefined) {
      i = fence.end;
      pendingRuns.length = 0;
      continue;
    }
    const c = text[i]!;
    if (c === "`") {
      let j = i;
      while (j < text.length && text[j] === "`") j += 1;
      const len = j - i;
      const open = pendingRuns.findIndex((p) => p.len === len);
      if (open !== -1) {
        // code span: the whole span including both delimiter runs is unsafe
        raw.push({ start: pendingRuns[open]!.start + 1, end: j });
        pendingRuns.splice(open, 1);
      } else {
        pendingRuns.push({ start: i, len });
      }
      i = j;
      continue;
    }
    if (c === "]" && text[i + 1] === "(") {
      const zone = linkDestZone(text, i);
      if (zone !== null) {
        raw.push(zone);
        i = zone.end;
        continue;
      }
    }
    if (c === "<") {
      const zone = angleZone(text, i);
      if (zone !== null) {
        raw.push(zone);
        i = zone.end;
        continue;
      }
    }
    i += 1;
  }
  return mergeZones(raw);
}

/** Nearest safe anchor offset for an insert position inside a zone: the
 *  closer zone boundary wins, ties go forward (the anchor stays after the
 *  construct it annotates). With merged disjoint zones both boundaries are
 *  safe: zone.end (insert after the last zone char) and zone.start - 1
 *  (insert before the first zone char). */
export function nearestSafeAnchorOffset(
  at: number,
  zones: readonly MdUnsafeZone[],
): number {
  const zone = zones.find((z) => z.start <= at && at < z.end);
  if (zone === undefined) return at;
  const forward = zone.end;
  const backward = zone.start - 1;
  return forward - at <= at - backward ? forward : backward;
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
  /** Anchors moved off their natural site to the nearest offset that does
   *  not corrupt inline MD syntax (ticket F13). */
  anchorsDisplaced: number;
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
  // Inline-syntax safety zones of the sanitized text (ticket F13): where an
  // HTML-comment anchor must not be injected.
  const unsafeZones = scanMdInlineUnsafeZones(sanitized, fences);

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
  // An offset is inside a fenced block when it lies in [start, end); an
  // unclosed fence additionally owns its `end` (= text end) — an anchor
  // appended there would be literal text inside the still-open code block.
  const inFence = (p: number): boolean =>
    fences.some((f) => p >= f.start && (p < f.end || (p === f.end && !f.closed)));
  for (const mark of marks) {
    if (inFence(mark.at)) {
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
  // Move anchors off inline-syntax-unsafe offsets to the nearest safe one
  // (ticket F13). The occurrence-order mapping (anchors[].seq -> input
  // offsets) is unchanged, so restore-point equivalence survives the move.
  const fenceStarts = new Set(fences.map((f) => f.start));
  const insideFenceContent = (p: number): boolean =>
    fences.some(
      (f) => p > f.start && (p < f.end || (p === f.end && !f.closed)),
    );
  let anchorsDisplaced = 0;
  for (const mark of marks) {
    if (mark.anchor === "") continue;
    let pos = nearestSafeAnchorOffset(mark.at, unsafeZones);
    if (pos !== mark.at) {
      // boundary insurance: never drop an anchor onto a fence delimiter line
      // or inside fenced content — both would alter the fence and fail the
      // delimiter check below; fall back to the opposite zone boundary.
      const zone = unsafeZones.find((z) => z.start <= mark.at && mark.at < z.end);
      if (
        zone !== undefined &&
        (fenceStarts.has(pos) || insideFenceContent(pos))
      ) {
        pos = pos === zone.end ? zone.start - 1 : zone.end;
      }
      anchorsDisplaced += 1;
      mark.at = pos;
    }
  }
  // Inject descending so earlier offsets stay valid; the stable sort keeps
  // occurrence (seq) order for anchors that land on the same offset.
  marks.sort((a, b) => a.at - b.at);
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
    anchorsDisplaced,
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
