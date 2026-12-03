// 票32: embedded-image review for the docx text-review chain. The review path
// no longer rejects image-bearing docx: word/media/* raster parts run the SAME
// perception stack as the visual track (observe), the text panel gains an
// images section, and apply re-encodes every masked image in its original
// format and replaces the part. Images without observations are preserved
// byte-identical but still require explicit confirmation (repo rule 13).
// Rescan acceptance mirrors the visual track (visualRescanApproval). The
// decision interface (revision gating + confirm rules) is copied verbatim
// from VisualReviewSession.decision.
//
// Known boundary (不扩): WMF/EMF/GIF/AVIF/BMP/SVG and multi-page media stay on
// the named-rejection path (docx_payload_visual_review_required) — only
// formats that can be BOTH decoded for perception and re-encoded for delivery
// (jpeg/png/webp/tiff) enter this review.

import sharp from 'sharp';
import {
 createVisualPerception, normalized, observe, renderVisualPage, visualRescanApproval,
 type Analysis, type Perception, type VisualBox,
} from './visual.ts';
import type { ImageMaskBox } from '../writeback/image.ts';
import type { Engine } from '../engine.ts';

export interface DocxMediaImage { part: string; format: string; bytes: Uint8Array }

interface DocxImagePage {
 part: string; format: string; width: number; height: number;
 revision: number; confirmed: number | null; previewed: number | null;
 originalViewed: boolean; boxes: VisualBox[];
}

export interface DocxImageStateView {
 index: number; part: string; width: number; height: number; revision: number;
 confirmed: boolean; previewed: boolean; boxes: VisualBox[];
}

export interface DocxImagePlanImage {
 part: string; format: string; masked: boolean; revision: number;
 confirmedRevision: number | null; boxes: VisualBox[];
 rescan: { residuals: number; explicitlyKept: number; unchangedPixelKeeps: number; utility: { status: string; moneyInvariantFailures: number; legalDateInvariantFailures: number } };
 maskedPixels: number | null;
}
export interface DocxImagePlan { schemaVersion: 'docx-image-plan-v1'; images: DocxImagePlanImage[] }
export interface DocxImagePartOutput { part: string; bytes: Uint8Array }

/** Lossy containers re-encode at quality 100 so the delivered pixels stay as
 * close as possible to the reviewed/masked ones the rescan must accept. */
async function encodeForFormat(png: Uint8Array, format: string): Promise<Uint8Array> {
 const pipeline = sharp(png);
 switch (format) {
  case 'jpeg': return await pipeline.jpeg({ quality: 100 }).toBuffer();
  case 'png': return await pipeline.png().toBuffer();
  case 'webp': return await pipeline.webp({ quality: 100 }).toBuffer();
  case 'tiff': return await pipeline.tiff({ quality: 100 }).toBuffer();
  default: throw new Error('docx_image_encode_unsupported');
 }
}

export class DocxImageReview {
 #pages: DocxImagePage[];
 #reviewPixels: Uint8Array[];
 #sourceBytes: Uint8Array[];
 #analyses: (Analysis | undefined)[];
 #perception: Perception | null = null;
 #nextId = 1;

 private constructor(pages: DocxImagePage[], reviewPixels: Uint8Array[], sourceBytes: Uint8Array[]) {
  this.#pages = pages; this.#reviewPixels = reviewPixels; this.#sourceBytes = sourceBytes;
  this.#analyses = new Array(pages.length);
 }

