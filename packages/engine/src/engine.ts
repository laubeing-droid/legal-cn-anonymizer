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
// split, batch 16 dynamic padding, purity gate, boundary-neighborhood second
// pass, continuation/page-seam stitch) and returns document-offset spans for the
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
//
// Ticket 7 delivery contract: the receipt graduates to sanitization-report-v1
// with the station-3 three-tier provenance (ruleOverride / modelConfirmed /
// defaultMasked — the honest trigger-path labels pinned by the priority-chain
// formalization), the delivery check (privacy / integrity / utility gates with
// residual counts) embedded, page markers via declared page seams, and the
// output hash binding.

import { joinCellCompanies } from "./rules/organizations.ts";
import { hasGap, pieceCode, pieces, renderCode } from "./writeback/gaps.ts";
import { createHash } from "node:crypto";
import { arbitratePrioritySpans, calibratedTier, ruleSignal, type EntropyCalibration, type PriorityResult, type PrioritySpan } from "./priority.ts";
import { actionFor, type Action, type Mode, type Track } from "./modes.ts";
import {
  isChecksumCandidate,
  runRules,
  type RuleSpan,
} from "./rules/engine.ts";
import {
  filterWhitelist,
  scanBlacklist,
  scanCustomRules,
  type CompiledCustomRules,
} from "./rules/custom.ts";
import { literalKey, literalOccurrences } from "./rules/literals.ts";
import { loadCanon, type Canon, type CanonLoadOptions } from "./rules/canon.ts";
import { CodeLedger, type LedgerStats, type SurfaceKey } from "./ledger/ledger.ts";
import { creatorTag } from "./identity.ts";
import { nullReviewSink, type ReviewSink } from "./review/hook.ts";
import { NerWorkerClient, type InferMeta } from "./ner/client.ts";
import { regionIndexAt } from "./ner/segment.ts";
import type { NerSpan } from "./ner/continuation.ts";
import { verifyDelivery, type VerifyReport } from "./verify/verify.ts";
import {
  applyReplacements,
  renderMask,
  type RenderedSpan,
} from "./writeback/text.ts";

// Station-3 honest receipt provenance (priority-chain PC-7 closed set plus the
// human-review decision label; each value names the real trigger path).
// Ticket F3 adds "checksumCandidate": a GB11643 checksum-mismatch suspect —
// the surface stays untouched (keep) pending the human review decision, so it
// is a source of its own, not a mask justification.
// Ticket 29 adds "writingPropagation": a same-writing occurrence re-found by
// propagateWritings (the owner ruling 同写法传播) — always a review candidate,
// never a machine confirmation of itself.
export type SpanProvenance =
  | "ruleOverride"
  | "modelConfirmed"
  | "defaultMasked"
  | "checksumCandidate"
  | "writingPropagation"
  | "manual";

/** Ticket 29 reason on a propagated candidate whose occurrence intersects a
 *  keep-track span (R13: the same date string a date rule keeps as a legal
 *  event date). The machine never carves the keep span on its own — the
 *  candidate goes to the human marked as conflicting with the keep rule. */
export const WRITING_PROPAGATION_CONFLICT_REASON = "keep_rule_conflict";

// Station-3 confidence bands over the model's normalized token entropy
// (机钉口径: confident band H̃ < 0.25, hesitation band H̃ ∈ [0.25, 0.70],
// extreme-entropy noise band folds into hesitation — mask first, send anyway).
// Calibration via temperature scaling is model-line work; until then the
// deployed int8 model's raw softmax drives the bands.
export const CONFIDENT_ENTROPY_MAX = 0.25;
export const HESITANT_ENTROPY_MAX = 0.7;

/** Tier a model span lands in from its worst-token normalized entropy.
 *  Missing/unparsable confidence fails safe into defaultMasked (mask anyway,
 *  label honestly). */
export function modelSpanTier(entropy: number | undefined): "modelConfirmed" | "defaultMasked" {
  if (entropy === undefined || !Number.isFinite(entropy) || entropy < 0) {
    return "defaultMasked";
  }
  return entropy < CONFIDENT_ENTROPY_MAX ? "modelConfirmed" : "defaultMasked";
}

export interface ReceiptSpan {
  sourceSpans?: PriorityResult["sourceSpans"];
  reviewRequired?: boolean;
  start: number;
  end: number;
  type: string;
  action: Action;
  provenance: SpanProvenance;
  /** Type-level reversibility declaration: replace-track codes are
   *  restorable through the ledger; mask/erase classes are not; keep spans
   *  were never altered. */
  reversible: boolean;
  ruleId?: string;
  /** modelConfirmed carries its confidence signals (worst-token margin and
   *  normalized entropy); defaultMasked carries them when available. */
  score?: number;
  entropy?: number;
  /** 1-based page number when page seams were declared (页码标识). */
  page?: number;
  code?: string;
  /** Ticket F3: "id_checksum_mismatch" on checksumCandidate spans — the named
   *  reason the span is only a review candidate. */
  reason?: string;
  // Never the original surface — offsets and actions only.
}

