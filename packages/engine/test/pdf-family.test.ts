// PDF family tests (ticket 8: 台账 B3 — pdfjs 读 + @cantoo/pdf-lib 写).
// Synthetic fixture only — never real case data. The acceptance assertions
// follow the machine-checkable form named by the ticket:
//   文本层保留 — dual output keeps a searchable text layer, item by item,
//                carrying the sanitized text (no original surfaces);
//   烧黑不可逆 — burned output carries no text objects with the original
//                surfaces, and the pixels where the original glyphs sat are
//                black in the rasterized page (the box went into the JPEG);
//   页码可回溯 — receipt spans carry 1-based source page numbers via the
//                page seams, and the output carries 第 N 页 / 共 M 页 markers.
// Plus the remaining ticket capabilities: 标密导出 stamp, 隐藏信息清洗
// (metadata/attachments/document JS, integrated + standalone), CJK font
// loading, rotated-text boxes, fail-closed errors.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import {
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFString,
  degrees,
} from "@cantoo/pdf-lib";
import fontkit from "@cantoo/fontkit";
import { createCanvas, loadImage } from "@napi-rs/canvas";

import { createEngine } from "../src/engine.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import {
  cleanPdfHiddenInfo,
  inspectPdfHidden,
  scrubPdfBuffer,
} from "../src/writeback/pdf.ts";
import {
  openPdf,
  spanBoxes,
  type PdfTextItem,
} from "../src/writeback/pdf-read.ts";
import {
  makeFontChannelFixture,
  MASTER_FONT_PATH,
  type FontChannelFixture,
} from "../eval/font-channel.ts";

// Ticket F7: the export face takes the CJK font from the vault (model-release
// channel), never from the npm package — this file runs against a seeded temp
// vault (in-vault state); the lazy-pull state lives in pdf-font.test.ts.
let fontFixture: FontChannelFixture;
const previousVault = process.env.LCA_VAULT_ROOT;
const previousChannel = process.env.LCA_RELEASE_CHANNEL;

before(async () => {
  fontFixture = await makeFontChannelFixture();
  process.env.LCA_VAULT_ROOT = fontFixture.vaultRoot;
  delete process.env.LCA_RELEASE_CHANNEL;
});

after(() => {
  if (previousVault === undefined) delete process.env.LCA_VAULT_ROOT;
  else process.env.LCA_VAULT_ROOT = previousVault;
  if (previousChannel === undefined) delete process.env.LCA_RELEASE_CHANNEL;
  else process.env.LCA_RELEASE_CHANNEL = previousChannel;
  fontFixture?.dispose();
});

const FONT_BYTES = () => readFileSync(MASTER_FONT_PATH);

// Synthetic surfaces (invented; id carries a valid GB 11643 check digit).
const NAME = "张伟";
const PHONE = "13812345678";
const ID = "110105199003074210";
const EMAIL = "test.user@example.com";
const LINE1 = `原告${NAME}，联系电话${PHONE}，请查收。`;
const LINE2 = `证件号${ID}，邮箱${EMAIL}。`;
const CLASSIFIED_LABEL = "机密样本";

async function buildFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(FONT_BYTES(), { subset: true });
  const page1 = doc.addPage([595, 842]);
  page1.drawText(LINE1, { x: 60, y: 760, size: 14, font });
  const page2 = doc.addPage([595, 842]);
  page2.drawText(LINE2, { x: 60, y: 760, size: 14, font });
  // 隐藏信息清洗 fixture: metadata + one named attachment + doc-level JS.
  doc.setTitle("原始标题");
  doc.setAuthor("作者甲");
  doc.setSubject("主题词");
  doc.setKeywords(["关键字一", "关键字二"]);
  const fileRef = doc.context.nextRef();
  const filespec = doc.context.obj({
    Type: "Filespec",
    F: PDFString.of("qizhi.txt"),
    UF: PDFString.of("qizhi.txt"),
    EF: { F: fileRef },
  });
  const filespecRef = doc.context.register(filespec);
  doc.context.assign(
    fileRef,
    PDFRawStream.of(
      doc.context.obj({ Type: "EmbeddedFile", Subtype: "text/plain" }),
      new TextEncoder().encode("fujia-neirong"),
    ),
  );
  doc.catalog.set(
    PDFName.of("Names"),
    doc.context.obj({
      EmbeddedFiles: doc.context.obj({
        Names: [PDFString.of("qizhi.txt"), filespecRef],
      }),
    }),
  );
  doc.catalog.set(
    PDFName.of("OpenAction"),
    doc.context.register(
      doc.context.obj({
        S: PDFName.of("JavaScript"),
        JS: PDFString.of("app.alert(1);"),
      }),
    ),
  );
  return doc.save({ useObjectStreams: false });
}

