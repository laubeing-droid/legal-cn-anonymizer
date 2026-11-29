// Ticket F15 acceptance (owner ruling 59 = the MCP face takes images): the
// pii_scrub_image entry over SYNTHETIC material only — text rendered to PNG
// with the in-repo NotoSansSC font plus a zxing-generated QR composited on
// the page. The kills are measured, never assumed: after the scrub an
// actual OCR pass finds no original text on the output and an actual decode
// attempt (generous recall knobs, ticket-20 convention) finds no symbol.
// The content-hash handle discipline and the counts-only response face are
// asserted: no original surface, no geometry, no vault path anywhere in a
// response; the full receipts (geometry + codes) stay vault-side.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import sharp from "sharp";
import { readBarcodes } from "zxing-wasm/reader";
import { writeBarcode } from "zxing-wasm/writer";
import { OcrSession } from "../src/ocr/pipeline.ts";
import { createMcpCore, imageHandleFor, resolveWorkspaceImage, type McpCore } from "../src/index.ts";

// Ticket F7: the font master lives under models/ (model-release channel
// asset) — registered from the master copy directly (canvas glyph rendering).
const FONT_PATH = fileURLToPath(
  new URL("../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", import.meta.url),
);
GlobalFonts.registerFromPath(FONT_PATH, "NotoSansSC");

// Synthetic surfaces (invented values; the id carries a valid GB 11643 check
// digit because the merged canon enforces the checksum).
const PHONE = "13812345678";
const ID = "110105199003074210";
const QR_PAYLOAD = "SYN-F15-律隐合成-QR-XYZ789";

async function qrPng(scale = 4): Promise<Buffer> {
  const w = await writeBarcode(QR_PAYLOAD, { format: "QRCode", scale });
  assert.equal(w.error, "", `QR writer error: ${w.error}`);
  assert.ok(w.image !== null, "QR writer returned no image");
  return Buffer.from(await new Uint8Array(await w.image.arrayBuffer()));
}

/** Synthetic page: two text lines of rule-detectable PII + a pasted QR. */
async function syntheticPage(): Promise<Buffer> {
  const W = 1000;
  const H = 380;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#000000";
  ctx.font = "36px NotoSansSC";
  ctx.fillText(`联系电话${PHONE}`, 40, 80);
  ctx.fillText(`证件号${ID}`, 40, 170);
  const page = await sharp(canvas.toBuffer("image/png"))
    .composite([{ input: await qrPng(), left: 720, top: 220 }])
    .png()
    .toBuffer();
  return page;
}

function tempVault(): string {
  return mkdtempSync(join(tmpdir(), "lca-mcp-img-"));
}

function makeCore(vault: string): McpCore {
  return createMcpCore({ vaultRoot: vault, ner: false });
}

interface CallResult {
  isError: boolean;
  payload: any;
  text: string;
}

async function call(core: McpCore, name: string, args?: Record<string, unknown>): Promise<CallResult> {
  const result = await core.callTool(name, args);
  return {
    isError: result.isError === true,
    payload: JSON.parse(result.content[0]!.text),
    text: result.content[0]!.text,
  };
}

async function ocrTextOf(image: Uint8Array): Promise<string> {
  const session = await OcrSession.create();
  try {
    const result = await session.ocrImage(image);
    return result.text;
  } finally {
    await session.dispose();
  }
}

async function decodeAttempt(image: Uint8Array): Promise<number> {
  // Generous recall knobs — the "undecodable" claim is measured, never
  // assumed (ticket-20 convention).
  const result = await readBarcodes(image, {
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    tryDownscale: true,
  });
  return result.length;
}

const GENEROUS_KNOBS = { tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true };

