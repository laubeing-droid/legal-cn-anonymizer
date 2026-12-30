import sharp from "sharp";
import { createHash } from "node:crypto";

/** Decode a page once. Give the classifier and recognizer only the row
 * pixels of this crop, not two sharp pipelines over the entire source. */
export interface LineCrop {
  image: ReturnType<typeof sharp>;
  width: number;
  height: number;
  fingerprint?: string;
}

export async function lineSource(input: Uint8Array) {
  const { data, info } = await sharp(input).toColourspace("srgb").ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  return (box: { x0:number; y0:number; x1:number; y1:number }, fingerprint = false): LineCrop => {
    const width = box.x1 - box.x0, height = box.y1 - box.y0;
    if (![box.x0,box.x1,box.y0,box.y1].every(Number.isSafeInteger) ||
        width <= 0 || height <= 0 || box.x0 < 0 || box.x1 > info.width ||
        box.y0 < 0 || box.y1 > info.height) throw Error("ocr_crop_invalid");
    const rowBytes = width * info.channels;
    const pixels = Buffer.allocUnsafe(height * rowBytes);
    for (let y = 0; y < height; y++) {
      const start = ((y + box.y0) * info.width + box.x0) * info.channels;
      data.copy(pixels, y * rowBytes, start, start + rowBytes);
    }
    const image = sharp(pixels, { raw: { width, height, channels: info.channels } });
    return { image, width, height, ...(fingerprint ? {
      fingerprint: createHash("sha256").update([width, height, info.channels].join(",") + ":").update(pixels).digest("hex"),
    } : {}) };
  };
}