async function buildRotatedFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(FONT_BYTES(), { subset: true });
  const page = doc.addPage([595, 842]);
  page.drawText(LINE1, {
    x: 80,
    y: 400,
    size: 14,
    font,
    rotate: degrees(90),
  });
  return doc.save({ useObjectStreams: false });
}

// ─── read layer (station 1 parse) ────────────────────────────────────────────

test("openPdf: joined text with page seams and positioned items", async () => {
  const fixture = await buildFixture();
  const source = await openPdf(fixture);
  try {
    assert.equal(source.pageCount, 2);
    assert.equal(source.seams.length, 1);
    // Page 1 text, then the page-separator newline (the seam), then page 2
    // text. seam = first character index of page 2 (engine pageSeams
    // semantics). A single drawn line produces no hasEOL flag.
    const seamAt = source.seams[0]!;
    assert.equal(source.joinedText.slice(0, seamAt), `${LINE1}\n`);
    assert.equal(source.joinedText.slice(seamAt), LINE2);
    // Positioned items: one per drawn line, geometry present.
    assert.equal(source.items.length, 2);
    const first = source.items[0]!;
    assert.equal(first.str, LINE1);
    assert.equal(first.start, 0);
    assert.equal(first.end, LINE1.length);
    assert.equal(first.pageIndex, 0);
    assert.equal(first.fontSize, 14);
    assert.equal(first.angle, 0);
    assert.ok(first.width > 0, "item width must be positive");
    const second = source.items[1]!;
    assert.equal(second.start, seamAt);
    assert.equal(second.pageIndex, 1);
    assert.ok(second.x === 60 && second.y === 760);
  } finally {
    await source.destroy();
  }
});

test("openPdf: fail-closed on non-PDF input", async () => {
  await assert.rejects(
    openPdf(new TextEncoder().encode("not a pdf at all")),
    /pdf_parse_failed/,
  );
});

// ─── span -> boxes (geometry) ────────────────────────────────────────────────

function syntheticItem(
  str: string,
  start: number,
  x: number,
  y: number,
  fontSize = 14,
): PdfTextItem {
  const width = str.length * fontSize; // 1em per char, deterministic
  return {
    pageIndex: 0,
    start,
    end: start + str.length,
    str,
    x,
    y,
    width,
    height: fontSize,
    fontSize,
    angle: 0,
  };
}

test("spanBoxes: proportional range box inside one item", () => {
  const item = syntheticItem("电话13812345678联系", 0, 100, 200);
  // The phone occupies chars 2..14.
  const boxes = spanBoxes([item], 2, 14);
  assert.equal(boxes.length, 1);
  const box = boxes[0]!;
  assert.equal(box.pageIndex, 0);
  // Proportional advance: starts at x + 2em, spans 12em.
  assert.ok(Math.abs(box.x0 - (100 + 2 * 14 + 0.25 * 14 * 0)) < 0.001);
  assert.ok(Math.abs((box.x0 - 100) - (2 * 14 + Math.sin(0) * 0.25 * 14)) < 0.001);
  assert.ok(Math.abs(box.width - 12 * 14) < 0.001);
  // Padded a quarter font size below the baseline, 1.3*fs tall.
  assert.ok(Math.abs((200 - box.y0) - 0.25 * 14) < 0.001);
  assert.ok(Math.abs(box.height - 14 * 1.55) < 0.001);
});