test("pii_scrub_image base64 path: perception chain kills text + QR; measured, counts-only response", async () => {
  const vault = tempVault();
  const core = makeCore(vault);
  try {
    const page = await syntheticPage();
    const { isError, payload, text } = await call(core, "pii_scrub_image", {
      matterId: "img1",
      imageBase64: Buffer.from(page).toString("base64"),
    });
    assert.equal(isError, false, `scrub failed: ${text}`);

    // Input/output bindings.
    assert.equal(payload.schemaVersion, "pii-scrub-image-v1");
    assert.equal(payload.input.via, "base64");
    assert.match(payload.input.sha256, /^[0-9a-f]{64}$/);
    assert.notEqual(payload.output.sha256, payload.input.sha256, "pixel masks must change the bytes");
    assert.equal(payload.output.format, "png");
    assert.ok(payload.output.bytes > 0);
    assert.ok(payload.output.imageBase64.length > 0);
    const outputBytes = Buffer.from(payload.output.imageBase64, "base64");
    assert.equal(
      createHash("sha256").update(outputBytes).digest("hex"),
      payload.output.sha256,
      "output base64 must bind to outputSha256",
    );

    // Pass reports: OCR text plane + barcode kill; canon-gated passes report
    // availability honestly (this machine has face+seal+zxing present).
    assert.equal(payload.passes.ocr.available, true);
    assert.ok(payload.passes.ocr.counts.spansMasked >= 2, `ocr spansMasked=${JSON.stringify(payload.passes.ocr)}`);
    assert.ok(
      (payload.passes.ocr.countsByCategory.phone ?? 0) >= 1,
      `phone category missing: ${JSON.stringify(payload.passes.ocr.countsByCategory)}`,
    );
    assert.equal(payload.passes.barcode.available, true);
    assert.equal(payload.passes.barcode.counts.symbolsMasked, 1, "the pasted QR must be found and burned");
    assert.equal(payload.pixelPlane.reversible, false);
    assert.match(payload.binaryFormats, /CLI\/DSH/);

    // No original surface anywhere in the response (privacy discipline).
    assert.equal(text.includes(PHONE), false, "phone leaked into the response");
    assert.equal(text.includes(ID), false, "id leaked into the response");
    assert.equal(text.includes(QR_PAYLOAD), false, "QR payload leaked into the response");
    assert.equal(text.includes("matters"), false, "vault paths never enter responses");

    // The kills are measured: an actual OCR pass over the output finds no
    // original text; an actual decode attempt finds no symbol.
    const ocrText = await ocrTextOf(outputBytes);
    assert.equal(ocrText.includes(PHONE), false, "phone recoverable by OCR after scrub");
    assert.equal(ocrText.includes(ID), false, "id recoverable by OCR after scrub");
    assert.equal(await decodeAttempt(outputBytes), 0, "QR decodable after scrub");
    assert.deepEqual(await readBarcodes(outputBytes, GENEROUS_KNOBS), []);
  } finally {
    await core.close();
    rmSync(vault, { recursive: true, force: true });
  }
});

test("pii_scrub_image workspace handle path: img_* content-hash handle, same measured kills", async () => {
  const vault = tempVault();
  const core = makeCore(vault);
  try {
    const page = await syntheticPage();
    mkdirSync(join(vault, "mcp", "workspace"), { recursive: true });
    writeFileSync(join(vault, "mcp", "workspace", "扫描件.png"), page);

    const registered = resolveWorkspaceImage(vault);
    assert.match(registered.handle, /^img_[0-9a-f]{16}$/);
    assert.equal(imageHandleFor(registered.sha256), registered.handle);

    const { isError, payload, text } = await call(core, "pii_scrub_image", {
      matterId: "img2",
      imageRef: registered.handle,
    });
    assert.equal(isError, false, `scrub failed: ${text}`);
    assert.equal(payload.input.via, "workspace");
    assert.equal(payload.input.imageRef, registered.handle);
    assert.equal(payload.passes.barcode.counts.symbolsMasked, 1);
    assert.ok(payload.passes.ocr.counts.spansMasked >= 2);
    assert.equal(text.includes(PHONE), false);
    assert.equal(text.includes(QR_PAYLOAD), false);
    const outputBytes = Buffer.from(payload.output.imageBase64, "base64");
    assert.equal(await decodeAttempt(outputBytes), 0, "QR decodable after scrub");
    const ocrText = await ocrTextOf(outputBytes);
    assert.equal(ocrText.includes(PHONE), false);

    // Vault-side artifacts parked under the matter record (inside the
    // boundary): sanitized image + full receipt with geometry.
    const sanitizedRel = `matters/img2/images/${registered.handle}.sanitized.png`;
    const receiptRel = `matters/img2/images/${registered.handle}.scrub-image.receipt.json`;
    assert.ok(existsSync(join(vault, ...sanitizedRel.split("/"))), "sanitized image artifact missing");
    assert.ok(existsSync(join(vault, ...receiptRel.split("/"))), "full receipt artifact missing");
    const fullReceipt = JSON.parse(readFileSync(join(vault, ...receiptRel.split("/")), "utf8"));
    assert.equal(fullReceipt.chain.outputSha256, payload.output.sha256);
    assert.equal(fullReceipt.barcode.spans.length, 1, "geometry lives in the vault-side receipt");
  } finally {
    await core.close();
    rmSync(vault, { recursive: true, force: true });
  }
});

