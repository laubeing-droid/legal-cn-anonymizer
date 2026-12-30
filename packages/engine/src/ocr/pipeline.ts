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
  /** Positioned PDF with a full-em advance per unit. */
  uniformAdvance?: boolean;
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
  /** Only for the first pass of a single document. Delivery rescans
   * deliberately bypass this cache, including for unedited lines. */
  reuseLines?: boolean;
}

export class OcrSession {
  private readonly source: OcrModelSource;
  private readonly detSession: OrtTypes.InferenceSession;
  private readonly clsSession: OrtTypes.InferenceSession | null;
  private readonly recSession: OrtTypes.InferenceSession;
  private readonly charset: Charset;
  private readonly lines = new Map<string, Omit<OcrLine, "box">>();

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
      const line = crop!(box, options.reuseLines === true);
      const key = line.fingerprint && String(options.enableCls !== false) + line.fingerprint;
      const cached = key && this.lines.get(key);
      if (cached) {
        lines.push({ ...structuredClone(cached), box: { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 } });
        continue;
      }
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
      const recognized = { text: rec.text, score: rec.score, angleFlipped, alternatives: rec.alternatives };
      if (key) {
        if (this.lines.size >= 256) this.lines.delete(this.lines.keys().next().value!);
        this.lines.set(key, structuredClone(recognized));
      }
      lines.push({ ...recognized, box: { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 } });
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

  clearLineCache(): void { this.lines.clear(); }

  async dispose(): Promise<void> {
    this.clearLineCache();
    await Promise.all([this.detSession.release(), this.recSession.release(), this.clsSession?.release()]);
  }
}

export { ocrSpanBoxes } from "./boxes.ts";
