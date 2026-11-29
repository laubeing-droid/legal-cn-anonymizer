// MCP image entry (ticket F15, owner ruling 59 = the MCP face takes images):
// pii_scrub_image — image in (base64 or a vault workspace content-hash
// handle) → the perception full chain (OCR text plane + the seal / face /
// barcode pixel passes) → pixel masks → sanitized image out + receipt.
//
// Privacy discipline (absorbed wholesale from the ticket-21 face):
//   - the AI-side response carries counts, hashes, handles, modes — never
//     surfaces, never geometry, never vault paths;
//   - the full per-pass receipts (geometry + codes; surfaces never) live as
//     vault-side artifacts under the matter record, inside the boundary;
//   - pixel-plane masks are irreversible at type level (ticket-9
//     declaration); the OCR text plane books its codes into the matter
//     ledger (cross-file consistency seam) while the pixels are burned;
//   - docx/pdf binary face stays on the CLI/DSH path — this entry accepts
//     images only (jpg/png, ticket-9 scope) and says so in every receipt.
//
// Pass gating follows the canon switch matrix (ticket F2: 感知件在场才默认
// 开) — a pixel pass runs exactly when its perception category is enabled at
// load; an absent component is reported in the receipt as a named skip,
// never silently folded into a zero count. The OCR text plane is the text
// channel itself (not a canon category): an unavailable OCR model fails the
// whole call NAMED (fail closed — the model_unavailable discipline from
// ticket F11; silently skipping the text plane would leak PII with a green
// receipt).
//
// Stage chaining reuses the per-channel composes verbatim (tickets 16/17/
// 19/20); dimensions never change between stages, so box geometry stays
// valid across the chain, and a pass that masks nothing passes its input
// through byte-identically (no re-encode). JPEG inputs re-encode once per
// masking stage (quality 85, declared per pass in the vault-side receipts);
// PNG is lossless end to end.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { FaceSession } from "../face/yunet.ts";
import { scrubImageFaces } from "../face/redact.ts";
import { OcrSession } from "../ocr/pipeline.ts";
import { scrubImageOcr } from "../ocr/redact.ts";
import { SealSession } from "../seal/detect.ts";
import { scrubImageSeals } from "../seal/redact.ts";
import { scrubImageBarcodes } from "../barcode/redact.ts";
import { loadCanon } from "../rules/canon.ts";
import type { Mode } from "../modes.ts";
import type { CodeLedger } from "../ledger/ledger.ts";
import type { Engine } from "../engine.ts";
import { McpToolError } from "./jobs.ts";

/** The seal compose's three modes; the MCP entry burns the whole seal
 *  (seal_erasure — 签章归遮) and takes no mode argument. */
const SEAL_ENTRY_MODE = "seal_erasure" as const;

/** Compose errors follow the `code:detail` naming convention (image_bad_box,
 *  *_model_unavailable, …); surface them as the named tool errors they are,
 *  never as internal_error. */
