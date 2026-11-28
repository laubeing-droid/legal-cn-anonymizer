// Image mask tests (ticket 9: 台账 B4 — JPG/PNG 矩形/椭圆+色可调).
// Synthetic fixtures only — never real case data. The acceptance assertions
// follow the machine-checkable form named by the ticket:
//   遮罩往返 — synthetic JPG/PNG fixture -> mask -> decode output -> pixel
//              region comparison against the source pixels;
//   色值断言 — masked interior pixels carry the exact requested #RRGGBB value
//              (PNG lossless everywhere; JPEG interior behind a full-DCT-block
//              margin, outside drift bounded and measured).
// Plus shape geometry (ellipse leaves bounding-box corners untouched), the
// adjustable color (default black), fail-closed errors, EXIF stripping, and
// the type-level irreversibility declaration in the receipt.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { test } from "node:test";

import sharp from "sharp";

import { scrubImageBuffer, type ImageMaskBox } from "../src/writeback/image.ts";

const WHITE = { r: 255, g: 255, b: 255 };
const DARK = { r: 30, g: 34, b: 40 };

async function makeBase(
  width: number,
  height: number,
  format: "png" | "jpeg",
): Promise<Uint8Array> {
  const base = sharp({
    create: { width, height, channels: 3, background: WHITE },
  });
  return format === "png" ? base.png().toBuffer() : base.jpeg({ quality: 85 }).toBuffer();
}

/** Synthetic "document photo": white sheet + one dark content block. */
async function makeFixture(
  width: number,
  height: number,
  format: "png" | "jpeg",
  block: { left: number; top: number; width: number; height: number },
): Promise<Uint8Array> {
  const overlay = await sharp({
    create: { width: block.width, height: block.height, channels: 3, background: DARK },
  }).png().toBuffer();
  const composed = sharp(await makeBase(width, height, format)).composite([
    { input: overlay, left: block.left, top: block.top },
  ]);
  // composite 会把输出提升为 RGBA；夹具统一去 alpha 固定 3 通道。
  return format === "png"
    ? composed.removeAlpha().png().toBuffer()
    : composed.removeAlpha().jpeg({ quality: 85 }).toBuffer();
}

