// Image writeback (station 5, aggregated ledger row B4): JPG/PNG shape masks
// — rectangle / ellipse — with an adjustable redaction color.
//
// 参考机制（抄机制不抄码）：
//   形状遮罩：JPG/PNG 矩形/椭圆遮罩——图像没有文本层，遮罩区域由调用方
//   以像素坐标框给出（感知波产框：人脸/签名/印章/OCR span）。
//   色可调：#RRGGBB（参考方 CLI --redaction-color 口径），缺省黑。
//   不可逆声明：涂盖色块烧进像素本体——像素级写死，不叠层不留可还原
//   通道，回执按类型级声明 reversible=false（与引擎遮轨同口径：还原只
//   恢复保留的代号，不能逆向恢复已涂盖的内容）。
//
// 实现走 sharp（票面 sharp/jimp 候选取 sharp：N-API 预编译在 node 26 ABI
// 稳定、libvips 解码快、JPEG/PNG 双格式）：解码为原始像素 → 逐像素填色
// （矩形=框内全填；椭圆=内切椭圆逐像素判定 ((px+0.5-cx)/rx)²+((py+0.5-cy)/ry)²≤1，
// 不走 SVG 合成以避免边界抗锯齿羽化——脱敏要的是实心覆盖不是视觉过渡）
// → 按原格式回编。JPEG 回编在遮罩外像素有量化漂移（0.85 口径实测通道
// ≤8），回执带 jpegQuality 如实声明；PNG 回编无损、框外逐字节不变。
// sharp 重编码默认剥离 EXIF/元数据（probe 实证），回执 metadataStripped
// 如实声明。
//
// Fail-closed：非 JPG/PNG 具名 image_unsupported_format；非 8 位深度具名
// image_unsupported_depth；非法色值具名 image_bad_color；无效/不可达框具名
// image_bad_box（越出画布的框夹取交集，空交集才报错——UI 拖拽越界是常态）。
// 非感知色彩空间（CMYK 扫描件）转 srgb 处理，回执 space 如实记录。

import sharp from "sharp";

export type ImageMaskShape = "rect" | "ellipse";

/** 像素坐标框（左上原点，x 右 y 下）；shape 定覆盖形状。 */
export interface ImageMaskBox {
  x: number;
  y: number;
  width: number;
  height: number;
  shape: ImageMaskShape;
}

export interface ImageMaskOptions {
  /** 遮盖色 "#RRGGBB"（参考口径 --redaction-color）。缺省 "#000000"。 */
  color?: string;
  /** JPEG 输出质量（0-100，参考口径 85=0.85）；PNG 无此项。 */
  jpegQuality?: number;
}

export interface ImageMaskReceipt {
  format: "jpeg" | "png";
  width: number;
  height: number;
  channels: number;
  /** 处理像素所在色彩空间（srgb 原生或转换而来；b-w=灰度）。 */
  space: string;
  /** 归一化后实际落进像素的色值（小写 #rrggbb）。 */
  color: string;
  boxesApplied: number;
  boxesByShape: { rect: number; ellipse: number };
  /** 实际写色的像素数（框越界按夹取后的交集计）。 */
  maskedPixels: number;
  /** jpeg 输出的量化质量；png 恒 null。 */
  jpegQuality: number | null;
  /** 重编码剥离 EXIF/元数据（sharp 缺省行为，实证口径）。 */
  metadataStripped: boolean;
  /** 类型级不可逆声明：涂盖烧进像素，无可还原通道。 */
  reversible: false;
}

export interface ScrubImageResult {
  image: Uint8Array;
  writeback: ImageMaskReceipt;
}

const HEX_COLOR = /^#([0-9a-fA-F]{6})$/;
const JPEG_DEFAULT_QUALITY = 85;

function parseHexColor(input: string): { r: number; g: number; b: number; normalized: string } {
  const match = HEX_COLOR.exec(input);
  if (match === null) throw new Error(`image_bad_color:${input}`);
  const hex = match[1]!;
  const value = Number.parseInt(hex, 16);
  const rgb = { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff };
  return { ...rgb, normalized: `#${hex.toLowerCase()}` };
}

// 灰度通道的遮盖色 = 感知亮度（ITU-R BT.601 口径），与彩色通道写法一致。
function lumaOf(rgb: { r: number; g: number; b: number }): number {
  return Math.round(0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b);
}

interface IntegerBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function clampBounds(box: ImageMaskBox, width: number, height: number): IntegerBounds {
  for (const value of [box.x, box.y, box.width, box.height]) {
    if (!Number.isFinite(value)) throw new Error("image_bad_box:non-finite-coordinate");
  }
  if (!(box.width > 0) || !(box.height > 0)) throw new Error("image_bad_box:non-positive-size");
  const x0 = Math.max(0, Math.min(width, Math.floor(box.x)));
  const y0 = Math.max(0, Math.min(height, Math.floor(box.y)));
  const x1 = Math.max(0, Math.min(width, Math.ceil(box.x + box.width)));
  const y1 = Math.max(0, Math.min(height, Math.ceil(box.y + box.height)));
  if (x1 <= x0 || y1 <= y0) throw new Error("image_bad_box:outside-canvas");
  return { x0, y0, x1, y1 };
}