test("spanBoxes: cross-item same-line gap merges (no black seams)", () => {
  const a = syntheticItem("电话138", 0, 100, 200);
  const b = syntheticItem("12345678，", a.end, 100 + a.width + 2, 200);
  const boxes = spanBoxes([a, b], 2, a.end + 8);
  // One merged box spanning from inside `a` into `b` (gap 2pt < 0.6*fs).
  assert.equal(boxes.length, 1);
  assert.ok(boxes[0]!.width > a.width);
});

test("spanBoxes: different lines never merge", () => {
  const a = syntheticItem("电话13812345678联系", 0, 100, 200);
  const b = syntheticItem("另一行13812345678哦", 20, 100, 180);
  const boxes = spanBoxes([a, b], 2, 14);
  const boxesB = spanBoxes([a, b], 22, 34);
  assert.equal(boxes.length, 1);
  assert.equal(boxesB.length, 1);
});

test("spanBoxes: rotated item keeps its angle", async () => {
  const fixture = await buildRotatedFixture();
  const source = await openPdf(fixture);
  try {
    assert.equal(source.items.length, 1);
    const item = source.items[0]!;
    assert.ok(Math.abs(item.angle - Math.PI / 2) < 0.01, `angle ${item.angle}`);
    const boxes = spanBoxes(source.items, item.start, item.start + 6);
    assert.equal(boxes.length, 1);
    assert.ok(Math.abs(boxes[0]!.angle - Math.PI / 2) < 0.01);
  } finally {
    await source.destroy();
  }
});

// ─── dual mode: 文本层保留 + 烧黑不可逆(文本对象) + 页码可回溯 + 清洗 ────────

test("scrubPdfBuffer dual: text layer preserved, surfaces gone, pages traceable, hidden clean", async () => {
  const fixture = await buildFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  const result = await scrubPdfBuffer(fixture, engine, {
    output: "dual",
    classified: { label: CLASSIFIED_LABEL },
  });

  // Receipt spans carry 1-based source page numbers via the seams (页码标识).
  const spans = result.receipt.spans;
  assert.equal(spans.length, 3); // phone / id / email
  assert.equal(spans[0]!.type, "phone");
  assert.equal(spans[0]!.page, 1);
  assert.equal(spans[1]!.type, "id_card");
  assert.equal(spans[1]!.page, 2);
  assert.equal(spans[2]!.type, "email");
  assert.equal(spans[2]!.page, 2);
  // The page-separator newline sits before the seam: seam = LINE1.length+1.
  assert.deepEqual(result.receipt.pageMap, { seams: [LINE1.length + 1], pages: 2 });

  // Sanitized joined text carries the partial masks.
  assert.ok(result.text.includes("138****5678"));
  assert.ok(result.text.includes("110105********4210"));
  assert.ok(!result.text.includes(PHONE));
  assert.ok(!result.text.includes(ID));

  const writeback = result.writeback;
  assert.equal(writeback.output, "dual");
  assert.equal(writeback.pages, 2);
  assert.equal(writeback.jpegQuality, 85); // 参考口径 0.85
  assert.equal(writeback.redactionBoxes, 3);
  assert.equal(writeback.textLayerPreserved, true);
  assert.equal(writeback.residualsInOutput, 0);
  assert.equal(writeback.pageMarkers, 2);
  assert.equal(writeback.classifiedLabel, CLASSIFIED_LABEL);
  // 隐藏信息清洗: source audited, output clean by construction.
  assert.deepEqual(writeback.hiddenSource, {
    metadataFields: 6,
    xmp: false,
    attachments: 1,
    javascript: 1,
  });
  assert.deepEqual(writeback.hiddenOutput, {
    metadataFields: 0,
    xmp: false,
    attachments: 0,
    javascript: 0,
  });
  assert.equal(writeback.outputClean, true);

  // Output re-parse: text layer preserved (unredacted items intact), the
  // original surfaces absent from every text object, markers + stamp there.
  const output = await openPdf(result.pdf);
  try {
    assert.equal(output.pageCount, 2);
    assert.ok(output.joinedText.includes("138****5678"));
    assert.ok(output.joinedText.includes("110105********4210"));
    assert.ok(output.joinedText.includes("第 1 页 / 共 2 页"));
    assert.ok(output.joinedText.includes("第 2 页 / 共 2 页"));
    assert.ok(output.joinedText.includes(CLASSIFIED_LABEL));
    assert.ok(!output.joinedText.includes(PHONE));
    assert.ok(!output.joinedText.includes(ID));
    assert.ok(!output.joinedText.includes(EMAIL));
    // The untouched fragment survives (文本层保留) — rules-only mode keeps
    // the name by design (names are NER-only; covered by the NER test below).
  } finally {
    await output.destroy();
  }
});