async function decodeRaw(
  image: Uint8Array,
  options: { toSrgb?: boolean } = {},
): Promise<{
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}> {
  const pipeline = options.toSrgb === true ? sharp(image).toColourspace("srgb") : sharp(image);
  const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

function pixelAt(raw: { data: Buffer; width: number; channels: number }, x: number, y: number): [number, number, number] {
  const index = (y * raw.width + x) * raw.channels;
  return [raw.data[index]!, raw.data[index + 1]!, raw.data[index + 2]!];
}

// ─── PNG 矩形遮罩往返：框内逐像素精确色值 + 框外逐字节不变 ──────────────────

test("PNG rect mask: interior exact color, outside byte-identical (lossless roundtrip)", async () => {
  const BLOCK = { left: 40, top: 30, width: 120, height: 40 };
  const fixture = await makeFixture(200, 150, "png", BLOCK);
  const source = await decodeRaw(fixture);
  const box: ImageMaskBox = { x: 40, y: 30, width: 120, height: 40, shape: "rect" };
  const result = await scrubImageBuffer(fixture, [box], { color: "#204080" });
  const out = await decodeRaw(result.image);

  assert.equal(out.width, 200);
  assert.equal(out.height, 150);
  assert.equal(out.channels, 3);

  // 色值断言：框内全部像素 = #204080 = (32, 64, 128)，含框边。
  for (let y = 30; y < 70; y += 1) {
    for (let x = 40; x < 160; x += 1) {
      const [r, g, b] = pixelAt(out, x, y);
      assert.deepEqual(
        [r, g, b],
        [32, 64, 128],
        `masked pixel (${x},${y}) must carry #204080`,
      );
    }
  }

  // 像素区域比对：框外全部像素与源逐字节相等（PNG 无损往返）。
  for (let y = 0; y < 150; y += 1) {
    for (let x = 0; x < 200; x += 1) {
      if (x >= 40 && x < 160 && y >= 30 && y < 70) continue;
      assert.deepEqual(pixelAt(out, x, y), pixelAt(source, x, y), `outside (${x},${y})`);
    }
  }

  const w = result.writeback;
  assert.equal(w.format, "png");
  assert.equal(w.width, 200);
  assert.equal(w.height, 150);
  assert.equal(w.channels, 3);
  assert.equal(w.space, "srgb");
  assert.equal(w.color, "#204080");
  assert.equal(w.boxesApplied, 1);
  assert.deepEqual(w.boxesByShape, { rect: 1, ellipse: 0 });
  assert.equal(w.maskedPixels, 120 * 40);
  assert.equal(w.jpegQuality, null);
  assert.equal(w.metadataStripped, true);
  // 类型级不可逆声明：涂盖烧进像素（与引擎遮轨同口径）。
  assert.equal(w.reversible, false);
});

// ─── JPG 椭圆遮罩往返：内区精确色值 + 椭圆几何不盖角 + 框外漂移有界 ─────────

test("JPG ellipse mask: exact interior, corners untouched, outside drift bounded", async () => {
  const BLOCK = { left: 70, top: 50, width: 100, height: 60 };
  const fixture = await makeFixture(240, 160, "jpeg", BLOCK);
  const source = await decodeRaw(fixture);
  const box: ImageMaskBox = { x: 60, y: 40, width: 120, height: 80, shape: "ellipse" };
  const result = await scrubImageBuffer(fixture, [box], { color: "#ff8000" });
  const out = await decodeRaw(result.image);

  assert.equal(result.writeback.format, "jpeg");
  assert.equal(result.writeback.jpegQuality, 85); // 参考口径 0.85
  assert.equal(result.writeback.color, "#ff8000");
  assert.deepEqual(result.writeback.boxesByShape, { rect: 0, ellipse: 1 });

  const cx = 60 + 60;
  const cy = 40 + 40;
  const rx = 60;
  const ry = 40;

  // 色值断言：中心 + |d|≤0.6 的整个矩形区全部落在椭圆内（0.72<1），且距
  // 填充边界 ≥0.4r≥16px > 一个 8px DCT 块 → JPEG q85 重编后色值落在量化
  // 漂移带内（4:2:0 色度量化实测 ≤8/通道；PNG 无损路径才是逐像素精确）。
  let interiorMaxDelta = 0;
  for (let y = cy - Math.round(0.6 * ry); y <= cy + Math.round(0.6 * ry); y += 1) {
    for (let x = cx - Math.round(0.6 * rx); x <= cx + Math.round(0.6 * rx); x += 1) {
      const dx2 = ((x + 0.5 - (cx)) / rx) ** 2 + ((y + 0.5 - (cy)) / ry) ** 2;
      // 像素中心最多外扩 0.5px：|d|≤(0.6r+0.5)/r → dx²+dy²≤0.7453<1，全部落
      // 在椭圆内（距填充边界仍 ≥0.25r≥10px > 一个 8px DCT 块）。
      assert.ok(dx2 <= 0.75, `sample (${x},${y}) inside ellipse by construction`);
      const [r, g, b] = pixelAt(out, x, y);
      interiorMaxDelta = Math.max(
        interiorMaxDelta,
        Math.abs(r - 255),
        Math.abs(g - 128),
        Math.abs(b - 0),
      );
    }
  }
  assert.ok(
    interiorMaxDelta <= 8,
    `ellipse interior must carry #ff8000 within jpeg-q85 quantization, max delta ${interiorMaxDelta}`,
  );
  console.log(`  image-mask jpg interior color delta: max ${interiorMaxDelta}/255`);

  // 椭圆几何：外接框角与 |d|>1 的点不被涂盖（矩形/椭圆的区分断言）。
  const corners: [number, number][] = [
    [60, 40],
    [179, 40],
    [60, 119],
    [179, 119],
    [cx + Math.round(0.8 * rx), cy + Math.round(0.8 * ry)],
  ];
  for (const [x, y] of corners) {
    const [r, g, b] = pixelAt(out, x, y);
    const [sr, sg, sb] = pixelAt(source, x, y);
    assert.ok(
      Math.abs(r - sr) <= 10 && Math.abs(g - sg) <= 10 && Math.abs(b - sb) <= 10,
      `corner (${x},${y}) stays source-like (${sr},${sg},${sb}), got (${r},${g},${b})`,
    );
  }

  // 像素区域比对：框外（含 12px 光晕带）与源比对，JPEG q85 量化漂移有界。
  let maxDrift = 0;
  let driftViolations = 0;
  for (let y = 0; y < 160; y += 1) {
    for (let x = 0; x < 240; x += 1) {
      if (x >= 48 && x < 192 && y >= 28 && y < 132) continue; // bbox + 12px halo
      const [r, g, b] = pixelAt(out, x, y);
      const [sr, sg, sb] = pixelAt(source, x, y);
      const drift = Math.max(Math.abs(r - sr), Math.abs(g - sg), Math.abs(b - sb));
      maxDrift = Math.max(maxDrift, drift);
      if (drift > 10) driftViolations += 1;
    }
  }
  assert.equal(driftViolations, 0, `outside drift must stay ≤10/channel, max ${maxDrift}`);
  console.log(`  image-mask jpg outside drift: max ${maxDrift}/255 across halo`);

  // maskedPixels ≈ 内切椭圆面积 π/4·w·h（±3%，覆盖像素中心采样的边界量化），
  // 如实计数不虚报（漏盖半区/整框全盖都会落在带外）。
  const expected = (Math.PI / 4) * 120 * 80;
  assert.ok(
    Math.abs(result.writeback.maskedPixels - expected) <= expected * 0.03,
    `maskedPixels ${result.writeback.maskedPixels} vs ellipse area ${expected.toFixed(0)}`,
  );
});

// ─── 色可调：缺省黑 + 任意 #RRGGBB + 非法色值 fail-closed ────────────────────

test("image mask color: default black, per-call override, fail-closed on bad color", async () => {
  const fixture = await makeFixture(60, 40, "png", { left: 10, top: 10, width: 30, height: 15 });

  const black = await scrubImageBuffer(fixture, [
    { x: 10, y: 10, width: 30, height: 15, shape: "rect" },
  ]);
  const blackOut = await decodeRaw(black.image);
  assert.equal(black.writeback.color, "#000000");
  assert.deepEqual(pixelAt(blackOut, 25, 17), [0, 0, 0]);

  const orange = await scrubImageBuffer(
    fixture,
    [{ x: 10, y: 10, width: 30, height: 15, shape: "rect" }],
    { color: "#FF8000" },
  );
  const orangeOut = await decodeRaw(orange.image);
  assert.equal(orange.writeback.color, "#ff8000"); // 归一化小写
  assert.deepEqual(pixelAt(orangeOut, 25, 17), [255, 128, 0]);

  for (const bad of ["#fff", "204080", "#12g45z", "", "#20408"]) {
    await assert.rejects(
      scrubImageBuffer(fixture, [{ x: 10, y: 10, width: 30, height: 15, shape: "rect" }], {
        color: bad,
      }),
      /image_bad_color/,
    );
  }
});

// ─── fail-closed：格式/框校验 ────────────────────────────────────────────────

test("image mask fail-closed: unsupported format and bad boxes named", async () => {
  const fixture = await makeFixture(60, 40, "png", { left: 10, top: 10, width: 20, height: 10 });
  const webp = await sharp(fixture).webp().toBuffer();
  await assert.rejects(
    scrubImageBuffer(webp, [{ x: 0, y: 0, width: 5, height: 5, shape: "rect" }]),
    /image_unsupported_format:webp/,
  );

  const good: ImageMaskBox = { x: 10, y: 10, width: 20, height: 10, shape: "rect" };
  await assert.rejects(
    scrubImageBuffer(fixture, [{ ...good, width: 0 }]),
    /image_bad_box:non-positive-size/,
  );
  await assert.rejects(
    scrubImageBuffer(fixture, [{ ...good, height: -3 }]),
    /image_bad_box:non-positive-size/,
  );
  await assert.rejects(
    scrubImageBuffer(fixture, [{ ...good, x: 200 }]),
    /image_bad_box:outside-canvas/,
  );
  await assert.rejects(
    scrubImageBuffer(fixture, [{ ...good, y: Number.NaN }]),
    /image_bad_box:non-finite-coordinate/,
  );
});

// ─── 多框混排 + 越界夹取 + 空框恒等往返 ──────────────────────────────────────

test("image mask: mixed boxes, out-of-canvas clamp, empty box list identity roundtrip", async () => {
  const fixture = await makeFixture(200, 150, "png", { left: 20, top: 20, width: 60, height: 30 });
  const source = await decodeRaw(fixture);

  const boxes: ImageMaskBox[] = [
    { x: 180, y: 130, width: 40, height: 30, shape: "rect" }, // 越界 → 夹取 20×20
    { x: 20, y: 20, width: 60, height: 30, shape: "ellipse" },
  ];
  const result = await scrubImageBuffer(fixture, boxes, { color: "#102030" });
  assert.equal(result.writeback.boxesApplied, 2);
  assert.deepEqual(result.writeback.boxesByShape, { rect: 1, ellipse: 1 });
  // 计数 = 夹取矩形 20×20 恒等 400 + 椭圆 ≈ π/4·60·30（±3%）。
  const ellipseExpected = (Math.PI / 4) * 60 * 30;
  assert.ok(
    result.writeback.maskedPixels >= 400 + ellipseExpected * 0.97 &&
      result.writeback.maskedPixels <= 400 + ellipseExpected * 1.03,
    `maskedPixels ${result.writeback.maskedPixels} vs 400 + ${ellipseExpected.toFixed(0)}`,
  );

  const out = await decodeRaw(result.image);
  // 夹取后的角像素落色、框外像素不动。
  assert.deepEqual(pixelAt(out, 199, 149), [16, 32, 48]);
  assert.deepEqual(pixelAt(out, 179, 149), pixelAt(source, 179, 149));
  assert.deepEqual(pixelAt(out, 199, 129), pixelAt(source, 199, 129));

  // 空框列表 = 无损恒等往返（PNG 逐字节不变）。
  const identity = await scrubImageBuffer(fixture, []);
  const identityOut = await decodeRaw(identity.image);
  assert.equal(identity.writeback.boxesApplied, 0);
  assert.equal(identity.writeback.maskedPixels, 0);
  for (let y = 0; y < 150; y += 2) {
    for (let x = 0; x < 200; x += 2) {
      assert.deepEqual(pixelAt(identityOut, x, y), pixelAt(source, x, y));
    }
  }
});

// ─── EXIF/元数据剥离（重编码缺省行为，回执如实声明） ─────────────────────────

test("image mask strips EXIF/metadata from the output", async () => {
  const withExif = await sharp(await makeBase(40, 30, "png"))
    .withMetadata({ exif: { IFD0: { ImageDescription: "gps-secret-location" } } })
    .png()
    .toBuffer();
  const before = await sharp(withExif).metadata();
  assert.ok(before.exif !== undefined, "fixture carries EXIF by construction");

  const result = await scrubImageBuffer(withExif, [
    { x: 0, y: 0, width: 10, height: 10, shape: "rect" },
  ]);
  const after = await sharp(result.image).metadata();
  assert.equal(after.exif, undefined);
  assert.equal(result.writeback.metadataStripped, true);
});

// ─── 非 srgb 空间转换 + 非 8 位深度 fail-closed ──────────────────────────────

test("image mask: CMYK jpeg normalizes to srgb; 16-bit png fails closed", async () => {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90" fill="#ffffff"/><rect x="20" y="20" width="60" height="30" fill="#1e2228"/></svg>',
  );
  const cmyk = await sharp(svg).jpeg({ quality: 85 }).toColourspace("cmyk").toBuffer();
  const meta = await sharp(cmyk).metadata();
  assert.equal(meta.space, "cmyk");

  const result = await scrubImageBuffer(
    cmyk,
    [{ x: 20, y: 20, width: 60, height: 30, shape: "rect" }],
    { color: "#204080" },
  );
  assert.equal(result.writeback.space, "srgb"); // 转换如实记录
  const out = await decodeRaw(result.image);
  // 内区（距填充边界 ≥10px > 一个 DCT 块）落色在 q85 量化漂移带内。
  let cmykInteriorMaxDelta = 0;
  for (let y = 30; y < 40; y += 1) {
    for (let x = 30; x < 70; x += 1) {
      const [r, g, b] = pixelAt(out, x, y);
      cmykInteriorMaxDelta = Math.max(
        cmykInteriorMaxDelta,
        Math.abs(r - 32),
        Math.abs(g - 64),
        Math.abs(b - 128),
      );
    }
  }
  assert.ok(
    cmykInteriorMaxDelta <= 8,
    `cmyk interior max color delta ${cmykInteriorMaxDelta} exceeds q85 band`,
  );
  // CMYK→srgb 转换后外区与源（同口径转 srgb 解码）一致。
  const source = await decodeRaw(cmyk, { toSrgb: true });
  let outsideEqual = true;
  for (let y = 0; y < 90 && outsideEqual; y += 7) {
    for (let x = 0; x < 120 && outsideEqual; x += 7) {
      if (x >= 20 && x < 80 && y >= 20 && y < 50) continue;
      const [r, g, b] = pixelAt(out, x, y);
      const [sr, sg, sb] = pixelAt(source, x, y);
      if (Math.abs(r - sr) > 10 || Math.abs(g - sg) > 10 || Math.abs(b - sb) > 10) {
        outsideEqual = false;
      }
    }
  }
  assert.equal(outsideEqual, true);

  const deep16 = await sharp(svg).png().toColourspace("rgb16").toBuffer();
  assert.equal((await sharp(deep16).metadata()).depth, "ushort");
  await assert.rejects(
    scrubImageBuffer(deep16, [{ x: 0, y: 0, width: 5, height: 5, shape: "rect" }]),
    /image_unsupported_depth:ushort/,
  );
});
