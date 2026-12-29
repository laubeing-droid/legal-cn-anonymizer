// Delivery check (aggregated ledger row D2): the independent verification pass
// over the SANITIZED deliverable — the detection pass never grades itself.
// Three gates, mapped from our own verify-service lineage:
//   privacy    — residue scan: a fresh deterministic-rule pass over the output
//                (a keep-track hit is a fact that stays by field-universe
//                disposition, everything else is a leak) plus a ledger-surface
//                scan (every replace/mask-track writing must be absent).
//   integrity  — the output is exactly the receipt's deterministic re-render
//                (writeback drift detection: byte-identical, so nothing was
//                dropped, reordered or spuriously inserted).
//   utility    — money and legal-event-date multisets are conserved between
//                input and output (facts are never silently altered).
//
// The receipt carries the report verbatim; a blocked delivery must not be
// sent. Honest coverage note: the heterogeneous cross-encoder verifier of the
// old pipeline is not installed in this engine yet — the privacy gate rests on
// the independent rule rescan + ledger surface scan, and the coverage field
// says so instead of claiming full-spectrum verification.

import { verificationKey, residualPositions } from "./literals.ts";
import { loadCanon } from "../rules/canon.ts";
import { scanCanon } from "../rules/engine.ts";
import { renderMask } from "../writeback/text.ts";
import type { Action } from "../modes.ts";
import type { CodeLedger } from "../ledger/ledger.ts";

export type GateResult = "pass" | "fail";

export interface VerifyResiduals {
  /** Fresh-rule-pass hits on the output that are not keep-track facts. */
  ruleResidual: number;
  /** Ledger-known replace/mask-track writings still present in the output. */
  ledgerSurfaceResidual: number;
  /** Rule-pass hits that are exactly whitelist literals (ticket 23): the
   *  authored exemption — visible here, excluded from the leak count. */
  whitelistResidual: number;
  /** Ticket 29 校验候选: output-text offsets of ledger-known writings the
   *  reviewed decisions do not cover — the export-time re-propagation
   *  candidates (positions only, never surfaces). */
  ledgerSurfaceResidualSpans: { start: number; end: number }[];
  /** The output is not the receipt's deterministic re-render. */
  renderDrift: boolean;
  /** Money-amount occurrences added, missing or altered in the output. */
  moneyInvariantFailures: number;
  /** Legal-date occurrences added, missing or altered in the output. */
  legalDateInvariantFailures: number;
}

export interface VerifyCoverage {
  /** The output was re-scanned with the deterministic rule layer. */
  independentRuleRescan: boolean;
  /** A second model family re-scanned the output (false in engine v1). */
  heterogeneousNerVerifier: boolean;
  /** Separate from availability: independent quality evaluation must pass. */
  semanticVerifierQualified?: boolean;
  /** Named limitations — never a silent full-coverage claim. */
  reasons: string[];
}

export interface VerifyReport {
  semantic?: { residualCount: number; spans: readonly { start: number; end: number; type: string; score: number }[]; modelId: string; sourceSha256: string };
  status: "pass" | "blocked";
  gates: { privacy: GateResult; integrity: GateResult; utility: GateResult };
  residuals: VerifyResiduals;
  coverage: VerifyCoverage;
}

// Verification-span shape: what the receipt spans expose to this pass
// (offsets + action + derivation inputs; never the original surface).
export interface VerifySpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  code?: string;
}

import { verifyUtilityConservation } from "./facts.ts";
export { verifyUtilityConservation };


// The receipt's deterministic re-render: derive every replacement from the
// input + the receipt (code -> span code, keep -> original surface, mask ->
// the pure mask function) and compare byte-for-byte with the deliverable.
function expectedOutput(inputText: string, spans: readonly VerifySpan[]): string {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const span of sorted) {
    if (span.start < cursor) throw new Error(`verify_overlap_span_at_${span.start}`);
    const surface = inputText.slice(span.start, span.end);
    const replacement =
      span.action === "code"
        ? span.code
        : span.action === "keep"
          ? surface
          : renderMask(span.action, span.type, surface);
    if (replacement === undefined) throw new Error(`verify_missing_code_at_${span.start}`);
    out += inputText.slice(cursor, span.start) + replacement;
    cursor = span.end;
  }
  return out + inputText.slice(cursor);
}