 get count(): number { return this.#pages.length; }

 static async open(images: readonly DocxMediaImage[]): Promise<DocxImageReview> {
  if (!images.length) throw new Error('docx_image_review_empty');
  const pages: DocxImagePage[] = [], reviewPixels: Uint8Array[] = [], sourceBytes: Uint8Array[] = [];
  for (const image of images) {
   const clean = await normalized(image.bytes), meta = await sharp(clean).metadata();
   if (!meta.width || !meta.height) throw new Error('docx_image_part_undecodable');
   pages.push({ part: image.part, format: image.format, width: meta.width, height: meta.height, revision: 0, confirmed: null, previewed: null, originalViewed: false, boxes: [] });
   reviewPixels.push(clean); sourceBytes.push(image.bytes);
  }
  return new DocxImageReview(pages, reviewPixels, sourceBytes);
 }

 snapshot(): { images: DocxImageStateView[] } {
  return { images: this.#pages.map((page, index) => ({ index, part: page.part, width: page.width, height: page.height, revision: page.revision, confirmed: page.confirmed === page.revision, previewed: page.previewed === page.revision, boxes: page.boxes.map(box => ({ ...box })) })) };
 }

 /** Same perception stack, once for every embedded image (shared sessions). */
 async detect(engine: Engine, options: { modelsDir?: string; vaultRoot?: string } = {}): Promise<void> {
  if (this.#perception) throw new Error('visual_perception_already_ready');
  const perception = await createVisualPerception(engine, options);
  try {
   const analyses: Analysis[] = [];
   for (let i = 0; i < this.#pages.length; i++) analyses.push(await observe(this.#reviewPixels[i]!, perception));
   this.#perception = perception; this.#analyses = analyses;
   for (let i = 0; i < this.#pages.length; i++) {
    const page = this.#pages[i]!;
    page.boxes = analyses[i]!.observations.map(item => ({ ...item.box, id: this.#nextId++, kind: item.kind, ...(item.category ? { category: item.category } : {}), decision: 'mask' as const }));
    page.revision++;
   }
  }
  catch (error) {
   const cleanup = await Promise.allSettled([perception.ocr.dispose(), perception.face.dispose(), perception.seal.dispose(), perception.signature.dispose()]);
   if (cleanup.some(result => result.status === 'rejected')) throw new Error('visual_perception_initialization_cleanup_failed', { cause: error });
   throw error;
  }
 }

 #image(index: number): DocxImagePage {
  if (!Number.isInteger(index) || !this.#pages[index]) throw new Error('visual_page_invalid');
  return this.#pages[index]!;
 }

 /** Review-domain pixels (EXIF applied, opaque). Viewing is a required
  * confirmation precondition, exactly like the visual track. */
 async original(index: number): Promise<Uint8Array> {
  const page = this.#image(index);
  page.originalViewed = true;
  return Uint8Array.from(this.#reviewPixels[index]!);
 }

 async preview(index: number, revision: number): Promise<{ image: Uint8Array; report: Awaited<ReturnType<typeof renderVisualPage>>['report'] }> {
  const page = this.#image(index);
  if (revision !== page.revision) throw new Error('visual_preview_stale');
  const result = await renderVisualPage(this.#reviewPixels[index]!, page.boxes.filter(box => box.decision === 'mask'));
  if (revision !== page.revision) throw new Error('visual_preview_stale');
  page.previewed = revision;
  return result;
 }

 /** 照搬 visual.ts decision(): version (revision) gating and the confirm rule
  * (actual original view + current candidate preview required). */
 decision(body: { op: string; image: number; revision: number; id?: number; box?: ImageMaskBox }): void {
  const page = this.#image(body.image);
  if (body.revision !== page.revision) throw new Error('visual_revision_stale');
  if (body.op === 'confirm') {
   if (!page.originalViewed || page.previewed !== page.revision) throw new Error('visual_actual_preview_required');
   page.confirmed = page.revision;
   return;
  }
  if (body.op === 'add') {
   const box = body.box;
   if (!box || box.shape !== 'rect' || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0 || box.x + box.width > page.width || box.y + box.height > page.height) throw new Error('visual_box_invalid');
   page.boxes.push({ x: box.x, y: box.y, width: box.width, height: box.height, shape: 'rect', id: this.#nextId++, kind: 'manual', decision: 'mask' });
  }
  else if (body.op === 'remove' || body.op === 'restore') {
   const box = page.boxes.find(box => box.id === body.id);
   if (!box) throw new Error('visual_box_missing');
   box.decision = body.op === 'remove' ? 'keep' : 'mask';
  }
  else throw new Error('visual_operation_invalid');
  page.revision++; page.confirmed = null; page.previewed = null;
 }

 /** Every embedded image needs an explicit human confirmation before any
  * output (repo rule 13) — untouched images included. */
 assertAllConfirmed(): void {
  if (this.#pages.some(page => page.confirmed !== page.revision)) throw new Error('visual_all_pages_must_be_confirmed');
 }

 /** Mask + re-encode + rescan every image. Masked images deliver their
  * re-encoded replacement part; unmasked images deliver nothing (the original
  * part bytes are preserved verbatim) but still pass the same rescan. */
 async renderApproved(): Promise<{ parts: DocxImagePartOutput[]; plan: DocxImagePlan }> {
  if (this.#perception === null) throw new Error('visual_perception_models_required');
  this.assertAllConfirmed();
  const parts: DocxImagePartOutput[] = [], plan: DocxImagePlan = { schemaVersion: 'docx-image-plan-v1', images: [] };
  for (let i = 0; i < this.#pages.length; i++) {
   const page = this.#pages[i]!, masks = page.boxes.filter(box => box.decision === 'mask');
   let delivered: Uint8Array, rescanDomain: Uint8Array, masked = false, maskedPixels: number | null = null;
   if (masks.length > 0) {
    masked = true;
    const rendered = await renderVisualPage(this.#reviewPixels[i]!, masks);
    maskedPixels = rendered.report.maskedPixels;
    delivered = await encodeForFormat(rendered.image, page.format);
    rescanDomain = delivered; // the delivered bytes are what the rescan must accept
   } else {
    delivered = this.#sourceBytes[i]!; // 原样保留
    rescanDomain = this.#reviewPixels[i]!;
   }
   const analysis = await observe(rescanDomain, this.#perception, masks);
   const check = await visualRescanApproval({ initial: this.#analyses[i]!.observations, initialOcrText: this.#analyses[i]!.ocr.text, rescan: analysis, page: { width: page.width, height: page.height, image: this.#reviewPixels[i]! }, rescanImage: rescanDomain, boxes: page.boxes });
   if (masked) parts.push({ part: page.part, bytes: delivered });
   plan.images.push({ part: page.part, format: page.format, masked, revision: page.revision, confirmedRevision: page.confirmed, boxes: page.boxes.map(box => ({ ...box })), rescan: { residuals: check.residuals, explicitlyKept: check.explicitlyKept, unchangedPixelKeeps: check.unchangedPixelKeeps, utility: check.utility }, maskedPixels });
  }
  return { parts, plan };
 }

 async dispose(): Promise<void> {
  const perception = this.#perception;
  this.#perception = null;
  if (perception) {
   const results = await Promise.allSettled([perception.ocr.dispose(), perception.face.dispose(), perception.seal.dispose(), perception.signature.dispose()]);
   if (results.some(result => result.status === 'rejected')) throw new Error('visual_perception_dispose_failed');
  }
 }
}
