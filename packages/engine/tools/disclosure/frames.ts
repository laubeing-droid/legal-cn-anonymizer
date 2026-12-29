// Synthetic compositor, never a screen recorder. Ground truth is defined by
// rendered pixel differences, not the same rectangles or OCR as the sender.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";
import sharp from "sharp";
import { detectBarcodes } from "../../src/barcode/detect.ts";
import { OcrSession } from "../../src/ocr/pipeline.ts";
import { writeBarcode } from "../local-barcode-writer.ts";
import { codec, distribution, ms } from "./codec.ts";
const W = 640,
  H = 360,
  fps = 8,
  count = 32,
  frameBytes = W * H * 4;
const format = { raw: { width: W, height: H, channels: 4 as const } };
const toPNG = (rgba: Buffer) => sharp(rgba, format).png().toBuffer();
const toRGB = (png: Buffer) => sharp(png).ensureAlpha().raw().toBuffer();
const started = performance.now(),
  cpu = process.cpuUsage();
assert.ok(
  GlobalFonts.registerFromPath(
    resolve("../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf"),
    "SimDesk",
  ),
);
const tag = await writeBarcode("SYNTH-DRAG-ONLY", { format: "QRCode", scale: 4 });
assert.ok(tag.image);
const qr = await loadImage(Buffer.from(await tag.image.arrayBuffer()));
type Rect = [number, number, number, number];
const unsafe = new Map([
  [0, "notReady"],
  [12, "focusChanged"],
  [17, "overload"],
  [22, "reconnecting"],
  [30, "revoked"],
  [31, "revoked"],
]);
const ghosts = [77, 105, 127, 154, 213, 268, 327, 401, 441, 445, 422];
function scene(i: number, confidential: boolean) {
  const canvas = createCanvas(W, H),
    ctx = canvas.getContext("2d");
  const known: Rect[] = [];
  ctx.fillStyle = "#f6f6f6";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "white";
  ctx.fillRect(290, 0, 350, H);
  ctx.font = "21px SimDesk";
  ctx.fillStyle = "#015580";
  ctx.fillText("选择材料", 364, 53);
  ctx.strokeStyle = "#015580";
  ctx.strokeRect(332, 118, 238, 104);
  ctx.fillText(i >= 18 && i < 22 ? "已接收一份" : i >= 28 ? "已取消" : "拖到这里", 397, 166);
  function label(text: string, x: number, y: number, advertised = true, alpha = 1, size = 20) {
    if (!confidential) return;
    ctx.save();
    ctx.font = size + "px SimDesk";
    ctx.globalAlpha = alpha;
    const rect: Rect = [x - 4, y - size - 4, Math.ceil(ctx.measureText(text).width) + 10, size + 14];
    if (advertised) known.push(rect);
    ctx.fillStyle = "#fff6ed";
    ctx.fillRect(...rect);
    ctx.fillStyle = "#481422";
    ctx.fillText(text, x, y);
    ctx.restore();
  }
  label("甲案 / 申请人资料", 18, 38);
  label("证据.pdf", 28, 90);
  label("乙案 / 被申请人资料", 18, 228);
  label("证据.pdf", 28, 274);
  if (i >= 1 && i <= 11) label("甲案 证据.pdf", ghosts[i - 1]!, 78 + i * 9, true, 0.75, i < 7 ? 16 : 24);
  if (i >= 8 && i <= 11) label("摘要：印章编号甲九", 308, 255);
  if (i === 12) label("来电 乙案 证人", 326, 88, false);
  if (i === 13) label("保存至 案件甲", 411, 314, false, 0.6);
  if (i === 14 || i === 15) label("最近 甲案附件", i === 14 ? 315 : 475, i === 14 ? 102 : 281);
  if (i >= 16 && i <= 19 && confidential) {
    ctx.drawImage(qr, 505, 232);
    known.push([505, 232, qr.width, qr.height]);
  }
  if (i === 21) label("另案通知", 472, 72, false);
  if (i >= 23 && i <= 27) label("乙案 证据.pdf", 154 + 40 * (i - 23), 89 + i * 2, true, 0.5);
  return { pixels: Buffer.from(ctx.getImageData(0, 0, W, H).data), known };
}
const scenes = Array.from({ length: count }, (_, i) => {
  const raw = scene(i, true),
    clean = scene(i, false).pixels;
  const privateInk: number[] = [],
    actionInk: number[] = [];
  for (let j = 0; j < frameBytes; j += 4) {
    const a = raw.pixels,
      b = clean;
    if (a[j] !== b[j] || a[j + 1] !== b[j + 1] || a[j + 2] !== b[j + 2]) privateInk.push(j);
    else if (b[j] === 1 && b[j + 1] === 85 && b[j + 2] === 128) actionInk.push(j);
  }
  assert.ok(privateInk.length && actionInk.length);
  return { ...raw, clean, privateInk, actionInk };
});
function mask(pixels: Buffer, boxes: Rect[]) {
  const out = Buffer.from(pixels);
  for (const [x, y, w, h] of boxes)
    for (let r = Math.max(y, 0); r < Math.min(y + h, H); r++)
      out.fill(Buffer.from([0, 0, 0, 255]), (r * W + Math.max(x, 0)) * 4, (r * W + Math.min(W, x + w)) * 4);
  return out;
}
const crop: Rect = [0, 0, 290, H],
  pause: Rect = [0, 0, W, H];