export type NerReceipt =
  | { available: true; modelSource: "vault" | "master"; modelReleaseTag: string }
  | {
      available: false;
      reason:
        | "disabled"
        | "model_unavailable"
        | "runtime_dependency_absent"
        | "ner_inference_failed"
        | "ner_worker_failed";
    };

export interface ReceiptLedgerStats extends LedgerStats {
  /** "shared" = caller-supplied project ledger (cross-file consistent);
   *  "run" = fresh per-run ledger. */
  scope: "shared" | "run";
}

export interface ScrubReceipt {
  schemaVersion: "sanitization-report-v1";
  /** Which copy produced this receipt: <pkg>@<version> (ticket 25, 版本漂移
   *  机制 #2 — a mixed global-CLI / host-plugin installation is attributable
   *  per receipt). */
  creator: string;
  /** Matter id of the shared ledger (empty/absent for per-run ledgers). */
  matterId?: string;
  mode: Mode;
  ner: NerReceipt;
  spans: ReceiptSpan[];
  counts: Record<Action, number>;
  /** Code-table bookkeeping numbers (counts only — never surfaces). */
  ledger: ReceiptLedgerStats;
  /** NER pipeline numbers from the last run (undefined when NER did not run). */
  nerMeta?: InferMeta;
  /** Delivery check over the sanitized output (privacy / integrity / utility
   *  gates + residual counts). status "blocked" = do not send. */
  verify: VerifyReport;
  /** SHA256 of the sanitized output (delivery binding for downstream). */
  outputSha256: string;
  /** Page map when page seams were declared: the seam offsets used and the
   *  resulting page count (页码标识). */
  pageMap?: { seams: number[]; pages: number };
}

export interface ScrubResult {
  text: string;
  receipt: ScrubReceipt;
  /** The code table used by this run. When a shared ledger was passed in,
   *  this is the same instance (cross-file consistency); otherwise it is the
   *  fresh per-run ledger. Restore: result.ledger.restore(result.text). */
  ledger: CodeLedger;
}

/** Public delivery is a separate decision from producing a private draft.
 * A rule rescan alone cannot establish coverage of unknown semantic entities. */
export function assessDelivery(receipt: ScrubReceipt): {
  status: "ready" | "blocked" | "review_required";
  reasons: string[];
} {
  const reasons: string[] = [];
  if (!receipt.ner.available) reasons.push(`ner_${receipt.ner.reason}`);
  if (receipt.verify.status !== "pass") reasons.push("verification_failed");
  if (reasons.length) return { status: "blocked", reasons };
  if (!receipt.verify.coverage.heterogeneousNerVerifier) reasons.push("independent_semantic_verifier_unavailable");
  else if (receipt.verify.coverage.semanticVerifierQualified !== true) reasons.push("independent_semantic_verifier_unqualified");
  if ((receipt.verify.semantic?.residualCount ?? 0) > 0) reasons.push("semantic_residual_candidates");
  if (receipt.spans.some(span => span.reviewRequired || span.provenance === "checksumCandidate" || span.provenance === "defaultMasked")) {
    reasons.push("unresolved_review_candidates");
  }
  return { status: reasons.length ? "review_required" : "ready", reasons };
}

export interface NerEngineOptions {
  /** Explicit model directory override (bypasses vault/master resolution). */
  modelDir?: string;
  /** Vault root override (tests use temp vaults). */
  vaultRoot?: string;
  /** Page seam offsets for 跨页缝合. */
  seams?: readonly number[];
  /** Boundary-neighborhood second pass (台账 A11). Default true. */
  secondPass?: boolean;
}

// Ticket 6 review seam: a detection result the review loop can hold, edit
// through human decisions, and hand back for rendering. DetectedSpan carries
// the role tag computed once at detection (the scrub render path reuses it
// so the reviewed view and the rendered output always agree) and the honest
// three-tier provenance of the station-3 arbitration.
export interface DetectedSpan {
  counselMask?: true;
  /** Physical review pieces of one logical writing. Relative geometry also
   * survives workbook occurrence remapping without retaining raw surfaces. */
  frame?: { offset: number; length: number; part: number; cells?: readonly {start:number; end:number}[] };
  sourceSpans?: PriorityResult["sourceSpans"];
  reviewRequired?: boolean;
  start: number;
  end: number;
  type: string;
  track: Track;
  provenance: Exclude<SpanProvenance, "manual">;
  ruleId?: string;
  /** Model confidence signals (model spans only). */
  score?: number;
  entropy?: number;
  /** Ticket F3: "id_checksum_mismatch" on checksumCandidate spans. */
  reason?: string;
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
  /** Absolute coordinates only. No workbook content in the plan. */
  cellFrame?: DetectedSpan["frame"];
  sourceSpans?: PriorityResult["sourceSpans"];
  reviewRequired?: boolean;
  start: number;
  end: number;
  type: string;
  action: Action;
  provenance: SpanProvenance;
  ruleId?: string;
  score?: number;
  entropy?: number;
  /** Ticket F3: "id_checksum_mismatch" on checksumCandidate spans. */
  reason?: string;
  codeLabel: string;
  role: string | null;
}

