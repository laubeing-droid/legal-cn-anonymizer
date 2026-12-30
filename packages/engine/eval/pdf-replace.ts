// Ticket F10 eval: vector in-place replacement numbers on synthetic fixtures.
// Produces eval/results/pdf-replace.json — the machine-checkable evidence for
// the three named fixture assertions (文本层保留 / 版面对照 / 替换往返) plus
// the writeback receipt detail (width re-fits, kern bookkeeping, fallback
// font, passthrough). Synthetic material only; run: node eval/pdf-replace.ts

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "@cantoo/pdf-lib";
import fontkit from "@cantoo/fontkit";
import { createEngine } from "../src/engine.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import { scrubPdfBuffer } from "../src/writeback/pdf.ts";
import { parseToUnicode } from "../src/writeback/pdf-replace.ts";
import { openPdf } from "../src/writeback/pdf-read.ts";
import {
  makeFontChannelFixture,
  MASTER_FONT_PATH,
} from "./font-channel.ts";

const here = dirname(fileURLToPath(import.meta.url));

const FONT_BYTES = () => readFileSync(MASTER_FONT_PATH);
const PHONE = "13812345678";
const ID = "110105199003074210";
const EMAIL = "test.user@example.com";
const LINE1 = `原告张伟，联系电话${PHONE}，请查收。`;
const LINE2 = `证件号${ID}，邮箱${EMAIL}。`;

async function buildFixture(subset = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(FONT_BYTES(), { subset });
  const p1 = doc.addPage([595, 842]);
  p1.drawText(LINE1, { x: 60, y: 760, size: 14, font });
  const p2 = doc.addPage([595, 842]);
  p2.drawText(LINE2, { x: 60, y: 760, size: 14, font });
  // page 3: benign control page (版面对照 compares the untouched stream)
  const p3 = doc.addPage([595, 842]);
  p3.drawText("无敏感内容的段落，只是普通文字。", { x: 60, y: 760, size: 14, font });
  return doc.save({ useObjectStreams: false });
}

async function decodedPageStream(pdf: Uint8Array, pageIndex: number): Promise<string> {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  const contents = doc.context.lookup(doc.getPage(pageIndex).node.get(PDFName.of("Contents")));
  const stream = doc.context.lookup(contents.get(0)) as PDFRawStream;
  return Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
}

const fixture = await buildFixture();
const subsetFixture = await buildFixture(true);
const fontFixture = await makeFontChannelFixture();
process.env.LCA_VAULT_ROOT = fontFixture.vaultRoot;
delete process.env.LCA_RELEASE_CHANNEL;

// 1) partial mask — 文本层保留 + 回执
const maskEngine = createEngine({ mode: "partial", ner: false });
const mask = await scrubPdfBuffer(fixture, maskEngine, { output: "replace", pageMarker: false });
const maskOut = await openPdf(mask.pdf);
const maskChecks = {
  maskInLayer: maskOut.joinedText.includes("138****5678") && maskOut.joinedText.includes("110105********4210"),
  phoneGone: !maskOut.joinedText.includes(PHONE),
  idGone: !maskOut.joinedText.includes(ID),
  emailGone: !maskOut.joinedText.includes(EMAIL),
  untouchedPrefixIntact: maskOut.joinedText.includes("原告张伟，联系电话"),
  page3Intact: maskOut.joinedText.includes("无敏感内容的段落，只是普通文字。"),
  residuals: mask.writeback.residualsInOutput,
  reversible: mask.writeback.reversible,
  rasterBoxes: mask.writeback.redactionBoxes,
  detail: mask.writeback.replaceDetail ?? null,
};
await maskOut.destroy();
await maskEngine.dispose();

// 2) 版面对照 — untouched page-3 stream byte-identity + exact width-fit value
const before = await decodedPageStream(fixture, 2);
const after = await decodedPageStream(mask.pdf, 2);
const editedStream = await decodedPageStream(mask.pdf, 0);
const layout = {
  untouchedStreamByteIdentical: before === after,
  untouchedStreamBytes: before.length,
  streamsRewritten: mask.writeback.replaceDetail?.streamsRewritten ?? null,
  untouchedStreams: mask.writeback.replaceDetail?.untouchedStreams ?? null,
  widthFitTzValue: (editedStream.match(/([\d.]+) Tz <[0-9A-F]+> Tj [\d.]+ Tz/) ?? [])[1] ?? null,
  expectedPhoneTz: "106.12", // 11 digits (6105 units) vs 7 digits + 4 stars (5753 units)
};

