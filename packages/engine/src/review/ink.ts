import type { PixelBox } from "../ocr/pipeline.ts";

// A seal or signature proposal may extend well into a uniform strip of paper. Never
// shave off an ink pixel, including a one-channel difference. Noise or a
// dark background leaves the original proposal in place.
export function inkBounds(rgb: Uint8Array, width: number, region: PixelBox): PixelBox {
  const { x0, y0, x1, y1 } = region;
  if (![x0, y0, x1, y1].every(Number.isInteger) || x0 < 0 || y0 < 0 ||
      x1 > width || y1 * width * 3 > rgb.length || x0 >= x1 || y0 >= y1) return region;
  const offset = (y0 * width + x0) * 3;
  const r = rgb[offset]!, g = rgb[offset+1]!, b = rgb[offset+2]!;
  if (Math.min(r,g,b) < 240) return region;
  let left = x1, top = y1, right = x0, bottom = y0;
  for (let y = y0; y < y1; y++) {
    let k = (y * width + x0) * 3;
    for (let x = x0; x < x1; x++, k += 3) {
      if (rgb[k] === r && rgb[k+1] === g && rgb[k+2] === b) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x+1);
      bottom = y+1;
    }
  }
  if (left === x1) return region;
  return {x0:Math.max(x0,left-4), y0:Math.max(y0,top-4),
          x1:Math.min(x1,right+4), y1:Math.min(y1,bottom+4)};
}