export interface RenderPlan {
  /** Explicit human dispositions; vault-only original offsets, never surfaces. */
  exemptions?: readonly { start: number; end: number }[];
  spans: readonly RenderPlanSpan[];
  ner: NerReceipt;
  nerMeta?: InferMeta;
}

export interface ScrubTextOptions {
  /** Private text of the original workbook for reviewed cross-cell bindings. */
  cellSource?: string;
  /** A single isolated spreadsheet field, never a document paragraph. */
  cell?: boolean;
  /** Render exactly this reviewed plan instead of detecting again (review
   *  loop apply step: the human decided on these very spans). */
  plan?: RenderPlan;
  /** Page seam offsets (页码标识): offset s = first character index of the
   *  page after the seam; receipt spans carry their 1-based page number. */
  pageSeams?: readonly number[];
  /** Workbook/document-scoped ledger for multi-cell writebacks (ticket 10):
   *  one table per workbook = the cross-sheet unified mapping (the same
   *  surface gets the same code in every sheet). Takes precedence over the
   *  engine-level shared ledger; without either, every call gets a fresh
   *  per-run ledger. */
  ledger?: CodeLedger;
}

export interface EngineOptions {
  /** Explicit per-edition opt-in. Never changes the court actor default. */
  maskCounsel?: boolean;
  calibration?: EntropyCalibration;
  strictReview?: boolean;
  /** Explicit category switches; omitted preserves the owner-approved defaults. */
  rules?: CanonLoadOptions;
  /** Explicit offline independent-verifier asset; never downloaded at runtime. */
  semanticVerifierDir?: string;
  mode?: Mode;
  reviewSink?: ReviewSink;
  /** NER wiring: false disables; omitted/true uses default model resolution. */
  ner?: boolean | NerEngineOptions;
  /** Page seam offsets (页码标识): fed to the NER cross-page stitch and used
   *  for the receipt page markers. */
  pageSeams?: readonly number[];
  /** Shared project code table (C1 cross-file consistency). Omitted = a
   *  fresh per-run ledger. The mapping never leaves the process/vault. */
  ledger?: CodeLedger;
  /** File label recorded in ledger occurrences (rename-sync bookkeeping). */
  file?: string;
  /** Compiled custom rules store (ticket 23, ledger A13): custom regex
   *  rules + blacklist literals join the rules scan; whitelist literals
   *  exempt exactly-matching detected spans from every disposition. */
  customRules?: CompiledCustomRules;
}

/** 票40: physical field ranges (spreadsheet cells). Sentence split, boundary
 *  rescan and stitching stay inside one range; text outside every range (the
 *  panel's locator headings) is not sent to the model. */
export interface DetectTextOptions {
  /** Hint at first model load only. Never reload to change thread count. */
  shareCpu?: boolean;
  regions?: readonly { start: number; end: number }[];
}

export interface Engine {
  readonly mode: Mode;
  readonly mandatoryTerms?: readonly string[];
  /** Load this engine's existing worker in parallel with page preparation. */
  prepareNer?(options?: Pick<DetectTextOptions, "shareCpu">): Promise<void>;
  /** Rules + NER + merge + role tags, without rendering. The review loop
   *  (ticket 6) drives this, edits the result through human decisions, and
   *  hands it back to scrubText as a render plan. */
  detectText(text: string, options?: DetectTextOptions): Promise<DetectResult>;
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
  sourceSpans?: PriorityResult["sourceSpans"];
  reviewRequired?: boolean;
  start: number;
  end: number;
  type: string;
  track: Track;
  provenance: Exclude<SpanProvenance, "manual">;
  ruleId?: string;
  score?: number;
  entropy?: number;
  reason?: string;
  codeLabel: string;
}

const ROLE_CONNECTORS = "：:为系即·、,， \t";

// Role-override prefixes (aggregated ledger row C4): a name span governed by
// a role word takes the role as its code prefix and its split tag (原告张三
// -> <原告A>; the vendor's role-aware naming, owner-pinned homonym split).
// The word table is the canon lexicon data (procedural + transaction role
// words), longest match first; connectors may sit between role and name.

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
  for (const word of words) {
    if (text.endsWith(word, head)) return word;
  }
  return null;
}

// Ticket 28 (owner ruling ⑤: court actors and lawyers are never renamed). A
// name span bound to the 律师 role word — nothing but role connectors between
// the name and 律师 — inside a sentence that names a law firm, is the lawyer
// identification apposition and stays keep-track. Citizen-agent names (no law
// firm in the sentence) keep their replace track per the field universe. The
// window is deliberately tight, and under-keep is the fail-safe direction: a
// missed lawyer name still only proposes a code the reviewer can keep, while
// a wrongly kept party name would under-protect the non-review scrub path.
const SENTENCE_BREAKS = "。！？；\n\r";

