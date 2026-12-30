// Ticket 20 acceptance (ledger A7 "视觉：二维码/条码"): synthetic QR/barcode
// images — encode/decode roundtrip identity through the ticket's pinned
// zxing-wasm@3.1.8, page-level detection with GT-box agreement, multi-symbol
// and symbology-filter recall, the inverted-reflectance recall knob, and the
// redaction kill measured by an actual decode attempt on the masked output
// (default reader options AND the generous recall knobs — the "undecodable"
// claim is measured, never assumed). Zero real-case pixels; every payload is
// an obviously synthetic fixture string.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { writeBarcode } from "../tools/local-barcode-writer.ts";
import { readBarcodes } from "zxing-wasm/reader";
import { detectBarcodes } from "../src/barcode/detect.ts";
import { scrubImageBarcodes } from "../src/barcode/redact.ts";

async function pngOf(text: string, format: string, scale = 4): Promise<Buffer> {
  const w = await writeBarcode(text, { format, scale });
  assert.equal(w.error, "", `writer error for ${format}: ${w.error}`);
  assert.ok(w.image !== null, `writer returned no image for ${format}`);
  return Buffer.from(await new Uint8Array(await w.image.arrayBuffer()));
}

async function pixelAt(
  image: Uint8Array,
  x: number,
  y: number,
): Promise<[number, number, number]> {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
}

async function pageWith(
  parts: { png: Buffer; left: number; top: number }[],
  width: number,
  height: number,
): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: "#ffffff" } })
    .composite(parts.map((part) => ({ input: part.png, left: part.left, top: part.top })))
    .png()
    .toBuffer();
}