// The privacy-gate residual core (ticket 11): a fresh deterministic-rule pass
// plus a ledger-surface scan over a delivered text. Shared by the delivery
// check and the MD export residual check — one whitelist semantic, two gates.
// extraMaskRenderings (ticket 21): mask renderings a job expects but has not
// booked yet (a reviewed submission arrives before any render pass) — the
// same fragment semantic as the ledger's own mask records.
// whitelist (ticket 23, ledger A13): a rule-rescan hit whose surface is
// EXACTLY a whitelist literal is the user's authored exemption — it is not a
// leak, but it is counted in whitelistResidual so the receipt shows it (never
// a silent pass-through).
export function scanSurfaceResiduals(
  outputText: string,
  ledger: CodeLedger,
  extraMaskRenderings: readonly string[] = [],
  whitelist: ReadonlySet<string> = new Set(),
  reviewedRanges: readonly { start: number; end: number }[] = [],
): { ruleResidual: number; ledgerSurfaceResidual: number; whitelistResidual: number; ledgerSurfaceResidualSpans: { start: number; end: number }[] } {
  let ruleResidual = 0;
  let whitelistResidual = 0;
  const maskedRenderings: string[] = [];
  if (ledger.stats().maskRecords > 0) for (const record of ledger.recordsView()) {
    if (record.track === "mask") maskedRenderings.push(record.masked);
  }
  // Only star-carrying renderings may enter the exemption (an empty erase
  // rendering would exempt everything by substring match).
  maskedRenderings.push(...extraMaskRenderings.filter((masked) => masked.length > 0 && masked.includes("*")));
  const canon = loadCanon();
  // 票45: a rule value ends at a line break ("\n"). A legacy .doc carries its
  // line and page breaks as "\r", "\x0b", "\x0c", so the same rescan read one
  // value across lines — past the alias that replaced it, into the next field.
  // Read them as the line breaks they are: one character for one character,
  // so every offset below is unchanged.
  const scanText = outputText.replace(/[\r\x0b\x0c]/g, "\n");
  // 票45: a stable code is program-made (<label or role><letter>), so a rule
  // hit inside one matches the code's own label, not document content. A
  // renamed display is author-chosen text and keeps the whole-alias rule only.
  const stableAliasRanges: { start: number; end: number }[] = [];
  for (const match of scanText.matchAll(/<[^<>\r\n]+>(?:〔[1-9][0-9]*〕)?/g)) {
    if (ledger.isStableCode(match[0])) stableAliasRanges.push({ start: match.index!, end: match.index! + match[0].length });
  }
  for (const hit of scanCanon(scanText, canon)) {
    const category = canon.categories.get(hit.type);
    if (category?.track === "keep") continue; // a fact that stays, by disposition
    const hitSurface = scanText.slice(hit.start, hit.end);
    if (reviewedRanges.some(range => hit.start >= range.start && hit.end <= range.end)) {
      whitelistResidual += 1;
      continue;
    }
    if (ledger.isKept(hitSurface)) continue; // booked keep
    // A label can match a whole generated alias as its value. Exempt only a
    // booked, bounded alias with no sensitive hit of its own, never a substring.
    if (/^<[^<>\r\n]+>$/.test(hitSurface) && ledger.bwd(hitSurface) !== null &&
        scanCanon(hitSurface, canon, { retainOverlaps: true }).every(nested => canon.categories.get(nested.type)?.track === "keep")) continue;
    // 票45: the hit lies inside a stable code — it matched the code's label.
    if (stableAliasRanges.some(range => hit.start >= range.start && hit.end <= range.end)) continue;
    // The partial mask style keeps head/tail fragments BY DESIGN (台账-named
    // 138****5678 style): a hit that is a substring of a mask rendering this
    // very run produced is a mask fragment, not a leak. A full surface can
    // never be a substring of its own starred mask, so real leaks still fire.
    if (maskedRenderings.some((masked) => masked.includes(hitSurface))) continue;
    if (whitelist.has(hitSurface)) {
      // Authored exemption — reported, never silently dropped.
      whitelistResidual += 1;
      continue;
    }
    ruleResidual += 1;
  }

  // ledger-known replace/mask-track writings must be absent. Ticket 29: the
  // uncovered occurrences are collected as positions (校验候选 — the
  // export-time re-propagation the ruling asks for); they ride the report
  // for the named-detail channel, the gate math above is unchanged.
  const ledgerSurfaceResidualSpans = residualPositions(outputText,
    flat => ledger.protectedKeysIn(flat),
    (start, end) => reviewedRanges.some(range => start >= range.start && end <= range.end)
      || whitelist.has(outputText.slice(start, end)),
  );
  const ledgerSurfaceResidual = ledgerSurfaceResidualSpans.length;
  return { ruleResidual, ledgerSurfaceResidual, whitelistResidual, ledgerSurfaceResidualSpans };
}