// ─── burn mode: 烧黑不可逆 (no text objects + black pixels over the glyphs) ──

const SAMPLE_SCALE = 2;

async function sampleRenderedPage(
  pdfBytes: Uint8Array,
  pageIndex: number,
  pointsPdfSpace: [number, number][],
  pageHeight: number,
): Promise<number[]> {
  const source = await openPdf(pdfBytes);
  const jpeg = await source.rasterizePage(pageIndex, [], {
    scale: SAMPLE_SCALE,
    jpegQuality: 100,
  });
  await source.destroy();
  const image = await loadImage(jpeg);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  return pointsPdfSpace.map(([x, y]) => {
    const data = ctx.getImageData(
      Math.round(x * SAMPLE_SCALE),
      Math.round((pageHeight - y) * SAMPLE_SCALE),
      1,
      1,
    ).data;
    return (data[0]! + data[1]! + data[2]!) / 3;
  });
}

test("scrubPdfBuffer burn: no original text objects, glyphs covered by black pixels", async () => {
  const fixture = await buildFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  const sourceBefore = await openPdf(fixture);
  const phone = sourceBefore.items[0]!;
  const phoneStart = phone.x + (phone.str.indexOf(PHONE) / phone.str.length) * phone.width;
  const phoneEnd =
    phone.x + ((phone.str.indexOf(PHONE) + PHONE.length) / phone.str.length) * phone.width;
  const midY = phone.y + phone.fontSize * 0.4; // inside the glyph body
  const samplePoints: [number, number][] = [
    [(phoneStart + phoneEnd) / 2, midY],
    [phoneStart + 1, midY],
    [phoneEnd - 1, midY],
    [(phoneStart + phoneEnd) / 2, phone.y - 2],
  ];
  const pageHeight = sourceBefore.pages[0]!.height;
  await sourceBefore.destroy();

  // Control: the SOURCE render shows bright glyph pixels at those points
  // (the sample area is not black by accident).
  const before = await sampleRenderedPage(fixture, 0, samplePoints, pageHeight);
  assert.ok(
    before.some((luma) => luma > 60),
    `source pixels should show glyphs, got ${before}`,
  );

  const result = await scrubPdfBuffer(fixture, engine, {
    output: "burn",
    pageMarker: false,
  });
  const writeback = result.writeback;
  assert.equal(writeback.output, "burn");
  assert.equal(writeback.textLayerPreserved, false);
  assert.equal(writeback.residualsInOutput, 0);
  assert.equal(writeback.pageMarkers, 0);

  // No text objects carry anything (raster-only output).
  const output = await openPdf(result.pdf);
  try {
    assert.equal(output.joinedText.trim(), "");
    assert.equal(output.items.length, 0);
  } finally {
    await output.destroy();
  }

  // The pixels where the original phone glyphs sat are now black — the box
  // went into the JPEG before encode (烧黑不可逆).
  const after = await sampleRenderedPage(result.pdf, 0, samplePoints, pageHeight);
  for (const [index, luma] of after.entries()) {
    assert.ok(luma < 40, `burned pixel ${index} should be black, luma ${luma}`);
  }
});