function iou(
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number },
): number {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const union =
    (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return union > 0 ? inter / union : 0;
}

const QR_PAYLOAD = "SYN-TICKET20-律隐合成-QR-ABC123";

// Standalone symbols + their placements. GT bbox on a page = the standalone
// symbol's own decoded bbox shifted by the composite offset.
const PLACEMENT = { left: 540, top: 80 };
const qrPng = await pngOf(QR_PAYLOAD, "QRCode");
const qrStandalone = await detectBarcodes(new Uint8Array(qrPng));
assert.equal(qrStandalone.symbols.length, 1, "standalone QR fixture must decode");
const qrBboxStandalone = qrStandalone.symbols[0]!.bbox;

const pageQr = await pageWith([{ png: qrPng, ...PLACEMENT }], 800, 1100);
const gtQrPage = {
  x0: qrBboxStandalone.x0 + PLACEMENT.left,
  y0: qrBboxStandalone.y0 + PLACEMENT.top,
  x1: qrBboxStandalone.x1 + PLACEMENT.left,
  y1: qrBboxStandalone.y1 + PLACEMENT.top,
};

const DM_PAYLOAD = "SYN-TICKET20-DM-合成-42";
const C128_PAYLOAD = "SYN-CODE128-99-ASCII0123"; // 1D symbologies are ISO-8859-1 only
const AZ_PAYLOAD = "SYN-TICKET20-AZTEC-7";
const P417_PAYLOAD = "SYN-TICKET20-PDF417-doc-42";
const EAN_PAYLOAD = "4006381333931";

const c128Png = await pngOf(C128_PAYLOAD, "Code128");
const pageTwo = await pageWith(
  [
    { png: qrPng, left: 540, top: 80 },
    { png: c128Png, left: 100, top: 950 },
  ],
  1400,
  1200,
);

const invertedQr = await sharp(qrPng).negate().toBuffer();
const pageInverted = await pageWith([{ png: invertedQr, left: 540, top: 80 }], 800, 1100);

const pageClean = await pageWith(
  [{ png: Buffer.from(await sharp({ create: { width: 300, height: 40, channels: 3, background: "#dddddd" } }).png().toBuffer()), left: 60, top: 60 }],
  800,
  1100,
);

const pageQrJpeg = await sharp(pageQr).jpeg({ quality: 85 }).toBuffer();
const pageQrGif = await sharp(pageQr).gif().toBuffer();

const GENEROUS = { tryHarder: true, tryRotate: true, tryInvert: true };

async function decodeCount(image: Uint8Array, options: Record<string, unknown> = {}): Promise<number> {
  return (await readBarcodes(image, options as never)).length;
}

describe("ticket 20: synthetic encode/decode roundtrip (zxing-wasm@3.1.8)", () => {
  test("QR Code: CJK payload roundtrips byte-identical through detect", async () => {
    const r = await detectBarcodes(new Uint8Array(qrPng));
    assert.equal(r.symbols.length, 1);
    assert.equal(r.symbols[0]!.text, QR_PAYLOAD);
    assert.equal(r.symbols[0]!.format, "QRCode");
    assert.equal(r.width, qrStandalone.width);
  });

  test("DataMatrix roundtrip", async () => {
    const r = await detectBarcodes(new Uint8Array(await pngOf(DM_PAYLOAD, "DataMatrix")));
    assert.equal(r.symbols[0]!.text, DM_PAYLOAD);
  });

  test("Code128 (1D linear) roundtrip", async () => {
    const r = await detectBarcodes(new Uint8Array(c128Png));
    assert.equal(r.symbols[0]!.text, C128_PAYLOAD);
  });

  test("Aztec roundtrip", async () => {
    const r = await detectBarcodes(new Uint8Array(await pngOf(AZ_PAYLOAD, "Aztec")));
    assert.equal(r.symbols[0]!.text, AZ_PAYLOAD);
  });

  test("PDF417 roundtrip", async () => {
    const r = await detectBarcodes(new Uint8Array(await pngOf(P417_PAYLOAD, "PDF417")));
    assert.equal(r.symbols[0]!.text, P417_PAYLOAD);
  });

  test("EAN-13 (retail numeric) roundtrip", async () => {
    const r = await detectBarcodes(new Uint8Array(await pngOf(EAN_PAYLOAD, "EAN13")));
    assert.equal(r.symbols[0]!.text, EAN_PAYLOAD);
  });
});

describe("ticket 20: page-level detection", () => {
  test("QR composited on a white page → found, bbox agrees with GT (IoU ≥ 0.6)", async () => {
    const r = await detectBarcodes(new Uint8Array(pageQr));
    assert.equal(r.symbols.length, 1);
    assert.equal(r.symbols[0]!.text, QR_PAYLOAD);
    const v = iou(r.symbols[0]!.bbox, gtQrPage);
    assert.ok(v >= 0.6, `IoU ${v.toFixed(3)} >= 0.6`);
    assert.equal(r.width, 800);
    assert.equal(r.height, 1100);
  });

  test("two symbols (QR + Code128) on one page → both found", async () => {
    const r = await detectBarcodes(new Uint8Array(pageTwo));
    const texts = r.symbols.map((s) => s.text).sort();
    assert.deepEqual(texts, [C128_PAYLOAD, QR_PAYLOAD].sort());
  });

  test("symbology filter formats:['QRCode'] → only the QR", async () => {
    const r = await detectBarcodes(new Uint8Array(pageTwo), { formats: ["QRCode"] });
    assert.equal(r.symbols.length, 1);
    assert.equal(r.symbols[0]!.format, "QRCode");
    assert.equal(r.symbols[0]!.text, QR_PAYLOAD);
  });

  test("inverted-reflectance symbol (white-on-black) → recall knob catches it", async () => {
    const r = await detectBarcodes(new Uint8Array(pageInverted), GENEROUS);
    assert.equal(r.symbols.length, 1, "inverted QR must be found with tryInvert");
    assert.equal(r.symbols[0]!.text, QR_PAYLOAD);
    assert.equal(r.symbols[0]!.isInverted, true);
  });

  test("unreadable bytes → named barcode_image_unreadable", async () => {
    await assert.rejects(
      detectBarcodes(new Uint8Array([0x13, 0x37, 0x00, 0x01, 0x02, 0x03])),
      /barcode_image_unreadable/,
    );
  });
});

describe("ticket 20: redaction kill — masked output must not decode", () => {
  test("PNG page: symbol burned → 0 decodes (default AND generous reader), pixel plane honest", async () => {
    const r = await scrubImageBarcodes(new Uint8Array(pageQr));
    assert.equal(r.receipt.counts.symbolsDetected, 1);
    assert.equal(r.receipt.counts.symbolsMasked, 1);
    assert.ok(r.receipt.counts.pixelsMasked > 0, "pixelsMasked > 0");
    assert.equal(r.receipt.spans[0]!.format, "QRCode");
    assert.equal(r.receipt.spans[0]!.reversible, false);
    assert.equal(r.receipt.schemaVersion, "barcode-redaction-receipt-v1");

    // The kill is measured: default reader options and the generous recall
    // knobs both fail to decode anything on the masked output.
    assert.equal(await decodeCount(r.image), 0, "default options must not decode");
    assert.equal(await decodeCount(r.image, GENEROUS), 0, "generous options must not decode");

    // Pixel plane: symbol center is the mask color; far corner untouched.
    const cx = Math.round((gtQrPage.x0 + gtQrPage.x1) / 2);
    const cy = Math.round((gtQrPage.y0 + gtQrPage.y1) / 2);
    assert.deepEqual(await pixelAt(r.image, cx, cy), [0, 0, 0]);
    assert.deepEqual(await pixelAt(r.image, 10, 10), [255, 255, 255]);

    // Payload privacy: the decoded surface never enters the receipt.
    assert.equal(JSON.stringify(r.receipt).includes(QR_PAYLOAD), false);
  });

  test("JPEG page: same kill after the 0.85 re-encode", async () => {
    const r = await scrubImageBarcodes(new Uint8Array(pageQrJpeg));
    assert.equal(r.receipt.counts.symbolsMasked, 1);
    const outMeta = await sharp(r.image).metadata();
    assert.equal(outMeta.format, "jpeg");
    assert.equal(await decodeCount(r.image), 0);
    assert.equal(await decodeCount(r.image, GENEROUS), 0);
  });

  test("margin option: quiet-zone annihilation widens the burn, kill still holds", async () => {
    const exact = await scrubImageBarcodes(new Uint8Array(pageQr));
    const widened = await scrubImageBarcodes(new Uint8Array(pageQr), { margin: 12 });
    assert.equal(widened.receipt.counts.symbolsMasked, 1);
    assert.ok(
      widened.receipt.counts.pixelsMasked > exact.receipt.counts.pixelsMasked,
      `margin run ${widened.receipt.counts.pixelsMasked} > exact run ${exact.receipt.counts.pixelsMasked}`,
    );
    assert.equal(await decodeCount(widened.image, GENEROUS), 0);
  });

  test("custom mask color is honored (receipt + pixels)", async () => {
    const r = await scrubImageBarcodes(new Uint8Array(pageQr), { color: "#ff0000" });
    const cx = Math.round((gtQrPage.x0 + gtQrPage.x1) / 2);
    const cy = Math.round((gtQrPage.y0 + gtQrPage.y1) / 2);
    assert.deepEqual(await pixelAt(r.image, cx, cy), [255, 0, 0]);
    assert.equal(await decodeCount(r.image, GENEROUS), 0);
  });

  test("two symbols → both burned, nothing decodes", async () => {
    const r = await scrubImageBarcodes(new Uint8Array(pageTwo));
    assert.equal(r.receipt.counts.symbolsDetected, 2);
    assert.equal(r.receipt.counts.symbolsMasked, 2);
    assert.equal(await decodeCount(r.image, GENEROUS), 0);
  });

  test("inverted symbol → burned too, nothing decodes", async () => {
    const r = await scrubImageBarcodes(new Uint8Array(pageInverted), { detect: GENEROUS });
    assert.equal(r.receipt.counts.symbolsMasked, 1);
    assert.equal(await decodeCount(r.image, GENEROUS), 0);
  });

  test("clean page (no symbol) → byte-identical passthrough, no re-encode", async () => {
    const r = await scrubImageBarcodes(new Uint8Array(pageClean));
    assert.equal(r.receipt.counts.symbolsDetected, 0);
    assert.equal(r.receipt.counts.symbolsMasked, 0);
    assert.ok(Buffer.from(r.image).equals(pageClean), "output bytes must equal input bytes");
    const inSha = createHash("sha256").update(pageClean).digest("hex");
    assert.equal(r.receipt.outputSha256, inSha);
  });

  test("symbol on a GIF page → named fail-closed, never a silent skip", async () => {
    await assert.rejects(
      scrubImageBarcodes(new Uint8Array(pageQrGif)),
      /image_unsupported_format/,
    );
  });
});