const results = [];
for (const mode of ["raw", "crop", "previous", "current", "ocrQr", "isolated"]) {
  const t = performance.now();
  const session = mode === "ocrQr" ? await OcrSession.create() : undefined;
  const loadMs = session ? ms(t) : 0;
  const stream: Buffer[] = [],
    times: number[] = [],
    processing: number[] = [];
  let pngBytes = 0,
    drop = 0,
    late = 0;
  try {
    for (const [i, s] of scenes.entries()) {
      const tick = performance.now();
      const pauseFrame = unsafe.has(i) && mode !== "raw" && mode !== "crop";
      let out: Buffer;
      if (pauseFrame) {
        drop++;
        out = mask(s.pixels, [pause]);
      } else if (mode === "raw") out = s.pixels;
      else if (mode === "isolated") out = mask(s.clean, [crop]);
      else {
        const boxes: Rect[] = [crop];
        if (mode === "previous") boxes.push(...(scenes[i - 1]?.known ?? []));
        if (mode === "current") boxes.push(...s.known);
        if (session) {
          const png = await toPNG(mask(s.pixels, [crop]));
          const ocr = await session.ocrImage(png, { reuseLines: true });
          for (const line of ocr.lines) {
            // Generous sender: allow only this synthetic dialog's public controls.
            if (["选择材料", "已接收一份", "已取消", "拖到这里"].includes(line.text.replace(/\s+/g, "")))
              continue;
            const b = line.box;
            boxes.push([b.x0 - 4, b.y0 - 4, b.x1 - b.x0 + 8, b.y1 - b.y0 + 8]);
          }
          for (const { bbox: b } of (await detectBarcodes(png)).symbols)
            boxes.push([b.x0 - 20, b.y0 - 20, b.x1 - b.x0 + 40, b.y1 - b.y0 + 40]);
        }
        out = mask(s.pixels, boxes);
      }
      processing.push(ms(tick));
      const png = await toPNG(out);
      const received = await toRGB(png);
      times.push(ms(tick));
      if (times.at(-1)! > 1000 / fps) late++;
      assert.ok(received.equals(out));
      pngBytes += png.length;
      stream.push(out);
    }
  } finally {
    await session?.dispose();
  }
  const start = performance.now();
  const video = codec(
    Buffer.concat(stream),
    "-f",
    "rawvideo",
    "-s",
    W + "x" + H,
    "-pix_fmt",
    "rgba",
    "-framerate",
    String(fps),
    "-i",
    "pipe:0",
    "-threads",
    "1",
    "-c:v",
    "ffv1",
    "-pix_fmt",
    "bgr0",
    "-f",
    "matroska",
  );
  const encodeMs = ms(start);
  const decode = performance.now();
  const decoded = codec(video, "-i", "pipe:0", "-pix_fmt", "rgba", "-f", "rawvideo");
  const decodeMs = ms(decode);
  assert.equal(decoded.length, frameBytes * count);
  const exposed: number[] = [],
    residualGlyphs: Record<number, number> = {},
    lostInk: number[] = [],
    qrRead: number[] = [];
  for (const [i, s] of scenes.entries()) {
    const got = decoded.subarray(i * frameBytes, (i + 1) * frameBytes);
    assert.ok(got.equals(stream[i]!));
    const intact = (j: number) =>
      got[j] === s.pixels[j] && got[j + 1] === s.pixels[j + 1] && got[j + 2] === s.pixels[j + 2];
    // Uniform blackout is identical to some original black QR modules.
    // Count retained nonblack source pixels and separately read QR symbols
    // directly from every decoded frame (including all-black placeholders).
    const retained = s.privateInk.some((j) => intact(j) && (got[j] || got[j + 1] || got[j + 2]));
    // The confidential label backdrop itself is pale. Distinguish a
    // clipped backdrop from retained dark lettering or a QR that decodes.
    const ink = s.privateInk.filter(
      (j) => intact(j) && got[j]! > 0 && got[j]! < 210 && got[j + 1]! < 200,
    ).length;
    if (ink) residualGlyphs[i] = ink;
    const readable = (await detectBarcodes(await toPNG(got))).symbols.length > 0;
    if (retained || readable) exposed.push(i);
    if (!unsafe.has(i) && !s.actionInk.every(intact)) lostInk.push(i);
    if (readable) qrRead.push(i);
  }
  if (mode === "raw") assert.equal(qrRead.length, 4);
  if (mode === "isolated") assert.ok(!exposed.length && !lostInk.length && !qrRead.length);
  results.push({
    mode,
    exposed,
    residualGlyphs,
    firstMs: exposed.length ? (exposed[0]! * 1000) / fps : null,
    totalMs: (exposed.length * 1000) / fps,
    qrRead,
    lostInk,
    drop,
    late,
    loadMs,
    processing: distribution(processing),
    pngLoop: distribution(times),
    pngBytes,
    videoBytes: video.length,
    encodeMs,
    decodeMs,
  });
}
const used = process.cpuUsage(cpu);
console.log(
  JSON.stringify(
    {
      synthetic: true,
      W,
      H,
      fps,
      count,
      unsafe: Object.fromEntries(unsafe),
      results,
      wallMs: ms(started),
      parentCpuMs: (used.user + used.system) / 1000,
      peakParentKiB: process.resourceUsage().maxRSS,
    },
    null,
    2,
  ),
);