test("pii_scrub_image named errors: mutual exclusion, unknown/ambiguous/empty workspace, unreadable, off-format", async () => {
  const vault = tempVault();
  const core = makeCore(vault);
  try {
    const page = await syntheticPage();
    const base64 = Buffer.from(page).toString("base64");

    // Both inputs at once = named rejection, never a guess.
    const both = await call(core, "pii_scrub_image", { matterId: "img3", imageBase64: base64, imageRef: "img_0123456789abcdef" });
    assert.equal(both.isError, true);
    assert.equal(both.payload.error.code, "bad_argument");

    // Neither input + empty workspace = named emptiness.
    const neither = await call(core, "pii_scrub_image", { matterId: "img3" });
    assert.equal(neither.isError, true);
    assert.equal(neither.payload.error.code, "workspace_image_empty");

    // Unknown handle = named.
    mkdirSync(join(vault, "mcp", "workspace"), { recursive: true });
    writeFileSync(join(vault, "mcp", "workspace", "a.png"), page);
    writeFileSync(join(vault, "mcp", "workspace", "b.png"), page);
    const ambiguous = await call(core, "pii_scrub_image", { matterId: "img3" });
    assert.equal(ambiguous.isError, true);
    assert.equal(ambiguous.payload.error.code, "workspace_image_ambiguous");

    const unknown = await call(core, "pii_scrub_image", { matterId: "img3", imageRef: "img_ffffffffffffffff" });
    assert.equal(unknown.isError, true);
    assert.equal(unknown.payload.error.code, "workspace_image_not_found");

    // Malformed handle = named (handle shape is part of the discipline).
    const malformed = await call(core, "pii_scrub_image", { matterId: "img3", imageRef: "../../../etc/passwd" });
    assert.equal(malformed.isError, true);
    assert.equal(malformed.payload.error.code, "workspace_image_not_found");

    // Undecodable bytes = named at the outer boundary.
    const junk = await call(core, "pii_scrub_image", {
      matterId: "img3",
      imageBase64: Buffer.from("this is not an image", "utf8").toString("base64"),
    });
    assert.equal(junk.isError, true);
    assert.equal(junk.payload.error.code, "image_unreadable");

    // Off-format container (TIFF) = named, ticket-9 scope is jpg/png.
    const tiff = await sharp(await syntheticPage()).tiff().toBuffer();
    const offFormat = await call(core, "pii_scrub_image", {
      matterId: "img3",
      imageBase64: Buffer.from(tiff).toString("base64"),
    });
    assert.equal(offFormat.isError, true);
    assert.equal(offFormat.payload.error.code, "image_unsupported_format");
  } finally {
    await core.close();
    rmSync(vault, { recursive: true, force: true });
  }
});

test("pii_get_capabilities: inputFormat declares utf8-text AND image (ticket F15 ②)", async () => {
  const vault = tempVault();
  const core = makeCore(vault);
  try {
    const { payload } = await call(core, "pii_get_capabilities");
    assert.ok(
      Array.isArray(payload.inputFormat) && payload.inputFormat.includes("utf8-text") && payload.inputFormat.includes("image"),
      `inputFormat=${JSON.stringify(payload.inputFormat)}`,
    );
    const names = core.listTools().map((tool) => tool.name);
    assert.ok(names.includes("pii_scrub_image"), "pii_scrub_image must be listed");
    const tool = core.listTools().find((tool) => tool.name === "pii_scrub_image")!;
    const schema = tool.inputSchema as { required: string[]; properties: Record<string, unknown> };
    assert.deepEqual(schema.required, ["matterId"]);
    assert.ok("imageBase64" in schema.properties && "imageRef" in schema.properties);
  } finally {
    await core.close();
    rmSync(vault, { recursive: true, force: true });
  }
});