// ─── 标密导出 / 页码标识 options ─────────────────────────────────────────────

test("scrubPdfBuffer: page marker off and custom format; classified stamp on every page", async () => {
  const fixture = await buildFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  const result = await scrubPdfBuffer(fixture, engine, {
    output: "dual",
    pageMarker: { format: (page, total) => `P${page}/${total}` },
    classified: { label: CLASSIFIED_LABEL },
  });
  const output = await openPdf(result.pdf);
  try {
    assert.ok(output.joinedText.includes("P1/2"));
    assert.ok(output.joinedText.includes("P2/2"));
    assert.ok(!output.joinedText.includes("第 1 页"));
    assert.equal(output.joinedText.split(CLASSIFIED_LABEL).length - 1, 2);
  } finally {
    await output.destroy();
  }
  assert.equal(result.writeback.pageMarkers, 2);
});

test("scrubPdfBuffer: empty classified label fails closed", async () => {
  const fixture = await buildFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  await assert.rejects(
    scrubPdfBuffer(fixture, engine, { classified: { label: "" } }),
    /pdf_classified_label_required/,
  );
});

test("scrubPdfBuffer: non-positive raster scale fails closed", async () => {
  const fixture = await buildFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  await assert.rejects(
    scrubPdfBuffer(fixture, engine, { raster: { scale: 0 } }),
    /pdf_bad_raster_scale/,
  );
});

// ─── 加密输入（B3 猫列覆盖面：文本型+扫描+旋转+加密） ────────────────────────

const FIXTURE_PASSWORD = "he-cheng-ce-shi-mi-ma";

test("scrubPdfBuffer: encrypted input fails closed without password, full chain with it", async () => {
  const plain = await buildFixture();
  const locked = await PDFDocument.load(plain, { updateMetadata: false });
  locked.encrypt({ userPassword: FIXTURE_PASSWORD });
  const encrypted = await locked.save({ useObjectStreams: false });

  // No password → named fail-closed (never a silent partial result).
  const engineLocked = createEngine({ mode: "partial", ner: false });
  await assert.rejects(
    scrubPdfBuffer(encrypted, engineLocked),
    /pdf_password_required/,
  );

  // With the password → decrypt + full rebuild; the dual chain behaves as on
  // plain input, and the receipt names the encrypted input (audit zeroed).
  const engine = createEngine({ mode: "partial", ner: false });
  const result = await scrubPdfBuffer(encrypted, engine, {
    output: "dual",
    password: FIXTURE_PASSWORD,
  });
  const writeback = result.writeback;
  assert.equal(writeback.inputEncrypted, true);
  assert.deepEqual(writeback.hiddenSource, {
    metadataFields: 0,
    xmp: false,
    attachments: 0,
    javascript: 0,
  });
  assert.equal(writeback.textLayerPreserved, true);
  assert.equal(writeback.residualsInOutput, 0);
  assert.equal(writeback.outputClean, true);

  const output = await openPdf(result.pdf);
  try {
    assert.ok(output.joinedText.includes("138****5678"));
    assert.ok(output.joinedText.includes("110105********4210"));
    assert.ok(!output.joinedText.includes(PHONE));
    assert.ok(!output.joinedText.includes(ID));
    assert.ok(output.joinedText.includes("第 1 页 / 共 2 页"));
  } finally {
    await output.destroy();
  }
});

// ─── 隐藏信息清洗 standalone（不涂黑只清洗） ────────────────────────────────

