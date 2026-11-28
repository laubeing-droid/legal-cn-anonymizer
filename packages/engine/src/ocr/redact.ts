// Image OCR redaction compose (ticket 16, ledger A8 "图片 OCR+涂盖"): OCR the
// image → apply project corrections + deterministic evidence-chain corrections
// → the engine detects PII on the corrected OCR text → spans map back to
// pixel geometry (span 对齐) → the ticket-9 pixel mask burns the boxes.
//
// Two honest planes in the receipt:
//   text plane — the engine's sanitization-report-v1 over the corrected OCR
//   text (replace-track codes are ledger-restorable there);
//   pixel plane — the painted boxes are irreversible at type level (same
//   declaration as the image writeback), recorded per span with geometry.
//
// Vault side (repo rule 2/§5.6): the full correction chain (with before/after
// surfaces) and the project correction store live under the caller-provided
// matter directory — same boundary as the ledger; the receipt carries only
// the stripped chain view (no original surfaces).

import { createHash } from "node:crypto";
import { scrubImageBuffer, type ImageMaskBox } from "../writeback/image.ts";
import type { Engine, ScrubReceipt } from "../engine.ts";
import type { Action } from "../modes.ts";
import type { CodeLedger } from "../ledger/ledger.ts";
import { ocrSpanBoxes, type OcrImageResult, type OcrOptions, type OcrSession } from "./pipeline.ts";
import type { PixelBox } from "./det.ts";
import {
  applyProjectCorrections,
  autoCorrect,
  emptyCorrectionChain,
  ProjectCorrectionStore,
  saveCorrectionChain,
  stripCorrectionSurfaces,
  type OcrCorrectionEntry,
  type StrippedCorrectionEntry,
} from "./correction.ts";

export interface OcrRedactOptions {
  /** Vault-side matter dir: project correction store + correction chain. */
  matterDir?: string;
  /** Mask color (ticket-9 口径). Default black. */
  color?: string;
  /** Correction lexicon override (deterministic lexicon pass). */
  lexicon?: readonly string[];
  /** OCR stage options (cls toggle, det tuning). */
  ocr?: OcrOptions;
  /** Shared project ledger (cross-file consistency, ticket-10 seam). */
  ledger?: CodeLedger;
}

export interface OcrRedactSpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  provenance: ScrubReceipt["spans"][number]["provenance"];
  /** Pixel-plane declaration: burned into pixels, no restore channel. */
  reversible: false;
  boxes: PixelBox[];
  code?: string;
}

export interface OcrRedactReceipt {
  schemaVersion: "ocr-redaction-receipt-v1";
  mode: string;
  ocr: {
    width: number;
    height: number;
    lineCount: number;
    /** Mean recognition score over lines (0 when no text found). */
    meanLineScore: number;
    angleFlippedCount: number;
    timings: { detMs: number; clsMs: number; recMs: number };
    modelOrigin: "master";
  };
  /** Receipt-safe chain view — surfaces live only in the vault chain. */
  corrections: StrippedCorrectionEntry[];
  counts: {
    correctionsApplied: number;
    correctionsCandidateOnly: number;
    projectRulesApplied: number;
    spansMasked: number;
    spansKept: number;
    pixelsMasked: number;
  };
  /** The engine's text-plane report over the corrected OCR text. */
  engineReceipt: ScrubReceipt;
  /** SHA256 of the masked image output. */
  outputSha256: string;
}

export interface OcrRedactResult {
  image: Uint8Array;
  /** Corrected OCR text (the text plane the engine saw). */
  text: string;
  receipt: OcrRedactReceipt;
}

/** Full chain for one image: OCR → project sync → evidence-chain corrections
 *  → engine scrub → pixel masks. */
export async function scrubImageOcr(
  engine: Engine,
  session: OcrSession,
  input: Uint8Array,
  options: OcrRedactOptions = {},
): Promise<OcrRedactResult> {
  const ocr = await session.ocrImage(input, options.ocr);
  const lines = { lines: ocr.lines, lineStarts: ocr.lineStarts };
  const entries: OcrCorrectionEntry[] = [];

  // Project sync first (stored rules from earlier runs — 全项目同步).
  let projectRulesApplied = 0;
  let text = ocr.text;
  if (options.matterDir !== undefined) {
    const store = ProjectCorrectionStore.load(options.matterDir);
    if (store.rules().length > 0) {
      const applied = applyProjectCorrections({ text, ...lines }, emptyCorrectionChain(), store.rules());
      text = applied.text;
      entries.push(...applied.chain.entries);
      projectRulesApplied = applied.chain.entries.length;
    }
  }

  // Deterministic evidence-chain passes (confusables → repeat digits → lexicon).
  const auto = autoCorrect({ text, ...lines }, options.lexicon);
  text = auto.text;
  entries.push(...auto.chain.entries);

  // Document-level sequence ids for the whole chain.
  const chain = emptyCorrectionChain();
  for (const entry of entries) {
    entry.id = chain.nextId++;
    chain.entries.push(entry);
  }

  // Engine scrub over the corrected text (text plane, full receipt machinery).
  const scrub = await engine.scrubText(text, options.ledger ? { ledger: options.ledger } : undefined);

  // Pixel plane: map every non-keep span back to boxes and burn them.
  const boxes: ImageMaskBox[] = [];
  const redactSpans: OcrRedactSpan[] = [];
  for (const span of scrub.receipt.spans) {
    if (span.action === "keep") continue;
    const spanBoxList = ocrSpanBoxes(ocr, span.start, span.end);
    if (spanBoxList.length === 0) continue;
    for (const box of spanBoxList) {
      boxes.push({
        x: box.x0,
        y: box.y0,
        width: box.x1 - box.x0,
        height: box.y1 - box.y0,
        shape: "rect",
      });
    }
    redactSpans.push({
      start: span.start,
      end: span.end,
      type: span.type,
      action: span.action,
      provenance: span.provenance,
      reversible: false,
      boxes: spanBoxList,
      ...(span.code !== undefined ? { code: span.code } : {}),
    });
  }
  const writeback =
    boxes.length > 0
      ? await scrubImageBuffer(input, boxes, { color: options.color })
      : { image: input, writeback: null };

  // Vault-side chain persistence (full surfaces, inside the boundary).
  if (options.matterDir !== undefined) {
    saveCorrectionChain(options.matterDir, chain);
  }

  const meanLineScore =
    ocr.lines.length > 0
      ? ocr.lines.reduce((sum, line) => sum + line.score, 0) / ocr.lines.length
      : 0;
  const corrections = chain.entries.map(stripCorrectionSurfaces);

  return {
    image: writeback.image,
    text,
    receipt: {
      schemaVersion: "ocr-redaction-receipt-v1",
      mode: scrub.receipt.mode,
      ocr: {
        width: ocr.width,
        height: ocr.height,
        lineCount: ocr.lines.length,
        meanLineScore,
        angleFlippedCount: ocr.lines.filter((l) => l.angleFlipped).length,
        timings: ocr.timings,
        modelOrigin: session.modelOrigin,
      },
      corrections,
      counts: {
        correctionsApplied: corrections.filter((c) => c.applied).length,
        correctionsCandidateOnly: corrections.filter((c) => !c.applied).length,
        projectRulesApplied,
        spansMasked: redactSpans.length,
        spansKept: scrub.receipt.spans.filter((s) => s.action === "keep").length,
        pixelsMasked: writeback.writeback?.maskedPixels ?? 0,
      },
      engineReceipt: scrub.receipt,
      outputSha256: createHash("sha256").update(writeback.image).digest("hex"),
    },
  };
}