function lawyerNameKeep(text: string, span: { start: number; end: number }): boolean {
  // A named litigation agent explicitly styled as a lawyer needs no firm
  // in the same sentence. A fee or a document title isn't a qualification.
  if (/(?:委托诉讼代理人|诉讼代理人|委托代理人)[ \t　:：]*$/.test(text.slice(Math.max(0, span.start - 20), span.start)) &&
      /^[ \t　]*律师(?:[，。；：、,.(（)）\s]|已|将|于|向|在|出庭|代理|提交|签署|$)/.test(text.slice(span.end))) return true;
  let sentenceStart = 0;
  for (let i = span.start - 1; i >= 0; i -= 1) {
    if (SENTENCE_BREAKS.includes(text[i]!)) {
      sentenceStart = i + 1;
      break;
    }
  }
  let sentenceEnd = text.length;
  for (let i = span.end; i < text.length; i += 1) {
    if (SENTENCE_BREAKS.includes(text[i]!)) {
      sentenceEnd = i;
      break;
    }
  }
  if (!text.slice(sentenceStart, sentenceEnd).includes("律师事务所")) return false;
  let head = span.end;
  while (head < text.length && ROLE_CONNECTORS.includes(text[head]!)) head += 1;
  return text.startsWith("律师", head);
}

// Ticket 29 (owner ruling 同写法传播，按实体确认): every writing the engine
// already recognized is searched across the full text; occurrences no existing
// span fully covers become review candidates. The machine never decides a
// candidate on its own — the reviewer confirms it with the entity group.
//   sources   — merged spans on the replace/mask track with writing length
//               >= minWritingLength (review path 2, non-review scrub 3; short
//               names must not propagate on the unattended path where they
//               could clip other names). Keep-track types never propagate.
//   role      — scanRoleTag at the occurrence; when it finds nothing: one
//               source (or all sources agreeing) passes its role through,
//               several different roles attribute the nearest preceding
//               source (the owner ruling 看不出的就近归) — if nothing
//               precedes, the nearest following source.
//   conflict  — an occurrence intersecting a keep-track span is NOT carved
//               out of the keep span; it becomes a second candidate marked
//               WRITING_PROPAGATION_CONFLICT_REASON for the human (review
//               path only — the non-review scrub path has no adjudicator, so
//               it must not generate a span it cannot render next to the keep
//               decision; the keep stands until a human says otherwise).
// Candidates are appended after the detected spans; provenance is honest
// ("writingPropagation"), reviewRequired stays true until a human decides.
export interface PropagateWritingsOptions {
  minWritingLength: number;
  keepConflicts: boolean;
  /** 票40: physical field ranges — a writing never propagates into the
   *  non-content text between them (panel locator headings). */
  regions?: readonly { start: number; end: number }[];
}

export function propagateWritings(
  text: string,
  spans: readonly DetectedSpan[],
  roleWords: readonly string[],
  options: PropagateWritingsOptions,
): DetectedSpan[] {
  const sources = new Map<string, DetectedSpan[]>();
  for (const span of spans) {
    if (span.track !== "replace" && span.track !== "mask") continue;
    const surface = literalKey(text.slice(span.start, span.end));
    if (surface.length < options.minWritingLength) continue;
    const bucket = sources.get(surface);
    if (bucket !== undefined) bucket.push(span);
    else sources.set(surface, [span]);
  }
  // Interval union with monotone prefix maxima. Both nested and crossing
  // input spans can occur even when a caller supplies unsorted evidence.
  const overlapIndex = (keep: boolean) => {
    const sorted = spans.filter(s => (s.track === "keep") === keep).sort((a,b) => a.start - b.start);
    let last = 0;
    const ends = sorted.map(s => last = Math.max(last, s.end));
    return (start: number, end: number): boolean => {
      let lo = 0, hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sorted[mid]!.start < end) lo = mid + 1;
        else hi = mid;
      }
      return lo > 0 && ends[lo - 1]! > start;
    };
  };
  const overlapsActive = overlapIndex(false), overlapsKeep = overlapIndex(true);
  const candidates: DetectedSpan[] = [];
  // The search folds layout gaps once. Offset ranges and ledger entries
  // always use original text. Hits are grouped by writing in reading order.
  let previous = "", sourceIndex = 0;
  let ordered: DetectedSpan[] = [];
  for (const {start, end, literal} of literalOccurrences(text, [...sources.keys()])) {
    if (previous !== literal) {
      ordered = sources.get(literal)!.sort((a, b) => a.start - b.start);
      previous = literal;
      sourceIndex = 0;
    }
    // 票40: an occurrence outside every physical field is locator text.
    if (options.regions !== undefined) {
      const region = regionIndexAt(options.regions, start);
      if (region < 0 || region !== regionIndexAt(options.regions, end - 1)) continue;
    }
    // Already covered or crossing: never carve an active frame.
    if (overlapsActive(start,end)) continue;
    const conflicts = overlapsKeep(start,end);
    if (conflicts && !options.keepConflicts) continue;
    while (sourceIndex + 1 < ordered.length && ordered[sourceIndex + 1]!.start <= start) sourceIndex++;
    const source = ordered[sourceIndex]!;
    const role = scanRoleTag(roleWords, text, start) ?? source.role;
    candidates.push({
      start,
      end,
      type: source.type,
      track: source.track,
      provenance: "writingPropagation",
      reviewRequired: true,
      ...(conflicts ? { reason: WRITING_PROPAGATION_CONFLICT_REASON } : {}),
      codeLabel: source.codeLabel,
      role,
    });
  }
  // Two candidates for different writings can overlap (a short source writing
  // occurring inside a longer source writing). Longest frame wins: a contained
  // candidate is already framed by the longer one, and a crossing candidate
  // yields — its surface stays (partially) outside the frames and any residual
  // fails closed at the delivery check. Without this, two active candidates
  // would collide in the render plan.
  const ranked = candidates.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const kept: DetectedSpan[] = [];
  for (const candidate of ranked) {
    if (kept.length && kept.at(-1)!.end > candidate.start) continue;
    kept.push(candidate);
  }
  return kept;
}