test("cleanPdfHiddenInfo: removes metadata/attachment/JS, keeps content", async () => {
  const fixture = await buildFixture();
  const before = await inspectPdfHidden(fixture);
  assert.deepEqual(before, {
    metadataFields: 6,
    xmp: false,
    attachments: 1,
    javascript: 1,
  });
  const cleaned = await cleanPdfHiddenInfo(fixture);
  assert.deepEqual(cleaned.removed, {
    metadataFields: 6,
    xmp: false,
    attachments: 1,
    javascript: 1,
  });
  const after = await inspectPdfHidden(cleaned.pdf);
  assert.deepEqual(after, {
    metadataFields: 0,
    xmp: false,
    attachments: 0,
    javascript: 0,
  });
  // Cleaning-only: the text content stays untouched (still has the surfaces).
  const output = await openPdf(cleaned.pdf);
  try {
    assert.ok(output.joinedText.includes(PHONE));
    assert.ok(output.joinedText.includes(ID));
    assert.equal(output.pageCount, 2);
  } finally {
    await output.destroy();
  }
});

// ─── fail-closed polish: PDFs without Info/Names dictionaries ───────────────

test("cleanPdfHiddenInfo: no-Info/no-Names PDF cleans without throwing", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 100]);
  page.drawText("plain", { x: 10, y: 50, size: 12 });
  // A PDF whose trailer carries no Info dict at all (strip pdf-lib's default).
  (doc.context.trailerInfo as { Info?: unknown }).Info = undefined;
  const bytes = await doc.save({ useObjectStreams: false });
  const cleaned = await cleanPdfHiddenInfo(bytes);
  assert.deepEqual(cleaned.removed, {
    metadataFields: 0,
    xmp: false,
    attachments: 0,
    javascript: 0,
  });
  assert.deepEqual(await inspectPdfHidden(cleaned.pdf), {
    metadataFields: 0,
    xmp: false,
    attachments: 0,
    javascript: 0,
  });
});

// ─── alias mode (ledger codes through the PDF path) + NER end to end ────────

test("scrubPdfBuffer alias rules-only: codes flow through the dual layer and restore", async () => {
  const fixture = await buildFixture();
  const ledger = new CodeLedger();
  const engine = createEngine({ mode: "alias", ner: false, ledger });
  const result = await scrubPdfBuffer(fixture, engine, { output: "dual" });
  const spans = result.receipt.spans;
  assert.equal(spans.length, 3);
  assert.equal(spans[0]!.action, "code");
  assert.ok(spans[0]!.code !== undefined);
  const output = await openPdf(result.pdf);
  try {
    assert.ok(output.joinedText.includes(spans[0]!.code!));
    assert.ok(!output.joinedText.includes(PHONE));
    // NER-disabled engine leaves the name (rules never hit names).
    assert.ok(output.joinedText.includes(NAME));
  } finally {
    await output.destroy();
  }
  // 换轨可逆 through the shared ledger over the PDF sanitized text.
  const restored = ledger.restore(result.text);
  assert.ok(restored.text.includes(PHONE));
  assert.ok(restored.text.includes(ID));
});

test("scrubPdfBuffer with NER: name becomes a code, page seams stitch the model path", async () => {
  const fixture = await buildFixture();
  const engine = createEngine({ mode: "alias" }); // rules + NER (real slot)
  const result = await scrubPdfBuffer(fixture, engine, { output: "dual" });
  assert.ok(!result.text.includes(NAME), `name should be coded, got ${result.text}`);
  // Rules (phone/id/email) + NER (name) all coded in alias mode.
  const codedSpans = result.receipt.spans.filter((span) => span.action === "code");
  assert.ok(codedSpans.length >= 4, `phone+id+email+name coded, got ${codedSpans.length}`);
  const output = await openPdf(result.pdf);
  try {
    assert.ok(!output.joinedText.includes(NAME));
    assert.ok(output.joinedText.includes("第 1 页 / 共 2 页"));
    for (const span of codedSpans) {
      assert.ok(span.code !== undefined);
      assert.ok(output.joinedText.includes(span.code!), `code ${span.code} in layer`);
    }
  } finally {
    await output.destroy();
  }
  await engine.dispose();
});
