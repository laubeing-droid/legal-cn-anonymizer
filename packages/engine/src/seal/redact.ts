// Seal redaction compose (ticket 19, ledger A6 "视觉：印章"): the detected
// seal regions feed the three-mode seal processing — the seal_{erasure,ocr,
// text} mechanism slot transcribed as behavior, no vendor code:
//   seal_erasure 整章擦除 — the whole seal region (decoded polygon, filled)
//                          is burned into the pixels;
//   seal_ocr    仅章内文字 — OCR runs inside the seal crop and only the
//                          recognized text lines are masked (ring/stars
//                          survive);
//   seal_text   取字      — the in-seal text is extracted and handed to the
//                          engine (entities enter the ledger plane); only the
//                          detected entity spans are masked in pixels.
//
// Pixel-plane declaration for all three modes: burned into pixels, no
// restore channel (总纲 §9: 签章归遮; same type-level irreversibility as the
// face/signature/image compose). The seal switch stays caller-side — this
// compose runs only when the caller enables seal redaction and picks a mode.
//
// Vault boundary: seal_text passes the extracted text through the engine's
// scrub plane; original seal-text surfaces live only inside the caller's
// engine/ledger session, never in this receipt (codes and actions only).

import { createHash } from "node:crypto";
import sharp from "sharp";
import { scrubImageBuffer, type ImageMaskBox } from "../writeback/image.ts";
import type { Engine, ScrubReceipt } from "../engine.ts";
import type { Action } from "../modes.ts";
import type { CodeLedger } from "../ledger/ledger.ts";
import { fillPolygonMask, SEAL_DETECT_DEFAULTS, type Point, type SealDetectOptions, type SealSession } from "./detect.ts";
import { ocrSpanBoxes, type OcrOptions, type OcrSession } from "../ocr/pipeline.ts";
import type { PixelBox } from "../ocr/det.ts";

export type SealRedactMode = "seal_erasure" | "seal_ocr" | "seal_text";

export const SEAL_REDACT_MODES: readonly SealRedactMode[] = [
  "seal_erasure",
  "seal_ocr",
  "seal_text",
];

export interface SealRedactOptions {
  mode: SealRedactMode;
  /** Mask color "#RRGGBB" (ticket-9 口径). Default black. */
  color?: string;
  /** Detection stage options (DB-poly thresholds; upstream model 口径). */
  detect?: Partial<SealDetectOptions>;
  /** OCR stage options for the in-seal recognition (seal_ocr/seal_text). */
  ocr?: OcrOptions;
  /** Engine for the text plane (seal_text mode; required there). */
  engine?: Engine;
  /** Shared project ledger (cross-file consistency seam). */
  ledger?: CodeLedger;
}

export interface SealRedactRegionSpan {
  kind: "region";
  polygon: Point[];
  bbox: { x0: number; y0: number; x1: number; y1: number };
  score: number;
  unclipDelta: number;
  reversible: false;
}

export interface SealRedactLineSpan {
  kind: "ocr-line";
  text: string;
  score: number;
  boxes: PixelBox[];
  reversible: false;
}

export interface SealRedactEntitySpan {
  kind: "entity";
  start: number;
  end: number;
  type: string;
  action: Action;
  provenance: ScrubReceipt["spans"][number]["provenance"];
  boxes: PixelBox[];
  code?: string;
  reversible: false;
}

export type SealRedactSpan = SealRedactRegionSpan | SealRedactLineSpan | SealRedactEntitySpan;

export interface SealRedactReceipt {
  schemaVersion: "seal-redaction-receipt-v1";
  mode: SealRedactMode;
  modelOrigin: SealSession["modelOrigin"];
  detect: {
    width: number;
    height: number;
    thresh: number;
    boxThresh: number;
    unclipRatio: number;
    limitSideLen: number;
  };
  counts: {
    regionsDetected: number;
    groups: number;
    linesRecognized: number;
    entitiesMasked: number;
    spansMasked: number;
    pixelsMasked: number;
  };
  spans: SealRedactSpan[];
  /** seal_ocr/seal_text: the text recognized inside the seals (line-per-row
   *  join). seal_erasure: null (no text plane was read). */
  text: string | null;
  /** seal_text only: one engine text-plane report per seal group (the
   *  receipt-safe scrub plane over each group's extracted text). */
  engineReceipts: ScrubReceipt[];
  /** Output container format; erasure re-encodes the pixels, ocr/text pass
   *  through the ticket-9 masker (which reports its own format rules). */
  format: "jpeg" | "png" | null;
  /** jpeg erasure re-encode quality; png/null = lossless or untouched. */
  jpegQuality: number | null;
  /** SHA256 of the masked image output (input SHA256 when nothing masked —
   *  the bytes pass through untouched, no re-encode). */
  outputSha256: string;
}

export interface SealRedactResult {
  image: Uint8Array;
  receipt: SealRedactReceipt;
}

const HEX_COLOR = /^#([0-9a-fA-F]{6})$/;

function parseHexColor(input: string): { r: number; g: number; b: number } {
  const match = HEX_COLOR.exec(input);
  if (match === null) throw new Error(`image_bad_color:${input}`);
  const value = Number.parseInt(match[1]!, 16);
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff };
}