export function verifyDelivery(input: {
  inputText: string;
  outputText: string;
  spans: readonly VerifySpan[];
  ledger: CodeLedger;
  /** Whitelist literals (ticket 23): exact-surface rule hits stay out of the
   *  leak count and are reported in residuals.whitelistResidual instead. */
  whitelist?: ReadonlySet<string>;
  /** The user's explicit instructions, even when the ledger has no entries yet. */
  mandatoryTerms?: readonly string[];
  reviewedRanges?: readonly { start: number; end: number }[];
}): VerifyReport {
  const { inputText, outputText, spans, ledger } = input;

  // privacy gate — independent pass over the delivered text (the scan is
  // stateless, so the compile-memoized canon is safe to reuse; independence
  // lies in the re-scan of the delivered text, not in recompilation).
  let { ruleResidual, ledgerSurfaceResidual, whitelistResidual, ledgerSurfaceResidualSpans } = scanSurfaceResiduals(
    outputText,
    ledger,
    [],
    input.whitelist,
    input.reviewedRanges,
  );

  if (input.mandatoryTerms?.length) {
    const remaining = residualPositions(outputText, () => input.mandatoryTerms!.map(verificationKey),
      (start, end) => input.reviewedRanges?.some(r => start >= r.start && end <= r.end) ?? false);
    const known = new Set(ledgerSurfaceResidualSpans.map(r => r.start + ":" + r.end));
    for (const range of remaining) {
      if (!known.has(range.start + ":" + range.end)) {
        ledgerSurfaceResidualSpans.push(range);
        ledgerSurfaceResidual++;
      }
    }
  }
  // Ticket 29 (R13): birth-date dispositions the receipt declares (a masked
  // or coded birth_date span — the conflict-resolved bare ones included) are
  // excluded from the input legal-date multiset. Everything else — a legal
  // event date masked WITHOUT a birth_date receipt, above all — still fails
  // the utility gate exactly as before.
  const declaredBirthDateRanges = spans
    .filter(span => span.type === "birth_date" && span.action !== "keep")
    .map(span => ({ start: span.start, end: span.end }));

  // integrity gate — byte-identical deterministic re-render.
  let renderDrift = false;
  try {
    renderDrift = expectedOutput(inputText, spans) !== outputText;
  } catch {
    renderDrift = true; // overlapping/underspecified receipt = drift by definition
  }

  // utility gate — money and legal-date multisets conserved.
  const { utility, moneyInvariantFailures, legalDateInvariantFailures } = verifyUtilityConservation(inputText, outputText, declaredBirthDateRanges);

  const privacy: GateResult =
    ruleResidual === 0 && ledgerSurfaceResidual === 0 ? "pass" : "fail";
  const integrity: GateResult = renderDrift ? "fail" : "pass";

  return {
    status: privacy === "fail" || integrity === "fail" || utility === "fail" ? "blocked" : "pass",
    gates: { privacy, integrity, utility },
    residuals: {
      ruleResidual,
      ledgerSurfaceResidual,
      whitelistResidual,
      ledgerSurfaceResidualSpans,
      renderDrift,
      moneyInvariantFailures,
      legalDateInvariantFailures,
    },
    coverage: {
      independentRuleRescan: true,
      heterogeneousNerVerifier: false,
      reasons: [
        "heterogeneous_ner_verifier_not_installed: the cross-encoder verifier is a later-ticket asset; the privacy gate rests on the independent rule rescan + ledger surface scan",
      ],
    },
  };
}