// 3) alias — 替换往返 through the matter code table
const ledger = new CodeLedger();
const aliasEngine = createEngine({ mode: "alias", ner: false, ledger });
const alias = await scrubPdfBuffer(fixture, aliasEngine, { output: "replace", pageMarker: false });
const restored = ledger.restore(alias.text);
const aliasOut = await openPdf(alias.pdf);
const roundtrip = {
  codesInTextLayer: (alias.receipt as { spans: { code?: string }[] }).spans.every(
    (s) => s.code !== undefined && aliasOut.joinedText.includes(s.code!),
  ),
  surfacesGone:
    !aliasOut.joinedText.includes(PHONE) && !aliasOut.joinedText.includes(ID) && !aliasOut.joinedText.includes(EMAIL),
  restoredPhone: restored.text.includes(PHONE),
  restoredId: restored.text.includes(ID),
  restoredEmail: restored.text.includes(EMAIL),
};
await aliasOut.destroy();
await aliasEngine.dispose();

// 4) fallback font — subset fixture lacking '*'
const fbEngine = createEngine({ mode: "partial", ner: false });
const fb = await scrubPdfBuffer(subsetFixture, fbEngine, { output: "replace", pageMarker: false });
const fbOut = await openPdf(fb.pdf);
const fallback = {
  fallbackFontPages: fb.writeback.replaceDetail?.fallbackFontPages ?? null,
  maskInLayer: fbOut.joinedText.includes("138****5678"),
  residuals: fb.writeback.residualsInOutput,
};
await fbOut.destroy();
await fbEngine.dispose();

// 5) passthrough — benign document byte identity
const benignDoc = await PDFDocument.create();
benignDoc.registerFontkit(fontkit);
const benignFont = await benignDoc.embedFont(FONT_BYTES(), { subset: false });
const benignPage = benignDoc.addPage([595, 842]);
benignPage.drawText("无敏感内容的段落，只是普通文字。", { x: 60, y: 760, size: 14, font: benignFont });
const benign = await benignDoc.save({ useObjectStreams: false });
const benignEngine = createEngine({ mode: "partial", ner: false });
const pass = await scrubPdfBuffer(benign, benignEngine, { output: "replace", pageMarker: false });
const passthrough = {
  byteIdentical: Buffer.from(pass.pdf).equals(Buffer.from(benign)),
  passthrough: pass.writeback.replaceDetail?.passthrough ?? null,
};
await benignEngine.dispose();

fontFixture.dispose();

const allOk =
  maskChecks.maskInLayer &&
  maskChecks.phoneGone &&
  maskChecks.idGone &&
  maskChecks.emailGone &&
  maskChecks.untouchedPrefixIntact &&
  maskChecks.page3Intact &&
  maskChecks.residuals === 0 &&
  maskChecks.reversible === true &&
  maskChecks.rasterBoxes === 0 &&
  layout.untouchedStreamByteIdentical &&
  layout.widthFitTzValue === layout.expectedPhoneTz &&
  roundtrip.codesInTextLayer &&
  roundtrip.surfacesGone &&
  roundtrip.restoredPhone &&
  roundtrip.restoredId &&
  roundtrip.restoredEmail &&
  fallback.fallbackFontPages === 2 &&
  fallback.maskInLayer &&
  fallback.residuals === 0 &&
  passthrough.byteIdentical &&
  passthrough.passthrough === true;

const artifact = {
  schemaVersion: "pdf-replace-eval-v1",
  fixture: "synthetic (invented phone/id/email; master font embedded from the pinned model asset)",
  checks: { mask: maskChecks, layout, roundtrip, fallback, passthrough },
  allOk,
};
const resultsDir = join(here, "results");
mkdirSync(resultsDir, { recursive: true });
writeFileSync(join(resultsDir, "pdf-replace.json"), JSON.stringify(artifact, null, 2) + "\n", "utf8");
console.log(JSON.stringify({ allOk, layout, roundtrip, fallback, passthrough }, null, 1));
if (!allOk) process.exit(1);