/** Union-find grouping of region bboxes that touch (one seal may decode as
 *  several loops — disc + line fragments); one crop per group. */
function groupRegions(
  regions: { bbox: { x0: number; y0: number; x1: number; y1: number } }[],
): number[] {
  const parent = regions.map((_, i) => i);
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]!]!;
      a = parent[a]!;
    }
    return a;
  };
  for (let i = 0; i < regions.length; i += 1) {
    for (let j = i + 1; j < regions.length; j += 1) {
      const a = regions[i]!.bbox;
      const b = regions[j]!.bbox;
      const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (ix >= 0 && iy >= 0) {
        const ri = find(i);
        const rj = find(j);
        if (ri !== rj) parent[rj] = ri;
      }
    }
  }
  return regions.map((_, i) => find(i));
}

function groupBbox(
  regions: readonly { bbox: { x0: number; y0: number; x1: number; y1: number } }[],
): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of regions) {
    x0 = Math.min(x0, r.bbox.x0);
    y0 = Math.min(y0, r.bbox.y0);
    x1 = Math.max(x1, r.bbox.x1);
    y1 = Math.max(y1, r.bbox.y1);
  }
  return { x0, y0, x1, y1 };
}

/** Whole-chain compose for one image: detect → group → per-mode treatment.
 *  seal_erasure burns the full seal polygons; seal_ocr masks only the
 *  recognized in-seal text lines; seal_text routes the extracted text
 *  through the engine and masks the entity spans. */