export function imageToolError(error: unknown): McpToolError {
  if (error instanceof McpToolError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const match = /^([a-z][a-z0-9_]*):(\S.*)$/.exec(message);
  if (match !== null) return new McpToolError(match[1]!, match[2]!);
  return new McpToolError("internal_error", message);
}

// ── perception session pool (one per MCP core, disposed at close) ───────────

/** Resolved sessions for one scrub call. A null pixel session = its canon
 *  category is disabled (perception component absent) — reported, never a
 *  silent fold. */
export interface ResolvedPerception {
  ocr: OcrSession;
  face: FaceSession | null;
  seal: SealSession | null;
}

export class PerceptionPool {
  #ocr: Promise<OcrSession> | null = null;
  #face: Promise<FaceSession | null> | null = null;
  #seal: Promise<SealSession | null> | null = null;

  /** The OCR text plane is required for every image scrub — creation is
   *  single-flight; a failure is named and retryable (the slot resets). */
  ocrSession(): Promise<OcrSession> {
    this.#ocr ??= OcrSession.create().catch((error: unknown) => {
      this.#ocr = null;
      throw imageToolError(error);
    });
    return this.#ocr;
  }

  /** Canon-gated (face_detect enabled at load = YuNet present). */
  faceSession(): Promise<FaceSession | null> {
    this.#face ??= (async () => {
      const category = loadCanon().categories.get("face_detect");
      if (category === undefined || !category.enabled) return null;
      return FaceSession.create().catch((error: unknown) => {
        this.#face = null;
        throw imageToolError(error);
      });
    })();
    return this.#face;
  }

  /** Canon-gated (seal enabled at load = detector present). */
  sealSession(): Promise<SealSession | null> {
    this.#seal ??= (async () => {
      const category = loadCanon().categories.get("seal");
      if (category === undefined || !category.enabled) return null;
      return SealSession.create().catch((error: unknown) => {
        this.#seal = null;
        throw imageToolError(error);
      });
    })();
    return this.#seal;
  }

  async acquire(): Promise<ResolvedPerception> {
    const [ocr, face, seal] = await Promise.all([this.ocrSession(), this.faceSession(), this.sealSession()]);
    return { ocr, face, seal };
  }

  /** Whether the qr_code canon category is enabled (zxing reader present). */
  static barcodeEnabled(): boolean {
    const category = loadCanon().categories.get("qr_code");
    return category !== undefined && category.enabled;
  }

  /** Dispose every resolved session (best-effort — close must not throw). */
  async release(): Promise<void> {
    const settled = await Promise.allSettled([this.#ocr, this.#face, this.#seal]);
    this.#ocr = this.#face = this.#seal = null;
    await Promise.allSettled(
      settled.map((result) => {
        if (result.status !== "fulfilled" || result.value === null) return Promise.resolve();
        const session = result.value as { dispose(): Promise<void> };
        return session.dispose();
      }),
    );
  }
}

// ── the chain ───────────────────────────────────────────────────────────────

export interface ImageChainOptions {
  mode: Mode;
  ledger: CodeLedger;
  /** The text plane rides the caller's engine (rules + NER per core wiring). */
  engine: Engine;
  /** Vault-side matter dir: project correction store + correction chain. */
  matterDir: string;
  /** Pool-resolved sessions (face/seal null = canon category disabled). */
  perception: Promise<ResolvedPerception>;
  /** Canon qr_code gate, resolved by the caller (PerceptionPool.barcodeEnabled). */
  barcodeEnabled: Promise<boolean>;
  color?: string;
}

export interface ImagePassReport {
  available: boolean;
  skipped?: "perception_absent";
  counts: Record<string, number>;
  /** OCR only: masked span categories (categories are allowed AI context). */
  countsByCategory?: Record<string, number>;
}

export interface ImageChainOutcome {
  image: Uint8Array;
  inputSha256: string;
  outputSha256: string;
  format: "jpeg" | "png";
  /** AI-safe per-pass reports (counts only — no geometry, no codes). */
  passes: {
    ocr: ImagePassReport;
    face: ImagePassReport;
    seal: ImagePassReport;
    barcode: ImagePassReport;
  };
  maskedPixelsTotal: number;
  /** Full per-pass receipts (geometry + codes; surfaces never) — vault-side
   *  artifact, never a response payload. */
  fullReceipt: Record<string, unknown>;
}

function byCategoryOf(spans: ReadonlyArray<{ type: string }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const span of spans) counts[span.type] = (counts[span.type] ?? 0) + 1;
  return counts;
}

const absent = (): ImagePassReport => ({ available: false, skipped: "perception_absent", counts: {} });

/** The full perception chain over one image (ticket F15). Every pass runs
 *  the tested per-channel compose; the chain hands each pass the previous
 *  pass's output (dimensions invariant; empty passes are byte passthrough). */