// Ticket 29 role attribution for the whole text (the owner ruling 正文每处
// 归谁先看旁边角色词、看不出的就近归，不降人工): a name span whose own
// position shows no role word inherits the nearest PRECEDING explicit role
// word of the SAME writing. Homonyms under different explicit roles stay
// distinct (the owner-pinned ledger split); a writing with no explicit role
// before an occurrence keeps role null. Only replace/mask-track names unify —
// keep-track names (court actors, lawyers) are not ledger unknowns.
function unifyNameRoles(text: string, spans: readonly DetectedSpan[]): DetectedSpan[] {
  const lastExplicit = new Map<string, string>();
  const ordered = [...spans].sort((a, b) => a.start - b.start);
  return ordered.map((span) => {
    if ((span.type !== "name" && span.ruleId !== "blacklist") || span.track === "keep") return span;
    const surface = literalKey(text.slice(span.start, span.end));
    if (span.role !== null) {
      lastExplicit.set(surface, span.role);
      return span;
    }
    const inherited = lastExplicit.get(surface);
    return inherited !== undefined ? { ...span, role: inherited } : span;
  });
}

// Station-3 priority chain, minimal deterministic merge: deterministic rule
// hits win overlaps (ruleOverride — a rule hit always protects, and a
// structured rule always beats the model), NER fills the rest with the honest
// tier from its confidence signals (modelConfirmed / defaultMasked — a
// universe miss never vetoes a model span, hesitant spans mask anyway).
// Ticket F3: checksum candidates are the low-confidence tail — provenance
// checksumCandidate, rank 2, they lose overlap arbitration to both rule hits
// and model spans (they only ever fill untouched ground).
// Resolve each disputed interval by signal tier, length and input order.
// Winning over a checksum candidate does not confer model calibration.
export function mergeRuleAndNerSpans(
  ruleSpans: readonly RuleSpan[],
  nerSpans: readonly NerSpan[],
  canon: Canon,
  options: { calibration?: EntropyCalibration; modelSha256?: string; strictReview?: boolean } = {},
): MergedSpan[] {
  const candidates: PrioritySpan[] = [
    ...ruleSpans.map((span) => {
      const checksumCandidate = isChecksumCandidate(span);
      return {
        start: span.start,
        end: span.end,
        type: span.type,
        track: span.track,
        provenance: checksumCandidate
          ? ("checksumCandidate" as const)
          : ("ruleOverride" as const),
        ruleId: span.ruleId,
        ...(checksumCandidate ? { reason: span.reason } : {}),
        codeLabel: span.codeLabel,
        signal: ruleSignal(span),
      };
    }),
    ...nerSpans.flatMap((span) => {
      const category = nerCategory(canon, span.type);
      if (category === null) return [];
      const recovered = span.reviewRequired === true;
      const provenance = recovered ? "defaultMasked" as const : calibratedTier(span.type, span.entropy, options.calibration, { modelSha256: options.modelSha256 ?? "", rulesSha256: canon.sourceSha256 });
      return [
        {
          start: span.start,
          end: span.end,
          type: category.type,
          track: category.track,
          provenance,
          ...(span.score !== undefined ? { score: span.score } : {}),
          ...(span.entropy !== undefined ? { entropy: span.entropy } : {}),
          codeLabel: category.label,
          signal: recovered ? "review-candidate" as const : provenance === "modelConfirmed" ? "model-confident" as const : "model-hesitant" as const,
          ...(recovered ? { reason: "orphan_bio_I_requires_review" } : {}),
        },
      ];
    }),
  ];
  return arbitratePrioritySpans(candidates, options.strictReview);
}

export function actionForDetection(mode: Mode, span: { provenance: SpanProvenance; track: Track; counselMask?: boolean }): Action {
  if (span.counselMask) return "fullMask";
  if (span.track === "keep") return "keep";
  return span.provenance === "defaultMasked" && mode === "alias" ? "fullMask" : actionFor(mode, span.track);
}