export async function scrubImageSeals(
  session: SealSession,
  ocrSession: OcrSession | null,
  input: Uint8Array,
  options: SealRedactOptions,
): Promise<SealRedactResult> {
  if (!SEAL_REDACT_MODES.includes(options.mode)) {
    throw new Error(`seal_mode_unsupported:${String(options.mode)}`);
  }
  if (options.mode === "seal_text" && options.engine === undefined) {
    throw new Error("seal_engine_required");
  }
  if (options.mode !== "seal_erasure" && ocrSession === null) {
    throw new Error("seal_ocr_session_required");
  }

  const detect = { ...SEAL_DETECT_DEFAULTS, ...options.detect };
  const result = await session.detect(input, detect);
  const inputSha256 = createHash("sha256").update(input).digest("hex");

  const detectMeta = {
    width: result.width,
    height: result.height,
    thresh: detect.thresh,
    boxThresh: detect.boxThresh,
    unclipRatio: detect.unclipRatio,
    limitSideLen: detect.limitSideLen,
  };

  const baseCounts = {
    regionsDetected: result.regions.length,
    groups: 0,
    linesRecognized: 0,
    entitiesMasked: 0,
    spansMasked: 0,
    pixelsMasked: 0,
  };

  if (result.regions.length === 0) {
    return {
      image: input,
      receipt: {
        schemaVersion: "seal-redaction-receipt-v1",
        mode: options.mode,
        modelOrigin: session.modelOrigin,
        detect: detectMeta,
        counts: baseCounts,
        spans: [],
        text: null,
        engineReceipts: [],
        format: null,
        jpegQuality: null,
        outputSha256: inputSha256,
      },
    };
  }

  // Group touching region bboxes → one seal per group.
  const groupIds = groupRegions(result.regions);
  const groups = new Map<number, typeof result.regions>();
  result.regions.forEach((region, i) => {
    const g = groupIds[i]!;
    const arr = groups.get(g);
    if (arr === undefined) groups.set(g, [region]);
    else arr.push(region);
  });
  const groupList = [...groups.entries()].sort((a, b) => {
    const ba = groupBbox(a[1]);
    const bb = groupBbox(b[1]);
    return ba.y0 - bb.y0 || ba.x0 - bb.x0;
  });
  baseCounts.groups = groupList.length;

  const color = parseHexColor(options.color ?? "#000000");
  const spans: SealRedactSpan[] = [];
  const texts: string[] = [];
  const engineReceipts: ScrubReceipt[] = [];
  let image: Uint8Array = input;

  let format: "jpeg" | "png" | null = null;
  let jpegQuality: number | null = null;

  if (options.mode === "seal_erasure") {
    // 整章擦除: burn every detected seal polygon into the pixels (union fill).
    const meta = await sharp(input).metadata();
    if (meta.width === undefined || meta.height === undefined) {
      throw new Error("seal_image_unreadable");
    }
    if (meta.format !== "jpeg" && meta.format !== "png") {
      throw new Error(`seal_image_unsupported_format:${meta.format ?? "unknown"}`);
    }
    const nativeSpace = meta.space === "srgb" || meta.space === "b-w";
    const pipeline = nativeSpace ? sharp(input) : sharp(input).toColourspace("srgb");
    const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
    let masked = 0;
    for (const region of result.regions) {
      masked += fillPolygonMask(
        data,
        info.width,
        info.height,
        info.channels,
        color,
        region.polygon,
      );
      spans.push({
        kind: "region",
        polygon: region.polygon,
        bbox: region.bbox,
        score: region.score,
        unclipDelta: region.unclipDelta,
        reversible: false,
      });
    }
    const reencode =
      meta.format === "jpeg"
        ? sharp(data, {
            raw: { width: info.width, height: info.height, channels: info.channels },
          }).jpeg({ quality: 85 })
        : sharp(data, {
            raw: { width: info.width, height: info.height, channels: info.channels },
          }).png();
    image = await reencode.toBuffer();
    format = meta.format;
    jpegQuality = meta.format === "jpeg" ? 85 : null;
    baseCounts.spansMasked = spans.length;
    baseCounts.pixelsMasked = masked;
  } else {
    // seal_ocr / seal_text: OCR inside each seal group's crop. The crop is
    // the group bbox inflated by a generous margin — a seal's text can start
    // outside the detected prob-map body, and the isolated crop upscales to
    // the detector's short-side regime where in-seal glyphs decode cleanly.
    // Recognized lines are kept only when their box intersects the un-inflated
    // group bbox (+ small tolerance), so margin-adjacent page text never
    // enters the seal text plane.
    const inSealOcr = ocrSession as OcrSession;
    const boxes: ImageMaskBox[] = [];
    for (const [, regions] of groupList) {
      const g0 = groupBbox(regions);
      const pad = Math.max(16, Math.round(Math.min(g0.x1 - g0.x0, g0.y1 - g0.y0) * 0.12));
      const left = Math.max(0, Math.round(g0.x0 - pad));
      const top = Math.max(0, Math.round(g0.y0 - pad));
      const width = Math.min(result.width - left, Math.round(g0.x1 - g0.x0) + pad * 2);
      const height = Math.min(result.height - top, Math.round(g0.y1 - g0.y0) + pad * 2);
      if (width <= 0 || height <= 0) continue;
      const crop = await sharp(input).extract({ left, top, width, height }).png().toBuffer();
      const cropOcr = await inSealOcr.ocrImage(crop, options.ocr);
      const tolerance = 8;
      const lines = cropOcr.lines.filter((line) => {
        const b = line.box;
        const ix = Math.min(b.x1 + left, g0.x1 + tolerance) - Math.max(b.x0 + left, g0.x0 - tolerance);
        const iy = Math.min(b.y1 + top, g0.y1 + tolerance) - Math.max(b.y0 + top, g0.y0 - tolerance);
        return ix > 0 && iy > 0;
      });
      if (lines.length === 0) continue;
      baseCounts.linesRecognized += lines.length;
      const groupText = lines.map((line) => line.text).join("\n");
      texts.push(groupText);
      const lineStarts: number[] = [];
      let offset = 0;
      for (const line of lines) {
        lineStarts.push(offset);
        offset += line.text.length + 1;
      }
      const groupOcr = { lines, lineStarts };
      const mapBack = (b: PixelBox): PixelBox => ({
        x0: b.x0 + left,
        y0: b.y0 + top,
        x1: b.x1 + left,
        y1: b.y1 + top,
      });

      if (options.mode === "seal_ocr") {
        // 仅章内文字: mask the recognized line boxes only.
        for (const line of lines) {
          const box = mapBack(line.box);
          boxes.push({ x: box.x0, y: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0, shape: "rect" });
          spans.push({
            kind: "ocr-line",
            text: line.text,
            score: line.score,
            boxes: [box],
            reversible: false,
          });
        }
        baseCounts.spansMasked = spans.length;
      } else {
        // 取字: engine scrub over the in-seal text; entity spans map back.
        const scrub = await options.engine!.scrubText(
          groupText,
          options.ledger ? { ledger: options.ledger } : undefined,
        );
        engineReceipts.push(scrub.receipt);
        for (const span of scrub.receipt.spans) {
          if (span.action === "keep") continue;
          const spanBoxList = ocrSpanBoxes(groupOcr, span.start, span.end);
          if (spanBoxList.length === 0) continue;
          const mapped = spanBoxList.map(mapBack);
          for (const b of mapped) {
            boxes.push({ x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0, shape: "rect" });
          }
          baseCounts.entitiesMasked += 1;
          spans.push({
            kind: "entity",
            start: span.start,
            end: span.end,
            type: span.type,
            action: span.action,
            provenance: span.provenance,
            boxes: mapped,
            ...(span.code !== undefined ? { code: span.code } : {}),
            reversible: false,
          });
        }
        baseCounts.spansMasked = spans.length;
      }
    }
    if (boxes.length > 0) {
      const writeback = await scrubImageBuffer(input, boxes, { color: options.color });
      image = writeback.image;
      baseCounts.pixelsMasked = writeback.writeback.maskedPixels;
    }
  }

  return {
    image,
    receipt: {
      schemaVersion: "seal-redaction-receipt-v1",
      mode: options.mode,
      modelOrigin: session.modelOrigin,
      detect: detectMeta,
      counts: baseCounts,
      spans,
      text: options.mode === "seal_erasure" ? null : texts.join("\n"),
      engineReceipts,
      format,
      jpegQuality,
      outputSha256: createHash("sha256").update(image).digest("hex"),
    },
  };
}