/** 椭圆覆盖判定：像素中心 (px+0.5, py+0.5) 落在内切椭圆内（实心，无羽化）。 */
function insideEllipse(px: number, py: number, box: ImageMaskBox): boolean {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const rx = box.width / 2;
  const ry = box.height / 2;
  const dx = (px + 0.5 - cx) / rx;
  const dy = (py + 0.5 - cy) / ry;
  return dx * dx + dy * dy <= 1;
}

function maskPixel(
  data: Buffer,
  index: number,
  channels: number,
  rgb: { r: number; g: number; b: number },
): void {
  if (channels >= 3) {
    data[index] = rgb.r;
    data[index + 1] = rgb.g;
    data[index + 2] = rgb.b;
    return;
  }
  // 1ch=灰度（b-w 钉死后 raw 唯一低于 3 通道的形态）：写灰度位。
  data[index] = lumaOf(rgb);
}

/** 遮罩 JPG/PNG（台账 B4）：矩形/椭圆+色可调，涂盖烧进像素（不可逆）。 */
export async function scrubImageBuffer(
  input: Uint8Array,
  boxes: readonly ImageMaskBox[],
  options: ImageMaskOptions = {},
): Promise<ScrubImageResult> {
  const color = parseHexColor(options.color ?? "#000000");
  const meta = await sharp(input).metadata();
  if (meta.format !== "jpeg" && meta.format !== "png") {
    throw new Error(`image_unsupported_format:${meta.format ?? "unknown"}`);
  }
  if (meta.width === undefined || meta.height === undefined) {
    throw new Error("image_unsupported_format:no-dimensions");
  }
  if (meta.depth !== undefined && meta.depth !== "uchar") {
    throw new Error(`image_unsupported_depth:${meta.depth}`);
  }

  // 非 srgb/b-w 空间（CMYK 扫描件等）先转 srgb 再进像素流程，回执如实记录。
  // b-w 输入必须显式钉 b-w 色彩空间——sharp 的 raw 解码缺省把灰度升为 3 通道
  // sRGB（2026-11-30 复验实证），不钉则回执 channels 与 space 自相矛盾。
  const nativeSpace = meta.space === "srgb" || meta.space === "b-w";
  const space = nativeSpace ? (meta.space ?? "srgb") : "srgb";
  const pipeline =
    meta.space === "b-w"
      ? sharp(input).toColourspace("b-w")
      : nativeSpace
        ? sharp(input)
        : sharp(input).toColourspace("srgb");
  const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });

  let maskedPixels = 0;
  const boxesByShape = { rect: 0, ellipse: 0 };
  for (const box of boxes) {
    const bounds = clampBounds(box, meta.width, meta.height);
    for (let py = bounds.y0; py < bounds.y1; py += 1) {
      for (let px = bounds.x0; px < bounds.x1; px += 1) {
        if (box.shape === "ellipse" && !insideEllipse(px, py, box)) continue;
        maskPixel(data, (py * info.width + px) * info.channels, info.channels, color);
        maskedPixels += 1;
      }
    }
    boxesByShape[box.shape] += 1;
  }

  // 重编码面同样钉灰度：sharp 从 1 通道 raw 构建时缺省仍按 srgb 出 3 通道
  // 文件（2026-12-01 复验实证——0a3f55b 只钉了解码面，重编码面漏钉导致
  // 回执 channels=1/b-w 与输出 3ch sRGB 自相矛盾），b-w 输入在重编码链上
  // 显式钉 b-w，输出文件才是真单通道灰度。
  const rawPixels = { width: info.width, height: info.height, channels: info.channels };
  let reencodePipeline = sharp(data, { raw: rawPixels });
  if (space === "b-w") reencodePipeline = reencodePipeline.toColourspace("b-w");
  const image = await (meta.format === "jpeg"
    ? reencodePipeline.jpeg({ quality: options.jpegQuality ?? JPEG_DEFAULT_QUALITY })
    : reencodePipeline.png()).toBuffer();

  return {
    image,
    writeback: {
      format: meta.format,
      width: info.width,
      height: info.height,
      channels: info.channels,
      space,
      color: color.normalized,
      boxesApplied: boxesByShape.rect + boxesByShape.ellipse,
      boxesByShape,
      maskedPixels,
      jpegQuality: meta.format === "jpeg" ? (options.jpegQuality ?? JPEG_DEFAULT_QUALITY) : null,
      metadataStripped: true,
      reversible: false,
    },
  };
}
