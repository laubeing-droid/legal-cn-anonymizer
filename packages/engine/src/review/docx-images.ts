// 票32: embedded-image review for the docx text-review chain. The review path
// no longer rejects image-bearing docx: word/media/* raster parts run the SAME
// perception stack as the visual track (observe), the text panel gains an
// images section, and apply re-encodes every masked image in its original
// format and replaces the part. Even clean images are encoded from reviewed
// pixels, so keeping the image cannot also keep a thumbnail, EXIF or hidden RGB.
// Rescan acceptance mirrors the visual track (visualRescanApproval). The
// decision interface (revision gating + confirm rules) is copied verbatim
// from VisualReviewSession.decision.
//
// Known boundary (不扩): WMF/EMF/GIF/AVIF/BMP/SVG and multi-page media stay on
// the named-rejection path (docx_payload_visual_review_required) — only
// formats that can be BOTH decoded for perception and re-encoded for delivery
// (jpeg/png/webp/tiff) enter this review.

import sharp from 'sharp';
import {VisualHistory} from './visual-history.ts';
import {remainingLiterals} from '../verify/literals.ts';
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
 confirmed: boolean; previewed: boolean; boxes: VisualBox[]; canUndo: boolean; canRedo: boolean;
}

export interface DocxImagePlanImage {
 part: string; format: string; masked: boolean; revision: number;
 confirmedRevision: number | null; boxes: VisualBox[];
 rescan: { residuals: number; explicitlyKept: number; unchangedPixelKeeps: number; utility: { status: string; moneyInvariantFailures: number; legalDateInvariantFailures: number } };
 maskedPixels: number | null;
}
export interface DocxImagePlan { schemaVersion: 'docx-image-plan-v1'; images: DocxImagePlanImage[] }
export interface DocxImagePartOutput { part: string; bytes: Uint8Array }

/** A JPEG transform block crossing a black edge can turn a white neighbour
 * into a grey pixel, or a masked pixel into a non-black one. Use 4:4:4 and
 * cover whole 8x8 blocks. Show the actual extent before confirmation, never
 * enlarge it on export. Other formats retain their exact coordinates. */
function maskExtent(page: DocxImagePage, box: ImageMaskBox): ImageMaskBox {
 if (page.format !== 'jpeg') return box;
 const x = Math.floor(box.x / 8) * 8, y = Math.floor(box.y / 8) * 8;
 const right = Math.min(page.width, Math.ceil((box.x + box.width) / 8) * 8);
 const bottom = Math.min(page.height, Math.ceil((box.y + box.height) / 8) * 8);
 return { shape: 'rect', x, y, width: right - x, height: bottom - y };
}

/** Lossy containers re-encode at quality 100 so the delivered pixels stay as
 * close as possible to the reviewed/masked ones the rescan must accept. */
async function encodeForFormat(png: Uint8Array, format: string, masks: readonly ImageMaskBox[]): Promise<Uint8Array> {
 const pipeline = sharp(png);
 switch (format) {
  case 'jpeg': {
   const jpeg = await pipeline.jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer();
   // renderVisualPage verifies the lossless intermediate. Check the decoded
   // JPEG too, even if no model detects anything in the finished image.
   const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
   for (const box of masks) for (let y = box.y; y < box.y + box.height; y++) {
    const start = (y * info.width + box.x) * info.channels;
    for (let i = start; i < start + box.width * info.channels; i++) {
     if (data[i] !== 0) throw new Error('visual_mask_pixel_verification_failed');
    }
   }
   return jpeg;
  }
  case 'png': return await pipeline.png().toBuffer();
  case 'webp': return await pipeline.webp({ lossless: true }).toBuffer();
  case 'tiff': return await pipeline.tiff({ compression: 'deflate' }).toBuffer();
  default: throw new Error('docx_image_encode_unsupported');
 }
}

export class DocxImageReview {
 #pages: DocxImagePage[];
 #reviewPixels: Uint8Array[];
 #history = new Map<DocxImagePage, VisualHistory>();
 #analyses: (Analysis | undefined)[];
 #perception: Perception | null = null;
 #nextId = 1;

 private constructor(pages: DocxImagePage[], reviewPixels: Uint8Array[]) {
  this.#pages = pages; this.#reviewPixels = reviewPixels;
  this.#analyses = new Array(pages.length);
 }