export async function scrubImageChain(input: Uint8Array, options: ImageChainOptions): Promise<ImageChainOutcome> {
  const perception = await options.perception;
  const inputSha256 = createHash("sha256").update(input).digest("hex");

  let image = input;
  const fullReceipt: Record<string, unknown> = { schemaVersion: "pii-scrub-image-receipt-v1" };
  let maskedPixelsTotal = 0;

  // 1. OCR text plane: OCR → corrections → engine scrub → span-to-pixel
  //    masks. Codes book into the matter ledger; pixels burn irreversibly.
  const ocrResult = await scrubImageOcr(options.engine, perception.ocr, input, {
    matterDir: options.matterDir,
    ...(options.color !== undefined ? { color: options.color } : {}),
  });
  image = ocrResult.image;
  const ocrCounts = ocrResult.receipt.counts;
  fullReceipt.ocr = ocrResult.receipt;
  maskedPixelsTotal += ocrCounts.pixelsMasked;
  const ocrPass: ImagePassReport = {
    available: true,
    counts: {
      lineCount: ocrResult.receipt.ocr.lineCount,
      spansMasked: ocrCounts.spansMasked,
      spansKept: ocrCounts.spansKept,
      correctionsApplied: ocrCounts.correctionsApplied,
      projectRulesApplied: ocrCounts.projectRulesApplied,
      pixelsMasked: ocrCounts.pixelsMasked,
    },
    countsByCategory: byCategoryOf(ocrResult.receipt.engineReceipt.spans),
  };

  // 2. Face pixel pass (canon-gated: face_detect enabled = YuNet present).
  const facePass: ImagePassReport =
    perception.face === null
      ? absent()
      : await (async () => {
          const result = await scrubImageFaces(
            perception.face!,
            image,
            options.color !== undefined ? { color: options.color } : {},
          );
          image = result.image;
          fullReceipt.face = result.receipt;
          maskedPixelsTotal += result.receipt.counts.pixelsMasked;
          return { available: true, counts: { ...result.receipt.counts } };
        })();

  // 3. Seal pixel pass (canon-gated: seal enabled = detector present);
  //    整章擦除 (seal_erasure) per 签章归遮.
  const sealPass: ImagePassReport =
    perception.seal === null
      ? absent()
      : await (async () => {
          const result = await scrubImageSeals(
            perception.seal!,
            null,
            image,
            {
              mode: SEAL_ENTRY_MODE,
              ...(options.color !== undefined ? { color: options.color } : {}),
            },
          );
          image = result.image;
          fullReceipt.seal = result.receipt;
          maskedPixelsTotal += result.receipt.counts.pixelsMasked;
          return {
            available: true,
            counts: {
              regionsDetected: result.receipt.counts.regionsDetected,
              groups: result.receipt.counts.groups,
              spansMasked: result.receipt.counts.spansMasked,
              pixelsMasked: result.receipt.counts.pixelsMasked,
            },
          };
        })();

  // 4. Barcode pixel pass (canon-gated: qr_code enabled = zxing reader
  //    present); the kill is measured, not assumed (ticket-20 convention).
  const barcodePass: ImagePassReport = !(await options.barcodeEnabled)
    ? absent()
    : await (async () => {
        const result = await scrubImageBarcodes(image, options.color !== undefined ? { color: options.color } : {});
        image = result.image;
        fullReceipt.barcode = result.receipt;
        maskedPixelsTotal += result.receipt.counts.pixelsMasked;
        return { available: true, counts: { ...result.receipt.counts } };
      })();

  const outputSha256 = createHash("sha256").update(image).digest("hex");
  fullReceipt.chain = {
    inputSha256,
    outputSha256,
    maskedPixelsTotal,
    sealMode: SEAL_ENTRY_MODE,
    passes: {
      ocr: ocrPass.available,
      face: facePass.available,
      seal: sealPass.available,
      barcode: barcodePass.available,
    },
  };

  const meta = await sharp(image).metadata();
  const format: "jpeg" | "png" = meta.format === "jpeg" ? "jpeg" : "png";

  return {
    image,
    inputSha256,
    outputSha256,
    format,
    passes: { ocr: ocrPass, face: facePass, seal: sealPass, barcode: barcodePass },
    maskedPixelsTotal,
    fullReceipt,
  };
}

/** Park the chain's vault-side artifacts under the matter record (inside the
 *  boundary): the sanitized image and the full receipt (geometry + codes).
 *  Content-hash naming — re-scrubbing the same image rewrites the same
 *  artifacts deterministically. Returns vault-relative paths (never a
 *  response payload; the local human retrieves through the matter record). */
export function writeImageArtifacts(
  vaultRoot: string,
  matterId: string,
  handle: string,
  outcome: ImageChainOutcome,
): { sanitizedRelative: string; receiptRelative: string } {
  const dir = join(vaultRoot, "matters", matterId, "images");
  mkdirSync(dir, { recursive: true });
  const sanitizedRelative = `matters/${matterId}/images/${handle}.sanitized.${outcome.format === "jpeg" ? "jpg" : "png"}`;
  const receiptRelative = `matters/${matterId}/images/${handle}.scrub-image.receipt.json`;
  writeFileSync(join(vaultRoot, ...sanitizedRelative.split("/")), outcome.image);
  writeFileSync(
    join(vaultRoot, ...receiptRelative.split("/")),
    `${JSON.stringify(outcome.fullReceipt, null, 2)}\n`,
    "utf8",
  );
  return { sanitizedRelative, receiptRelative };
}