export function createEngine(options: EngineOptions = {}): Engine {
  const rules = options.rules;
  const semanticVerifierDir = options.semanticVerifierDir;
  let semanticVerifier: Promise<Awaited<ReturnType<typeof import("./verify/semantic.ts").createSemanticVerifier>>> | null = null;
  let semanticVerifierInstance: Awaited<ReturnType<typeof import("./verify/semantic.ts").createSemanticVerifier>> | null = null;
  const mode: Mode = options.mode ?? "alias";
  const reviewSink: ReviewSink = options.reviewSink ?? nullReviewSink;
  const sharedLedger = options.ledger ?? null;
  const fileLabel = options.file ?? "";
  const customRules = options.customRules && {
    ...options.customRules, blacklist: [...options.customRules.blacklist],
    whitelist: new Set(options.customRules.whitelist),
  };
  const pageSeams = options.pageSeams;
  const nerDisabled = options.ner === false;
  const nerOptions: NerEngineOptions =
    options.ner === true || options.ner === undefined || options.ner === false
      ? {}
      : options.ner;
  // Page seams flow to the NER cross-page stitch when the caller did not set
  // the ner-specific seams directly.
  const nerSeams = nerOptions.seams ?? pageSeams;
  const nerClient = nerDisabled ? null : new NerWorkerClient(nerOptions);

  const runNer = async (
    text: string,
    regions: DetectTextOptions["regions"],
    reuseBatches: boolean,
    shareCpu?: boolean,
  ): Promise<{ spans: NerSpan[]; receipt: NerReceipt; meta?: InferMeta }> => {
    if (nerClient === null) {
      return { spans: [], receipt: { available: false, reason: "disabled" } };
    }
    const result = await nerClient.infer(text, {
      reuseBatches, shareCpu,
      ...(nerSeams !== undefined ? { seams: nerSeams } : {}),
      ...(regions !== undefined ? { regions } : {}),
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

  // Detection phase: rules + custom rules + NER + merge + role tags, no
  // rendering. Role tags are computed once here; the scrub render path and
  // the review loop both consume the same tags, so the reviewed view and the
  // rendered output agree. `propagation` carries the ticket-29 same-writing
  // pass: the review loop propagates writings of length >= 2 (with keep
  // conflicts surfaced to the human), the non-review scrub path only length
  // >= 3 and never generates keep conflicts it cannot adjudicate.
  const detect = async (
    text: string,
    propagation?: PropagateWritingsOptions,
    regions?: DetectTextOptions["regions"],
    ledger = sharedLedger,
    shareCpu?: boolean,
  ): Promise<DetectResult> => {
    // Ticket F3: the engine scan emits GB11643 checksum mismatches as named
    // keep-track candidates — never silently rejected, the review loop decides.
    const ner = await runNer(text, regions, !!sharedLedger && sharedLedger === ledger, shareCpu);
    let ruleSpans = runRules(text, rules, { retainOverlaps: true, checksumCandidates: true, personSpans: ner.spans.filter(span => span.type === "PER"), organizationSpans: ner.spans.filter(span => span.type === "ORG") });
    if (customRules !== undefined) {
      // Ticket 23: custom regex rules and blacklist literals join the
      // deterministic scan (same disjoint-span discipline as the canon);
      // candidates still only fill the gaps (dedupeConfirmedFirst).
      ruleSpans = [
          ...ruleSpans,
          ...scanCustomRules(text, customRules),
        ...scanBlacklist(text, customRules),
      ];
    }
    // 票40: a rule hit lying wholly in the non-content text between physical
    // fields is a locator-heading match, not document content (a hit that
    // crosses a field edge is kept and fails closed downstream as before).
    if (regions !== undefined) {
      ruleSpans = ruleSpans.filter(
        (span) => regionIndexAt(regions, span.start) >= 0 || regionIndexAt(regions, span.end - 1) >= 0,
      );
    }
    reviewSink.onSpans(ruleSpans);

    const canon = loadCanon(rules);
    const merged = mergeRuleAndNerSpans(ruleSpans, ner.spans, canon, { calibration: options.calibration, modelSha256: ner.meta?.modelSha256, strictReview: options.strictReview });
    const roleWords = roleTagWords(canon);
    let spans: DetectedSpan[] = merged.map((span) => ({
      start: span.start,
      end: span.end,
      type: span.type,
      track: span.type === "name" && span.track !== "keep" && lawyerNameKeep(text, span) ? "keep" : span.track,
      provenance: span.provenance,
      sourceSpans: span.sourceSpans,
      reviewRequired: span.reviewRequired,
      ...(span.ruleId !== undefined ? { ruleId: span.ruleId } : {}),
      ...(span.score !== undefined ? { score: span.score } : {}),
      ...(span.entropy !== undefined ? { entropy: span.entropy } : {}),
      ...(span.reason !== undefined ? { reason: span.reason } : {}),
      codeLabel: span.codeLabel,
      role: span.type === "name" || span.ruleId === "blacklist" ? scanRoleTag(roleWords, text, span.start) : null,
    }));
    // Ticket 29: bare-written occurrences of a roled writing inherit the
    // nearest preceding explicit role (看不出的就近归) before propagation,
    // so one person lands in one entity group with one code.
    if(options.maskCounsel){
      for(const span of spans){
        if(span.track!=="keep")continue;
        const prefix=text.slice(Math.max(0,span.start-28),span.start);
        const suffix=text.slice(span.end,span.end+60);
        if(span.type==="org_law_firm" ||
           (span.type==="name" && lawyerNameKeep(text,span)) ||
           (span.type==="court_actor" && (/律师\s*[:：]?\s*$/.test(prefix) ||
             /代理人\s*[:：]?\s*$/.test(prefix) && /^[，,（(]\s*[^，。；\n]{0,50}律师/.test(suffix)))) {
          span.track="mask";
          span.counselMask=true;
        }
      }
    }
    if (regions?.length) spans = joinCellCompanies(text, spans, regions);
    spans = unifyNameRoles(text, spans);
    // Ticket 23: whitelist literals exempt an exactly-matching detected
    // surface from every disposition (rules, custom rules, NER alike). The
    // exemption runs BEFORE propagation so an exempted writing neither
    // propagates nor comes back as a candidate, and again after, so a
    // candidate whose surface is a whitelist literal stays exempt.
    if (customRules !== undefined) {
      spans = filterWhitelist(spans, text, customRules);
    }
    if (propagation !== undefined) {
      const candidates = propagateWritings(text, spans, roleWords,
        regions === undefined ? propagation : { ...propagation, regions });
      spans = customRules !== undefined
        ? filterWhitelist([...spans, ...candidates], text, customRules)
        : [...spans, ...candidates];
    }
    // All semantic decisions are taken on the complete writing. Only
    // interactive hit geometry needs one frame per writable piece (ticket 43).
    // Splitting before propagation used to mark unrelated occurrences of a
    // partial surname or a legal suffix as the same entity.
    if (propagation?.keepConflicts) {
      spans = spans.flatMap(span => {
        const surface = text.slice(span.start, span.end);
        if (span.track === "keep" || !hasGap(surface)) return [span];
        return pieces(surface).map(({ start, end }, part) => ({
          ...span,
          start: span.start + start,
          end: span.start + end,
          frame: { offset: start, length: surface.length, part },
        }));
      });
    } else {
      spans.sort((a, b) => a.start - b.start);
    }
    return {
      spans,
      ner: ner.receipt,
      ...(ner.meta !== undefined ? { nerMeta: ner.meta } : {}),
    };
  };

  // 页码标识: 1-based page number from the declared seam offsets (seam s =
  // first character index after the break, so a span starting at s is on the
  // next page).
  const pageFor = (start: number, seams: readonly number[]): number =>
    1 + seams.filter((s) => s <= start).length;

  return {
    mode,
    mandatoryTerms: Object.freeze(customRules?.blacklist ?? []),
    async prepareNer(options) { await nerClient?.init(options?.shareCpu); },
    // Ticket 29: the review loop sees every same-writing occurrence (length
    // >= 2; keep conflicts become adjudication candidates). actionForDetection
    // itself is untouched — this is a new candidate class beside it.
    detectText: (text: string, options?: DetectTextOptions) => detect(text, { minWritingLength: 2, keepConflicts: true }, options?.regions, sharedLedger, options?.shareCpu),
    async scrubText(text: string, options?: ScrubTextOptions): Promise<ScrubResult> {
      const ledger = options?.ledger ?? sharedLedger ?? new CodeLedger();
      const seams = options?.pageSeams ?? pageSeams ?? [];
      const sortedSeams = [...seams].sort((a, b) => a - b);
      let inputs: RenderPlanSpan[];
      let nerReceipt: NerReceipt;
      let nerMeta: InferMeta | undefined;
      if (options?.plan !== undefined) {
        // Review-loop apply step: render exactly the reviewed plan. The
        // pipeline does not detect again — the human decided on these spans.
        inputs = options.plan.spans.map((span) => ({ ...span }));
        nerReceipt = options.plan.ner;
        nerMeta = options.plan.nerMeta;
      } else {
        // Ticket 29: the non-review scrub path propagates only writings of
        // length >= 3 (a two-character name must not propagate on the
        // unattended path where it could clip other names) and never
        // generates keep conflicts — there is no human to adjudicate them,
        // so the keep decision stands. Propagated spans keep the mask-first
        // contract (先遮再发，不给代号): they take the action a defaultMasked
        // span would take, never a code. actionForDetection is unchanged.
        const detection = await detect(text, { minWritingLength: 3, keepConflicts: false },
          options?.cell && text.length ? [{start: 0, end: text.length}] : undefined, ledger);
        inputs = detection.spans.map((span) => ({
          start: span.start,
          end: span.end,
          type: span.type,
          action: mode === "partial" && span.ruleId === "blacklist" ? "fullMask" :
            span.provenance === "writingPropagation"
            ? actionForDetection(mode, { provenance: "defaultMasked", track: span.track })
            : actionForDetection(mode, span),
          provenance: span.provenance,
          sourceSpans: span.sourceSpans,
          reviewRequired: span.reviewRequired,
          ...(span.ruleId !== undefined ? { ruleId: span.ruleId } : {}),
          ...(span.score !== undefined ? { score: span.score } : {}),
          ...(span.entropy !== undefined ? { entropy: span.entropy } : {}),
          ...(span.reason !== undefined ? { reason: span.reason } : {}),
          codeLabel: span.codeLabel,
          role: span.role,
        }));
        nerReceipt = detection.ner;
        nerMeta = detection.nerMeta;
      }

      const rendered = inputs.map((span) => {
        const action = span.action;
        const surface = text.slice(span.start, span.end);
        const frame = span.cellFrame;
        let writing = surface;
        if (frame) {
          const all = options?.cellSource ?? text, cells = frame.cells;
          if (!cells || !all || !Number.isSafeInteger(frame.part) || !cells[frame.part]) throw new Error("review_cell_frame_missing");
          const parts = cells.map(c => all.slice(c.start,c.end));
          if (parts[frame.part] !== surface || parts.some(p => !p || hasGap(p))) throw new Error("review_cell_frame_drift");
          writing = parts.join("\t");
        }
        const baseKey: SurfaceKey = { surface: writing, splitTag: null };
        if (action === "code") {
          // Role override: a name span governed by a role word is its own
          // unknown (split tag = role) and takes the role as code prefix.
          const role = span.role;
          const key: SurfaceKey =
            role !== null ? { surface: writing, splitTag: role } : baseKey;
          const prefix = role ?? span.codeLabel;
          const alloc = ledger.allocateFor(key, prefix, fileLabel, !frame?.part);
          const code = frame ? pieceCode(alloc.code, frame.part) : renderCode(surface, alloc.code);
          const out: RenderedSpan = {
            start: span.start, end: span.end, type: span.type, action, replacement: code,
          };
          return { span, action, out, code, reversible: true };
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
        if (!frame?.part) ledger.recordMask(baseKey, action, frame ? renderMask(action, span.type, writing) : replacement, fileLabel);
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
          sourceSpans: span.sourceSpans,
          reviewRequired: span.reviewRequired,
          reversible,
          ...(span.ruleId !== undefined ? { ruleId: span.ruleId } : {}),
          ...(span.score !== undefined ? { score: span.score } : {}),
          ...(span.entropy !== undefined ? { entropy: span.entropy } : {}),
          ...(span.reason !== undefined ? { reason: span.reason } : {}),
          ...(sortedSeams.length > 0 ? { page: pageFor(span.start, sortedSeams) } : {}),
          ...(code !== undefined ? { code } : {}),
        }),
      );

      const counts = { ...EMPTY_COUNTS };
      for (const span of receiptSpans) counts[span.action] += 1;

      const output = applyReplacements(
        text,
        rendered.map((r) => r.out),
      );
      const reviewedRanges = [...(options?.plan?.exemptions ?? []), ...receiptSpans.filter(span => span.action === "keep")];
      let delta = 0;
      const shifts = rendered.map(({out}) => delta += out.replacement.length - (out.end - out.start));
      const outputOffset = (offset: number) => {
        let lo = 0, hi = rendered.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (rendered[mid]!.out.end <= offset) lo = mid + 1;
          else hi = mid;
        }
        return offset + (shifts[lo - 1] ?? 0);
      };

      // Delivery check (ticket 7): independent pass over the sanitized output
      // — the receipt carries the report; the CLI blocks a blocked delivery.
      // Ticket 23: whitelist literals are the authored exemption, reported in
      // residuals.whitelistResidual instead of failing the privacy gate.
      const verify = verifyDelivery({
        inputText: text,
        outputText: output,
        spans: receiptSpans,
        ledger,
        reviewedRanges: reviewedRanges.map(range => ({ start: outputOffset(range.start), end: outputOffset(range.end) })),
        ...(customRules !== undefined ? { whitelist: customRules.whitelist, mandatoryTerms: customRules.blacklist } : {}),
      });
      if (semanticVerifierDir !== undefined) {
        try {
          semanticVerifier ??= import("./verify/semantic.ts").then(module => module.createSemanticVerifier(semanticVerifierDir));
          semanticVerifierInstance = await semanticVerifier;
          const semantic = await semanticVerifierInstance.scan(output);
          verify.semantic = { residualCount: semantic.residualCount, spans: semantic.spans, modelId: semantic.modelId, sourceSha256: semantic.sourceSha256 };
          verify.coverage.heterogeneousNerVerifier = semantic.available;
          verify.coverage.semanticVerifierQualified = semantic.qualified;
          verify.coverage.reasons = semantic.qualified ? [] : ["independent_semantic_verifier_unqualified"];
        } catch {
          verify.coverage.heterogeneousNerVerifier = false;
          verify.coverage.semanticVerifierQualified = false;
          verify.coverage.reasons = ["independent_semantic_verifier_failed"];
        }
      }

      return {
        text: output,
        receipt: {
          schemaVersion: "sanitization-report-v1",
          creator: creatorTag(),
          ...(ledger.matterId.length > 0 ? { matterId: ledger.matterId } : {}),
          mode,
          ner: nerReceipt,
          ledger: { ...ledger.stats(), scope: sharedLedger !== null ? "shared" : "run" },
          ...(nerMeta !== undefined ? { nerMeta } : {}),
          spans: receiptSpans,
          counts,
          verify,
          outputSha256: createHash("sha256").update(output, "utf8").digest("hex"),
          ...(sortedSeams.length > 0
            ? { pageMap: { seams: [...sortedSeams], pages: sortedSeams.length + 1 } }
            : {}),
        },
        ledger,
      };
    },
    async dispose(): Promise<void> {
      try { if (nerClient !== null) await nerClient.dispose(); }
      finally { if (semanticVerifierInstance !== null) await semanticVerifierInstance.dispose(); }
    },
  };
}
