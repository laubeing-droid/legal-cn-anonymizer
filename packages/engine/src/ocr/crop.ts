import sharp from "sharp";

/** Decode an input page once. Each line is a view over the same immutable
 * pixels. sharp extracts the crop before the classifier/recognizer resize. */
export interface LineCrop {
  image: ReturnType<typeof sharp>;
  width: number;
  height: number;
}

export async function lineSource(input: Uint8Array) {
  const { data, info } = await sharp(input).toColourspace("srgb").ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels };
  return (box: { x0:number; y0:number; x1:number; y1:number }): LineCrop => {
    const width = box.x1 - box.x0, height = box.y1 - box.y0;
    const image = sharp(data, { raw }).extract({ left: box.x0, top: box.y0, width, height });
    return { image, width, height };
  };
}