 get count(): number { return this.#pages.length; }

 static async open(images: readonly DocxMediaImage[]): Promise<DocxImageReview> {
  if (!images.length) throw new Error('docx_image_review_empty');
  const pages: DocxImagePage[] = [], reviewPixels: Uint8Array[] = [];
  for (const image of images) {
   const clean = await normalized(image.bytes), meta = await sharp(clean).metadata();
   if (!meta.width || !meta.height) throw new Error('docx_image_part_undecodable');
   pages.push({ part: image.part, format: image.format, width: meta.width, height: meta.height, revision: 0, confirmed: null, previewed: null, originalViewed: false, boxes: [] });
   reviewPixels.push(clean);
  }
  return new DocxImageReview(pages, reviewPixels);
 }

 snapshot(): { images: DocxImageStateView[] } {
  return { images: this.#pages.map((page, index) => ({ index, part: page.part, width: page.width, height: page.height, revision: page.revision, confirmed: page.confirmed === page.revision, previewed: page.previewed === page.revision, canUndo:this.#history.get(page)?.canUndo??false, canRedo:this.#history.get(page)?.canRedo??false, boxes: page.boxes.map(box => ({ ...box })) })) };
 }

 /** Same perception stack, once for every embedded image (shared sessions). */
 async detect(engine: Engine, options: { modelsDir?: string; vaultRoot?: string } = {}): Promise<void> {
  if (this.#perception) throw new Error('visual_perception_already_ready');
  const perception = await createVisualPerception(engine, options);
  try {
   const analyses: Analysis[] = [];
   for (let i = 0; i < this.#pages.length; i++) analyses.push(await observe(this.#reviewPixels[i]!,perception,[],{first:i===0}));
   perception.ocr.clearLineCache();
   this.#perception = perception; this.#analyses = analyses; this.#history.clear();
   for (let i = 0; i < this.#pages.length; i++) {
    const page = this.#pages[i]!;
    page.boxes = analyses[i]!.observations.map(item => ({ ...maskExtent(page, item.box), id: this.#nextId++, kind: item.kind, ...(item.category ? { category: item.category } : {}), decision: 'mask' as const }));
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
  const masks = page.boxes.filter(box => box.decision === 'mask');
  const result = await renderVisualPage(this.#reviewPixels[index]!, masks);
  // The report covers the lossless mask operation. Present the decoded JPEG
  // for review, including any compression around the approved regions.
  if (page.format === 'jpeg') result.image = await normalized(await encodeForFormat(result.image, page.format, masks));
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
  const history=this.#history.get(page) ?? new VisualHistory();
  this.#history.set(page,history);
  if (body.op === 'undo') history.undo();
  else if (body.op === 'redo') history.redo();
  else if (body.op === 'add') {
   const box = body.box;
   if (!box || box.shape !== 'rect' || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0 || box.x + box.width > page.width || box.y + box.height > page.height) throw new Error('visual_box_invalid');
   const manual:VisualBox = { ...maskExtent(page, { x: box.x, y: box.y, width: box.width, height: box.height, shape: 'rect' }), id: this.#nextId++, kind: 'manual', decision: 'mask' };
   history.change(()=>{page.boxes.push(manual);},()=>{page.boxes.pop();});
  }
  else if (body.op === 'remove' || body.op === 'restore') {
   const index = page.boxes.findIndex(box => box.id === body.id);
   const box = page.boxes[index];
   if (!box) throw new Error('visual_box_missing');
   const before = {...box}, after:VisualBox = {...box, decision:body.op === 'remove'?'keep':'mask'};
   // Keep authorizations cover only the original detection, never the JPEG
   // padding. Manual boxes are appended after all machine observations.
   const detection = this.#analyses[body.image]?.observations[index];
   if (detection) Object.assign(after, after.decision === 'keep' ? detection.box : maskExtent(page, detection.box));
   history.change(()=>Object.assign(box,after),()=>Object.assign(box,before));
  }
  else throw new Error('visual_operation_invalid');
  page.revision++; page.confirmed = null; page.previewed = null;
 }

 /** Every embedded image needs an explicit human confirmation before any
  * output (repo rule 13) — untouched images included. */
 assertAllConfirmed(): void {
  if (this.#pages.some(page => page.confirmed !== page.revision)) throw new Error('visual_all_pages_must_be_confirmed');
 }

 /** Always export from reviewed pixels. A visually clean original can
  * contain EXIF thumbnails, trailing data or a second image in transparent RGB. */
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
    delivered = await encodeForFormat(rendered.image, page.format, masks);
    rescanDomain = delivered; // the delivered bytes are what the rescan must accept
   } else {
    delivered = await encodeForFormat(this.#reviewPixels[i]!,page.format,masks);
    rescanDomain = delivered;
   }
   const analysis = await observe(rescanDomain, this.#perception, masks);
   const check = await visualRescanApproval({ initial: this.#analyses[i]!.observations, initialOcrText: this.#analyses[i]!.ocr.text, rescan: analysis, page: { width: page.width, height: page.height, image: this.#reviewPixels[i]! }, rescanImage: rescanDomain, boxes: page.boxes });
   if (remainingLiterals(analysis.ocr.text, this.#perception.engine.mandatoryTerms??[])) throw Error('visual_mandatory_text_remaining');
   parts.push({ part: page.part, bytes: delivered });
   plan.images.push({ part: page.part, format: page.format, masked, revision: page.revision, confirmedRevision: page.confirmed, boxes: page.boxes.map(box => ({ ...box })), rescan: { residuals: check.residuals, explicitlyKept: check.explicitlyKept, unchangedPixelKeeps: check.unchangedPixelKeeps, utility: check.utility }, maskedPixels });
  }
  return { parts, plan };
 }

 async dispose(): Promise<void> {
  const perception = this.#perception;
  this.#perception = null; this.#history.clear();
  if (perception) {
   const results = await Promise.allSettled([perception.ocr.dispose(), perception.face.dispose(), perception.seal.dispose(), perception.signature.dispose()]);
   if (results.some(result => result.status === 'rejected')) throw new Error('visual_perception_dispose_failed');
  }
 }
}
