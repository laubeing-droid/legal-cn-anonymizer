// OCR pipeline orchestration (ticket 16): det → per-line crop → (cls flip
// decision) → rec, over the three hash-locked PP-OCRv6 ONNX models via
// onnxruntime-node (台账 A8: PaddleOCR 转 ONNX 走 ort，减 Python 边车).
//
// Output: detected text lines in reading order (top→bottom, left→right) with
// pixel boxes, per-line score, and the concatenated OCR text with per-line
// offsets — the offset table is what maps PII spans detected on the OCR text
// back to pixel geometry (the span-alignment mechanism slot: normalized-text
// alignment with proportional char mapping within a line box, honestly
// declared).

import { lineSource } from "./crop.ts";
import type * as OrtTypes from "onnxruntime-node";
import { loadOrt } from "../ner/inference.ts";
import { resolveOcrModels, type OcrModelSource } from "./models.ts";
import { runDet, DET_DEFAULTS, type DetOptions, type PixelBox } from "./det.ts";
import { runCls } from "./cls.ts";
import { runRec, loadCharset, type Charset, type RecAlternative } from "./rec.ts";

export type { PixelBox } from "./det.ts";

export interface OcrLine {
  text: string;
  score: number;
  box: PixelBox;
  angleFlipped: boolean;
  /** Runner-up CTC candidates per char (correction-evidence candidates). */
  alternatives: RecAlternative[][];
}

export interface OcrImageResult {
  width: number;
  height: number;
  lines: OcrLine[];
  /** Lines joined with "\n" in reading order. */
  text: string;
  /** text offset of each line's first char (parallel to lines). */
  lineStarts: number[];
  detectorTiles?: number;
  timings: { detMs: number; clsMs: number; recMs: number };
}

export interface OcrOptions {
  /** Angle classification before recognition (default true). */
  enableCls?: boolean;
  det?: Partial<DetOptions>;
}

export class OcrSession {
  private readonly source: OcrModelSource;
  private readonly detSession: OrtTypes.InferenceSession;
  private readonly clsSession: OrtTypes.InferenceSession | null;
  private readonly recSession: OrtTypes.InferenceSession;
  private readonly charset: Charset;

  private constructor(
    source: OcrModelSource,
    detSession: OrtTypes.InferenceSession,
    clsSession: OrtTypes.InferenceSession | null,
    recSession: OrtTypes.InferenceSession,
    charset: Charset,
  ) {
    this.source = source;
    this.detSession = detSession;
    this.clsSession = clsSession;
    this.recSession = recSession;
    this.charset = charset;
  }

  static async create(options: { modelsDir?: string } = {}): Promise<OcrSession> {
    const source = await resolveOcrModels(options);
    const ort = await loadOrt();
    // Two pages are already processed concurrently. Letting six different
    // ORT sessions spin a pool each starves the UI and the NER worker.
    const cpu = { intraOpNumThreads: 1, interOpNumThreads: 1 };
    const charset = loadCharset(source.files.dict);
    const sessions: OrtTypes.InferenceSession[] = [];
    try {
      for (const path of [source.files.det, source.files.cls, source.files.rec]) {
        sessions.push(await ort.InferenceSession.create(path, cpu));
      }
      return new OcrSession(source, sessions[0]!, sessions[1]!, sessions[2]!, charset);
    } catch (error) {
      await Promise.allSettled(sessions.map(session => session.release()));
      throw error;
    }
  }

  get modelOrigin(): OcrModelSource["origin"] {
    return this.source.origin;
  }

