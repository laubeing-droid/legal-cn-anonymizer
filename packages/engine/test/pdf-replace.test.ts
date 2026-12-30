// PDF vector in-place replacement tests (ticket F10 — ledger row B3
// extension): content-stream Tj/TJ operand in-place rewrite, no
// rasterization, vector + text-layer double fidelity. The named fixture
// assertions per the ticket:
//   文本层保留 — the sanitized text layer keeps untouched fragments plus the
//                replacement text; original surfaces gone (residuals 0);
//   版面对照   — untouched page content streams stay byte-identical and the
//                rendered pixels match outside the replaced box; inside the
//                box the replacement glyphs render as vector (not blackened);
//   替换往返   — alias mode writes ledger codes into the glyphs and the
//                matter code table restores the surfaces (round-trip).
// Plus: width re-fit (近似回配) exact Tz value, TJ kern bookkeeping, fallback
// font for unencodable chars, zero-change passthrough, default-off
// (replace never the default), misalign fail-closed (pdfjs synthesized
// spaces), CLI --pdf-mode exposure.
// Synthetic material only — invented phones/names/ids. Run: npm test.

import assert from "node:assert/strict";
import zlib from "node:zlib";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import {
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from "@cantoo/pdf-lib";
import fontkit from "@cantoo/fontkit";
import { createCanvas, loadImage } from "@napi-rs/canvas";

import { createEngine } from "../src/engine.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import { scrubPdfBuffer } from "../src/writeback/pdf.ts";
import { alignPage, parseToUnicode, rewritePdfContentStreams } from "../src/writeback/pdf-replace.ts";
import { openPdf } from "../src/writeback/pdf-read.ts";
import {
  makeFontChannelFixture,
  MASTER_FONT_PATH,
  type FontChannelFixture,
} from "../eval/font-channel.ts";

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

// Synthetic surfaces (invented; the id carries a valid GB 11643 check digit).
const NAME = "张伟";
const PHONE = "13812345678";
const ID = "110105199003074210";
const EMAIL = "test.user@example.com";
const LINE1 = `原告${NAME}，联系电话${PHONE}，请查收。`;
const LINE2 = `证件号${ID}，邮箱${EMAIL}。`;
const LINE1_BENIGN = "无敏感内容的段落，只是普通文字。";

// For the pinned static CJK face, advanceWidth is the hmtx advance. The
// general fontkit getter also draws every CFF outline for its *other* metrics.
// pdf-lib needs only the glyph id, Unicode and horizontal advance to emit W
// and ToUnicode. Keep all glyphs, actual font bytes and original text layout.
const fullFontkit = {
  create(bytes: Uint8Array) {
    const face = fontkit.create(bytes);
    if (!("glyphForCodePoint" in face) || "HVAR" in face) throw Error("expected static fixture font");
    const { metrics } = (face as typeof face & {
      hmtx: { metrics: { length: number; get(index: number): { advance: number } } };
    }).hmtx;
    const glyphForCodePoint = (cp: number) => {
      const glyph = face.glyphForCodePoint(cp);
      if (!glyph) return null;
      const { id, codePoints } = glyph;
      return { id, codePoints, advanceWidth: metrics.get(Math.min(id, metrics.length - 1)).advance };
    };
    return Object.assign(Object.create(face), { layout: face.layout.bind(face), glyphForCodePoint });
  },
};

// Share immutable fixture bytes only. Every test parses its own copy.
let fullFixture: Promise<Uint8Array> | undefined;
async function buildFixture(subset = false): Promise<Uint8Array> {
  if (subset) return createFixture(true);
  fullFixture ??= createFixture(false);
  return (await fullFixture).slice();
}

async function createFixture(subset: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(subset ? fontkit : fullFontkit);
  const font = await doc.embedFont(FONT_BYTES(), { subset });
  const page1 = doc.addPage([595, 842]);
  page1.drawText(LINE1, { x: 60, y: 760, size: 14, font });
  const page2 = doc.addPage([595, 842]);
  page2.drawText(LINE2, { x: 60, y: 760, size: 14, font });
  // page 3: benign control page (版面对照 needs a page the rewriter never touches)
  const page3 = doc.addPage([595, 842]);
  page3.drawText(LINE1_BENIGN, { x: 60, y: 760, size: 14, font });
  return doc.save({ useObjectStreams: false });
}

async function buildBenignFixture(): Promise<Uint8Array> {
  // Copy the control page, not the sensitive pages or their streams.
  const source = await PDFDocument.load(await buildFixture());
  const doc = await PDFDocument.create();
  const [control] = await doc.copyPages(source, [2]);
  doc.addPage(control!);
  return doc.save({ useObjectStreams: false });
}

/** The embedded font's resource name (unslashed) and reverse code map of a
 *  saved doc's first page — fixture code bytes come from the doc's own
 *  ToUnicode so parser/pdfjs/extraction stay self-consistent. */
async function fontSurfaceOf(saved: Uint8Array): Promise<{
  doc: PDFDocument;
  name: string;
  reverse: Map<string, { code: number; len: number }>;
}> {
  const doc = await PDFDocument.load(saved, { ignoreEncryption: true, updateMetadata: false });
  const resources = doc.context.lookup(doc.getPage(0).node.get(PDFName.of("Resources")), PDFDict);
  const fonts = doc.context.lookup(resources.get(PDFName.of("Font")), PDFDict);
  const key = [...fonts.keys()][0]!;
  const fontName = key.asString().startsWith("/") ? key.asString().slice(1) : key.asString();
  const fdict = doc.context.lookup(fonts.get(key), PDFDict);
  const toUni = doc.context.lookup(fdict.get(PDFName.of("ToUnicode"))) as PDFRawStream;
  const maps = parseToUnicode(decodePDFRawStream(toUni).decode());
  return { doc, name: fontName, reverse: maps.reverse };
}

/** Literal-string content whose code bytes are octal-escaped (raw bytes that
 *  collide with PDF string delimiters get the escape form). */
function literalOf(reverse: Map<string, { code: number; len: number }>, text: string): string {
  return [...text]
    .flatMap((ch) => {
      const entry = reverse.get(ch);
      if (entry === undefined) throw new Error(`fixture code missing for: ${ch}`);
      const bytes: number[] = [];
      for (let k = entry.len - 1; k >= 0; k -= 1) bytes.push((entry.code >> (8 * k)) & 0xff);
      return bytes;
    })
    .map((b) =>
      b === 0x28 || b === 0x29 || b === 0x5c
        ? `\\${String.fromCharCode(b)}`
        : `\\${b.toString(8).padStart(3, "0")}`,
    )
    .join("");
}

/** Two-page fixture: page 1 carries a hand-written content stream with a TJ
 *  array (id split across elements + kerns) and a `'` operator line (phone);
 *  page 2 is a plain drawText line. Returns the pdf bytes plus the original
 *  stream text and the escaped `mail:` element (stream-level asserts match
 *  the escaped literal bytes, not ASCII). */
async function buildTjFixture(): Promise<{ bytes: Uint8Array; content: string; mailLiteral: string; idTailLiteral: string }> {
  // Page 1 gets its content replaced below. Page 2 remains a plain line.
  const source = await PDFDocument.load(await buildFixture());
  const doc = await PDFDocument.create();
  for (const page of await doc.copyPages(source, [0, 1])) doc.addPage(page);
  const saved = await doc.save({ useObjectStreams: false });
  const surface = await fontSurfaceOf(saved);
  const mailLiteral = literalOf(surface.reverse, "mail:");
  const idTailLiteral = literalOf(surface.reverse, "03074210");
  const content = [
    "q",
    "BT",
    `/${surface.name} 12 Tf`,
    "1 0 0 1 60 700 Tm",
    `[(${literalOf(surface.reverse, "ID:")}) 30 (${literalOf(surface.reverse, "1101051990")}) 40 (${literalOf(
      surface.reverse,
      "03074210",
    )}) -20 (${mailLiteral}) 20 (${literalOf(surface.reverse, EMAIL)})] TJ`,
    "ET",
    "Q",
    "BT",
    `/${surface.name} 10 Tf`,
    "1 0 0 1 60 660 Tm",
    `(${literalOf(surface.reverse, "phone:")}${literalOf(surface.reverse, PHONE)}) '`,
    "ET",
    "Q",
    "",
  ].join("\n");
  const contents = surface.doc.context.lookup(surface.doc.getPage(0).node.get(PDFName.of("Contents")));
  const stream = surface.doc.context.lookup(contents.get(0)) as PDFRawStream;
  stream.updateContents(new Uint8Array(zlib.deflateSync(Buffer.from(content, "latin1"))));
  return { bytes: await surface.doc.save({ useObjectStreams: false }), content, mailLiteral, idTailLiteral };
}

async function decodedPageStream(pdf: Uint8Array, pageIndex: number): Promise<string> {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  const contents = doc.context.lookup(doc.getPage(pageIndex).node.get(PDFName.of("Contents")));
  const stream = doc.context.lookup(contents.get(0)) as PDFRawStream;
  return Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
}

const SAMPLE_SCALE = 2;

async function samplePixels(
  pdf: Uint8Array,
  pageIndex: number,
  pointsPdfSpace: [number, number][],
  pageHeight: number,
): Promise<number[]> {
  const source = await openPdf(pdf);
  const jpeg = await source.rasterizePage(pageIndex, [], { scale: SAMPLE_SCALE, jpegQuality: 100 });
  await source.destroy();
  const image = await loadImage(jpeg);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  // One readback per raster. Reading one pixel in a loop makes some
  // canvas backends repeatedly materialize the full bitmap.
  const data = ctx.getImageData(0, 0, image.width, image.height).data;
  return pointsPdfSpace.map(([x, y]) => {
    const col = Math.round(x * SAMPLE_SCALE);
    const row = Math.round((pageHeight - y) * SAMPLE_SCALE);
    assert.ok(col >= 0 && col < image.width && row >= 0 && row < image.height);
    const index = (row * image.width + col) * 4;
    return (data[index]! + data[index + 1]! + data[index + 2]!) / 3;
  });
}

// ─── 文本层保留 + 双保真 + 诚实回执 ──────────────────────────────────────────

test("scrubPdfBuffer replace: text layer kept in place, surfaces gone, receipt honest", async () => {
  const fixture = await buildFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  const result = await scrubPdfBuffer(fixture, engine, { output: "replace", pageMarker: false });

  const spans = result.receipt.spans as { type: string; action: string; page: number }[];
  assert.equal(spans.length, 3); // phone / id / email
  assert.equal(spans[0]!.type, "phone");

  const writeback = result.writeback;
  assert.equal(writeback.output, "replace");
  assert.equal(writeback.reversible, true); // 原位替换=可逆面（账本 restore 往返）
  assert.equal(writeback.redactionBoxes, 0); // 无栅格化 → 无涂黑框
  assert.equal(writeback.textLayerPreserved, true);
  assert.equal(writeback.residualsInOutput, 0);
  assert.equal(writeback.pages, 3);
  assert.equal(writeback.outputClean, false); // 原位路径不做隐藏清洗（诚实：元数据仍在）
  const detail = writeback.replaceDetail!;
  assert.equal(detail.editsApplied, 3);
  assert.equal(detail.streamsRewritten, 2);
  assert.equal(detail.untouchedStreams, 1); // page 3 (benign) untouched
  assert.equal(detail.widthFits, 3); // 宽度近似回配已应用
  assert.equal(detail.kernsDropped, 0);
  assert.equal(detail.fallbackFontPages, 0);
  assert.equal(detail.passthrough, false);

  // 文本层保留：净化文本就位、原表面消失、未脱敏片段逐字存活
  const output = await openPdf(result.pdf);
  try {
    assert.ok(output.joinedText.includes("138****5678"));
    assert.ok(output.joinedText.includes("110105********4210"));
    assert.ok(output.joinedText.includes("原告张伟，联系电话"));
    assert.ok(output.joinedText.includes("证件号"));
    assert.ok(output.joinedText.includes("无敏感内容的段落，只是普通文字。"));
    assert.ok(!output.joinedText.includes(PHONE));
    assert.ok(!output.joinedText.includes(ID));
    assert.ok(!output.joinedText.includes(EMAIL));
    assert.equal(output.pageCount, 3);
  } finally {
    await output.destroy();
  }
  await engine.dispose();
});

test("scrubPdfBuffer: default output stays dual (replace ships off) and dual declares irreversible", async () => {
  const fixture = await buildFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  const result = await scrubPdfBuffer(fixture, engine, { pageMarker: false });
  assert.equal(result.writeback.output, "dual");
  assert.equal(result.writeback.reversible, false);
  assert.equal(result.writeback.replaceDetail, undefined);
  await engine.dispose();
});

// ─── 版面对照：未触流逐字节恒等 + 像素对照（框外恒等、框内换字形非涂黑） ─────

test("scrubPdfBuffer replace: untouched page stream byte-identical and pixels match (版面对照)", async () => {
  const fixture = await buildFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  const result = await scrubPdfBuffer(fixture, engine, { output: "replace", pageMarker: false });

  // 未触碰页（第 3 页，无敏感内容）：内容流解码字节逐字节恒等（原位不改一字）
  const before = await decodedPageStream(fixture, 2);
  const after = await decodedPageStream(result.pdf, 2);
  assert.equal(after, before);

  // 未触碰页：渲染像素全等（栅格对照抽样 5×5 网格）
  const grid: [number, number][] = [];
  for (const gx of [80, 180, 280, 380, 480]) {
    for (const gy of [700, 740, 760, 780, 820]) grid.push([gx, gy]);
  }
  const pageHeight = 842;
  const srcPixels = await samplePixels(fixture, 2, grid, pageHeight);
  const outPixels = await samplePixels(result.pdf, 2, grid, pageHeight);
  for (let i = 0; i < grid.length; i += 1) {
    assert.ok(Math.abs(srcPixels[i]! - outPixels[i]!) <= 2, `page3 pixel ${i}: ${srcPixels[i]} vs ${outPixels[i]}`);
  }

  // 编辑页：沿文本行密集采样（2pt 步进）——替换区外的像素恒等，替换区内
  // 字形变化（矢量替换非涂黑：输出侧必须有非白墨迹）
  const source = await openPdf(fixture);
  const item = source.items[0]!;
  const phoneIdx = item.str.indexOf(PHONE);
  // proportional bounds are approximate on mixed CJK/ASCII lines — pad the
  // replaced range generously; the strip sampling guarantees ink hits.
  const approxX0 = item.x + (phoneIdx / item.str.length) * item.width - 24;
  const approxX1 = item.x + ((phoneIdx + PHONE.length) / item.str.length) * item.width + 36;
  const stripY = item.y + item.fontSize * 0.4;
  await source.destroy();
  const xs: number[] = [];
  for (let x = 50; x <= 545; x += 2) xs.push(x);
  const points: [number, number][] = xs.map((x) => [x, stripY]);
  const srcStrip = await samplePixels(fixture, 0, points, pageHeight);
  const outStrip = await samplePixels(result.pdf, 0, points, pageHeight);
  let insideDiff = 0;
  let outsideMismatch = 0;
  let outInkInBox = 0;
  let srcInkAnywhere = 0;
  for (let i = 0; i < xs.length; i += 1) {
    const inBox = xs[i]! >= approxX0 && xs[i]! <= approxX1;
    if (Math.abs(srcStrip[i]! - outStrip[i]!) > 2) {
      if (inBox) insideDiff += 1;
      else outsideMismatch += 1;
    }
    if (inBox && outStrip[i]! < 250) outInkInBox += 1;
    if (srcStrip[i]! < 250) srcInkAnywhere += 1;
  }
  assert.ok(srcInkAnywhere > 10, `sanity: source line should carry ink, got ${srcInkAnywhere} ink samples`);
  assert.equal(outsideMismatch, 0, `pixels outside the replaced range must be identical (${outsideMismatch} moved)`);
  assert.ok(insideDiff > 0, `replaced range should render different glyphs (${insideDiff} samples differ)`);
  assert.ok(outInkInBox > 0, `replacement glyphs must be vector ink (${outInkInBox} ink samples)`);
  await engine.dispose();
});

// ─── 替换往返：alias 模式 + 账本 restore ─────────────────────────────────────

test("scrubPdfBuffer replace alias: ledger codes become the glyphs and restore round-trips (替换往返)", async () => {
  const fixture = await buildFixture();
  const ledger = new CodeLedger();
  const engine = createEngine({ mode: "alias", ner: false, ledger });
  const result = await scrubPdfBuffer(fixture, engine, { output: "replace", pageMarker: false });
  const spans = result.receipt.spans as { action: string; code?: string }[];
  assert.ok(spans.length >= 3);
  assert.ok(spans.every((span) => span.action === "code" && span.code !== undefined));

  const output = await openPdf(result.pdf);
  try {
    for (const span of spans) {
      assert.ok(output.joinedText.includes(span.code!), `code ${span.code} in the text layer`);
    }
    assert.ok(!output.joinedText.includes(PHONE));
    assert.ok(!output.joinedText.includes(ID));
  } finally {
    await output.destroy();
  }
  // 账本 restore 往返：净化文本 → 原表面
  const restored = ledger.restore(result.text);
  assert.ok(restored.text.includes(PHONE));
  assert.ok(restored.text.includes(ID));
  assert.ok(restored.text.includes(EMAIL));
  await engine.dispose();
});

// ─── TJ / ' / 字距 / 跨元素替换 + 宽度回配精确值 ─────────────────────────────

test("scrubPdfBuffer replace: TJ array with kerns, cross-element region, ' operator, exact Tz fit", async () => {
  const tj = await buildTjFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  const result = await scrubPdfBuffer(tj.bytes, engine, { output: "replace", pageMarker: false });

  const detail = result.writeback.replaceDetail!;
  assert.equal(detail.editsApplied, 5); // id+email (TJ, page 1) + phone (') + id+email (page 2)
  assert.equal(detail.kernsDropped, 1); // the 40 kern between the split id halves
  assert.equal(detail.widthFits, 5); // 宽度近似回配 per replaced region
  assert.ok(result.writeback.textLayerPreserved);
  assert.equal(result.writeback.residualsInOutput, 0);

  // 文本层：跨元素拼接的 id 与 ' 行的 phone 都以替换文本就位，元素文本保留
  const output = await openPdf(result.pdf);
  try {
    assert.ok(output.joinedText.includes("ID:110105********4210"));
    assert.ok(output.joinedText.includes("mail:"));
    assert.ok(output.joinedText.includes("phone:138****5678"));
    assert.ok(!output.joinedText.includes(EMAIL));
    assert.ok(!output.joinedText.includes(PHONE));
  } finally {
    await output.destroy();
  }

  // 内容流级断言：保留字距（-20/20/30）仍在、被吞字距（40）消失、
  // 未触元素字节（转义字面量）逐字存活、替换算子序列（Tz 回配）就位
  const stream = await decodedPageStream(result.pdf, 0);
  assert.ok(stream.includes(" Tj"), "replacement operators present");
  assert.ok(/[\d.]+ Tz <[0-9A-F]+> Tj [\d.]+ Tz/.test(stream), `width re-fit wrap present: ${stream.slice(0, 400)}`);
  assert.ok(stream.includes(" -20 "), "boundary kern -20 survives");
  assert.ok(!stream.includes(" -40 "), "swallowed kern 40 gone");
  assert.ok(stream.includes(`(${tj.mailLiteral})`), "untouched element bytes survive verbatim");
  assert.ok(!stream.includes(tj.idTailLiteral), "consumed element bytes gone");
  // phone 11 digits → 7 digits + 4 stars: exact fit = round(100*6105/5753)/100
  assert.ok(stream.includes("106.12 Tz"), `exact width fit value 106.12 expected in: ${stream.slice(0, 300)}`);
  await engine.dispose();
});

// ─── 兜底字体：源子集缺替换字形 ───────────────────────────────────────────────

test("scrubPdfBuffer replace: unencodable chars fall back to an added embedded font", async () => {
  const fixture = await buildFixture(true); // subset lacks the '*' glyph
  const engine = createEngine({ mode: "partial", ner: false });
  const result = await scrubPdfBuffer(fixture, engine, { output: "replace", pageMarker: false });
  const detail = result.writeback.replaceDetail!;
  assert.equal(detail.fallbackFontPages, 2); // both pages need '*'
  assert.ok(result.writeback.textLayerPreserved);
  assert.equal(result.writeback.residualsInOutput, 0);
  const output = await openPdf(result.pdf);
  try {
    assert.ok(output.joinedText.includes("138****5678"));
    assert.ok(output.joinedText.includes("110105********4210"));
    assert.ok(!output.joinedText.includes(PHONE));
    assert.ok(!output.joinedText.includes(ID));
  } finally {
    await output.destroy();
  }
  await engine.dispose();
});

// ─── 零变更 passthrough（原位诚实：无写入即无改写） ──────────────────────────

test("scrubPdfBuffer replace: zero changes and no stamps pass the input bytes through untouched", async () => {
  const fixture = await buildBenignFixture();
  const engine = createEngine({ mode: "partial", ner: false });
  const result = await scrubPdfBuffer(fixture, engine, { output: "replace", pageMarker: false });
  assert.deepEqual(result.writeback.replaceDetail, {
    editsApplied: 0,
    stringsRewritten: 0,
    streamsRewritten: 0,
    untouchedStreams: 0,
    kernsDropped: 0,
    widthFits: 0,
    widthFitSkipped: 0,
    fallbackFontPages: 0,
    passthrough: true,
  });
  assert.ok(Buffer.from(result.pdf).equals(Buffer.from(fixture)));
  assert.equal(result.writeback.reversible, true);
  await engine.dispose();
});

// ─── fail-closed：pdfjs/操作符分歧 → 具名拒（alignment guard 单元断言） ──────

test("pdf-replace alignment guard: extraction/operator divergence fails closed with pdf_replace_text_misalign", () => {
  // The replace path refuses to rewrite whenever the pdfjs extraction and the
  // operator decode diverge at character level (empirically seen with pdfjs
  // synthesized word gaps on huge TJ kerns). Unit-exercise the guard: an
  // inserted space on the pdfjs side must throw the named error, the happy
  // path maps 1:1, and inserted EOL newlines skip without failing.
  const segment = {
    op: "TJ",
    elements: [],
    text: "ID:110105199003074210mail:test.user@example.com",
    textStart: 0,
    opTokenStart: 0,
    opTokenEnd: 0,
    operandStart: 0,
    operandEnd: 0,
    font: { name: "F", maps: { forward: new Map(), lengths: [], reverse: new Map() }, width: undefined },
    fontSize: 12,
    tz: 100,
    streamIndex: 0,
  } as unknown as import("../src/writeback/pdf-replace.ts").Segment;
  const opText = "ID:110105199003074210mail:test.user@example.com";

  // happy path: identical chars map 1:1; trailing inserted newline skips
  const ok = alignPage(`${opText}\n`, [segment]);
  assert.equal(ok.length, opText.length + 1);
  for (let i = 0; i < opText.length; i += 1) assert.equal(ok[i], i);

  // divergence: pdfjs synthesized a space the operators never produced
  assert.throws(
    () => alignPage(`${opText.slice(0, 20)} ${opText.slice(20)}`, [segment]),
    /pdf_replace_text_misalign/,
  );

  // divergence the other way: an operator char pdfjs never extracted
  assert.throws(
    () => alignPage(opText.slice(0, opText.length - 1), [segment]),
    /pdf_replace_text_misalign/,
  );
});

// ─── CLI --pdf-mode 参数暴露（默认关：显式 replace 才启用） ──────────────────

const tempRoots: string[] = [];
after(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

function freshRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, "..", "src", "cli", "lca.ts");

function runCli(args: readonly string[], env: Record<string, string>): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: "utf8",
    timeout: 240_000,
    env: { ...process.env, ...env },
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

test("CLI replace rejects delivery without NER; only the library returns a private draft", async () => {
  const dir = freshRoot("lca-pdf-f10-");
  const inPath = join(dir, "case.pdf");
  const outPath = join(dir, "case.sanitized.pdf");
  const original = await buildFixture();
  writeFileSync(inPath, original);
  const run = runCli(
    ["scrub", "--in", inPath, "--out", outPath, "--pdf-mode", "replace", "--no-ner"],
    { LCA_VAULT_ROOT: fontFixture.vaultRoot },
  );
  // An explicit --no-ner is useful for a deterministic private draft, but
  // cannot supersede the CLI requirement for reviewed external delivery.
  assert.equal(run.status, 5);
  assert.match(run.stderr, /delivery_blocked: ner_disabled/);
  assert.equal(run.stdout, "");
  assert.equal(existsSync(outPath), false);
  assert.equal(readFileSync(inPath).equals(original), true);

  const engine = createEngine({mode: "partial", ner: false});
  try {
    const {pdf, writeback} = await scrubPdfBuffer(original,engine,{output:"replace"});
    assert.equal(Buffer.from(pdf).includes(original), false, "no embedded original PDF revision");
    const output = await openPdf(pdf);
    try {
      assert.ok(output.joinedText.includes("138****5678"));
      assert.ok(!output.joinedText.includes(PHONE));
    } finally {
      await output.destroy();
    }
    assert.equal(writeback.output, "replace");
    assert.equal(writeback.reversible, true);
    assert.equal(writeback.residualsInOutput,0);
    assert.equal(writeback.textLayerPreserved,true);
  } finally {
    await engine.dispose();
  }
});

test("cli scrub pdf: --pdf-mode replace without --out is a usage error (exit 2)", async () => {
  const dir = freshRoot("lca-pdf-f10-b-");
  const inPath = join(dir, "case.pdf");
  writeFileSync(inPath, await buildFixture());
  const run = runCli(["scrub", "--in", inPath, "--pdf-mode", "replace", "--no-ner"], {
    LCA_VAULT_ROOT: fontFixture.vaultRoot,
  });
  assert.equal(run.status, 2);
  assert.ok(run.stderr.includes("--out"));
});

test("cli scrub pdf: unknown --pdf-mode value is a usage error (exit 2)", async () => {
  const dir = freshRoot("lca-pdf-f10-c-");
  const inPath = join(dir, "case.pdf");
  const outPath = join(dir, "out.pdf");
  writeFileSync(inPath, await buildFixture());
  const run = runCli(["scrub", "--in", inPath, "--out", outPath, "--pdf-mode", "inplace", "--no-ner"], {
    LCA_VAULT_ROOT: fontFixture.vaultRoot,
  });
  assert.equal(run.status, 2);
  assert.ok(run.stderr.includes("--pdf-mode must be one of burn, dual, replace"));
});

// ─── rewritePdfContentStreams 工具面：零变更返回 passthrough 明细 ─────────────

test("rewritePdfContentStreams: zero changes report passthrough without touching the doc", async () => {
  const fixture = await buildFixture();
  const source = await openPdf(fixture);
  try {
    const doc = await PDFDocument.load(fixture, { ignoreEncryption: true, updateMetadata: false });
    const detail = await rewritePdfContentStreams(doc, source, []);
    assert.equal(detail.passthrough, true);
    assert.equal(detail.editsApplied, 0);
    assert.equal(detail.untouchedStreams, 3);
  } finally {
    await source.destroy();
  }
});