  /** Recognize one image: text lines + boxes + concatenated text/offsets. */
  async ocrImage(
    input: Uint8Array,
    options: OcrOptions = {},
  ): Promise<OcrImageResult> {
    const detStart = performance.now();
    const det = await runDet(this.detSession, input, {
      ...DET_DEFAULTS,
      ...options.det,
    });
    const detMs = performance.now() - detStart;

    let clsMs = 0;
    let recMs = 0;
    const lines: OcrLine[] = [];
    const crop = det.boxes.length ? await lineSource(input) : null;
    for (const box of det.boxes) {
      const line = crop!(box);
      let angleFlipped = false;
      if (this.clsSession !== null && options.enableCls !== false) {
        const clsStart = performance.now();
        const cls = await runCls(this.clsSession, line);
        clsMs += performance.now() - clsStart;
        if (cls.flip) {
          line.image.rotate(180);
          angleFlipped = true;
        }
      }
      const recStart = performance.now();
      const [rec] = await runRec(this.recSession, [line], this.charset);
      recMs += performance.now() - recStart;
      lines.push({
        text: rec.text,
        score: rec.score,
        box: { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 },
        angleFlipped,
        alternatives: rec.alternatives,
      });
    }

    const text = lines.map((line) => line.text).join("\n");
    const lineStarts: number[] = [];
    let offset = 0;
    for (const line of lines) {
      lineStarts.push(offset);
      offset += line.text.length + 1; // + "\n"
    }
    return {
      width: det.width,
      height: det.height,
      lines,
      text,
      lineStarts,
      detectorTiles: det.tiles ?? 1,
      timings: { detMs, clsMs, recMs },
    };
  }

  async dispose(): Promise<void> {
    await Promise.all([this.detSession.release(), this.recSession.release(), this.clsSession?.release()]);
  }
}

/**
 * Relative advance widths for the proportional mapping. CJK, fullwidth forms
 * and the general punctuation of Chinese typesetting are one em; ASCII
 * digits and letters are a little over half an em in the usual document
 * faces; ASCII punctuation and spaces are narrower still. A count of
 * characters places a span after a run of digits several characters too far
 * right — it would cover the wrong glyphs and leave the entity showing.
 */
function charAdvance(code: number): number {
  if (code >= 0x2e80 || (code >= 0x2010 && code <= 0x206f)) return 1;
  if (code >= 0x80) return 0.5;
  if (code === 0x20) return 0.3;
  if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) return 0.56;
  return 0.35;
}

/**
 * Map a span of the concatenated OCR text back to pixel boxes (span 对齐).
 * Each line intersecting the span contributes one box: the line's full height,
 * x-range proportional to the advance widths of the characters inside the
 * line (UTF-16 offsets). It stays an approximation for mixed-width text,
 * declared honestly here; the masked-page rescan is the backstop.
 */
export function ocrSpanBoxes(
  result: Pick<OcrImageResult, "lines" | "lineStarts">,
  start: number,
  end: number,
): PixelBox[] {
  const boxes: PixelBox[] = [];
  for (let i = 0; i < result.lines.length; i += 1) {
    const text = result.lines[i]!.text;
    const lineStart = result.lineStarts[i]!;
    const lineEnd = lineStart + text.length;
    if (!text.length || end <= lineStart || start >= lineEnd) continue;
    const from = Math.max(0, start - lineStart);
    const to = Math.min(text.length, end - lineStart);
    const advances: number[] = [0];
    for (const ch of text) {
      const next = advances[advances.length - 1]! + charAdvance(ch.codePointAt(0)!);
      for (let unit = 0; unit < ch.length; unit += 1) advances.push(next);
    }
    const { box, angleFlipped } = result.lines[i]!;
    const width = box.x1 - box.x0;
    // OCR saw a 180° rotation of this crop; the exported pixels are still
    // in the original orientation. Mirror both horizontal endpoints back.
    const xAt = (offset: number) => {
      const advance = (advances[offset]! / advances[text.length]!) * width;
      return Math.round(angleFlipped ? box.x1 - advance : box.x0 + advance);
    };
    const x0 = xAt(from);
    const x1 = xAt(to);
    boxes.push({ x0: Math.min(x0, x1), y0: box.y0, x1: Math.max(x0, x1), y1: box.y1 });
  }
  return boxes;
}
