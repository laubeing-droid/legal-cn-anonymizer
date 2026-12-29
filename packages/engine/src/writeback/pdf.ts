// PDF writeback family (station 5, aggregated ledger row B3): pdfjs reads,
// @cantoo/pdf-lib writes. Five capabilities per the ticket:
//
//   烧黑 (burn)         — 参考机制：整页栅格化 jpeg 0.85 + 红框涂黑进位图
//                         (see pdf-read.ts)；原文本对象不进输出文件 = 不可逆。
//   双层文本层 (dual)   — burn 之上叠加不可见文本层（render mode 3，OCR 双层
//                         同构）：外观烧黑不可逆、文本层保留可检索；层内文本
//                         是净化文本（替换就位、原表面不进层）。
//   隐藏信息清洗 (clean) — 参考清单口径：元数据（Info 字段 + XMP）+ 隐藏对象
//                         （附件 EmbeddedFiles 名树 + 文档级 JavaScript 名树
//                         /OpenAction JS）。烧黑/双层输出整本重建，源隐藏对象
//                         天然不随行，回执附源/输出双向审计计数；另提供
//                         cleanPdfHiddenInfo 独立清洗（不涂黑只清洗）。
//   页码标识 (marker)    — 参考机制：导出页码标识回溯原页。逐页页脚标注
//                         "第 N 页 / 共 M 页"（可自定义格式），回执 span 经
//                         页缝声明携带 1 基源页码（engine pageSeams 同语义）。
//   标密导出 (classified) — 参考标密导出口径：逐页加盖密级标识章（红框红字，
//                         文案必填 fail-closed，无默认密级——不发明政策）。
//
// CJK 字体装载：Google 官方 NotoSansCJK SC（SIL OFL 1.1）subset 嵌入，
// 页码标识/密级章/双层文本层共用。字体不入 npm 包（票F7 渠道 assetId 裁决，
// 包体红线）：导出面经 modelReleaseTag 分发通道 vault 懒取——在场即用 /
// 缺席=首跑拉取 / 拉取不可用=具名 pdf_font_absent fail-closed+离线整包安装
// 指引（src/dist/font.ts 三态解析器）。
//
// 输出是全新装配的文档：源页面对象（文本/元数据/附件/JS）永不复制进输出，
// 不可逆由构造保证，不靠"盖住"。加密输入走 pdfjs 解密 + 整本重建（需
// password；无密码具名 pdf_password_required）。管线缝隙与 docx 写回同构：
// engine.scrubText 产 spans（页缝注入 → span 带源页码）→ spansToChanges 产
// 替换 → 逐项几何映射 → 逐页栅格化装配。

import * as fontkit from "@cantoo/fontkit";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFFont,
  PDFHexString,
  PDFName,
  PDFPage,
  PDFRef,
  PDFStream,
  PDFString,
  type PDFObject,
  degrees,
  rgb,
} from "@cantoo/pdf-lib";
import { resolvePdfFontBytes } from "../dist/font.ts";
import { spansToChanges, type WritebackSpan } from "./docx.ts";
import { rewritePdfContentStreams, type PdfReplaceDetail } from "./pdf-replace.ts";
import {
  openPdf,
  spanBoxes,
  type PdfOpenOptions,
  type PdfSource,
  type RedactionBox,
  type RasterOptions,
} from "./pdf-read.ts";

// Output modes are a closed set — the mutual-exclusion semantics (ticket F10):
//   burn    — pages rasterized; the face is destroyed by construction.
//   dual    — burn plus an invisible sanitized text layer; face still raster.
//   replace — content-stream in-place rewrite (pdf-replace.ts): no
//             rasterization, the face stays live vector text and the text
//             layer IS the sanitized text; 换轨 spans restore through the
//             matter code table. Default is dual — replace ships OFF (参考
//             机制 originalPdfReplaceEnabled 单机默认关的同口径).
export type PdfOutputMode = "burn" | "dual" | "replace";

export interface PdfWritebackOptions {
  /** 封闭三选一（互斥）：默认 "dual"。"burn" = 整页栅格化不可逆（无文本层）；
   *  "dual" = 烧黑 + 不可见净化文本层（外观不可逆且保留可检索性）；
   *  "replace" = 内容流矢量原位替换（不栅格化，可逆面，账本 restore 往返；
   *  显式传入才启用——默认关）。 */
  output?: PdfOutputMode;
  /** 加密 PDF 的打开密码（猫覆盖面；无密码具名 pdf_password_required）。 */
  password?: string;
  /** 栅格化参数：scale 2 = 144dpi；jpegQuality 85 = 参考口径 0.85。 */
  raster?: { scale?: number; jpegQuality?: number };
  /** 页码标识（默认开：第 N 页 / 共 M 页，页脚居中）。false 关闭。 */
  pageMarker?: false | { format?: (page: number, total: number) => string; size?: number };
  /** 标密导出：逐页密级标识章，label 必填（无默认密级，fail-closed）。 */
  classified?: { label: string; size?: number };
}

export interface PdfHiddenInfo {
  /** 源/输出 Info 字典中的用户数据字段数（Title/Author/Subject/Keywords/
   *  CreationDate/ModDate 非空计 1）。Creator/Producer 为工具签名不计。 */
  metadataFields: number;
  xmp: boolean;
  attachments: number;
  javascript: number;
}

export interface PdfWritebackReceipt {
  output: PdfOutputMode;
  pages: number;
  rasterScale: number;
  jpegQuality: number;
  /** 涂黑框数（跨 item 合并后实际落进位图的框）。 */
  redactionBoxes: number;
  replacementsApplied: number;
  /** dual：输出文本层逐项保留了未被脱敏的源文本。burn：恒 false（无文本层）。 */
  textLayerPreserved: boolean;
  /** 输出（文本层+全部文本对象）中仍能抽到的原 span 表面数（0 为预期）。 */
  residualsInOutput: number;
  pageMarkers: number;
  classifiedLabel: string | null;
  inputEncrypted: boolean;
  hiddenSource: PdfHiddenInfo;
  hiddenOutput: PdfHiddenInfo;
  outputClean: boolean;
  /** 可逆面声明（互斥语义，ticket F10）：replace=true——文档面仍是活文本，
   *  换轨 span 经 matter 账本 restore 往返可还原（遮轨 span 仍按其类型不可
   *  逆：面可逆≠span 可逆）；burn/dual=false——外观烧毁由构造保证，永不还
   *  原（文本层可逆性与面可逆性是两回事，见 C3 口径）。 */
  reversible: boolean;
  /** replace 模式专有明细（内容流原位改写计数）；burn/dual 缺席。 */
  replaceDetail?: PdfReplaceDetail;
}

export interface ScrubPdfResult {
  pdf: Uint8Array;
  /** 净化后的 joined 文本（双层文本层携带的内容）。 */
  text: string;
  /** engine 回执（spans 经页缝声明携带 1 基源页码 + verify 三门）。 */
  receipt: unknown;
  writeback: PdfWritebackReceipt;
}

/** 最小 span 源缝隙：engine 实例满足（scrubText 带 pageSeams 选项）。 */
export interface PdfSpanSource {
  scrubText(
    text: string,
    options?: { pageSeams?: readonly number[] },
  ): Promise<{
    text: string;
    receipt: { spans: readonly WritebackSpan[] };
  }>;
}

const EMPTY_HIDDEN: PdfHiddenInfo = { metadataFields: 0, xmp: false, attachments: 0, javascript: 0 };

// ─── 隐藏信息审计/清洗（参考清单口径：元数据 + 隐藏对象） ───────────────────

const METADATA_FIELD_NAMES = ["Title", "Author", "Subject", "Keywords", "CreationDate", "ModDate"];

// Soft lookups: pdf-lib's two-arg lookup(key, type) THROWS on absence; the
// audit/clean paths need absence as a value, not an exception.
function lookupMaybeDict(parent: PDFDict, name: string): PDFDict | undefined {
  const ref = parent.get(PDFName.of(name));
  if (ref === undefined) return undefined;
  const obj = parent.context.lookup(ref);
  return obj instanceof PDFDict ? obj : undefined;
}

function lookupMaybeArray(parent: PDFDict, name: string): PDFArray | undefined {
  const ref = parent.get(PDFName.of(name));
  if (ref === undefined) return undefined;
  const obj = parent.context.lookup(ref);
  return obj instanceof PDFArray ? obj : undefined;
}

function nonEmptyValue(dict: PDFDict, name: string): boolean {
  const value = dict.lookup(PDFName.of(name));
  if (value === undefined) return false;
  if (value instanceof PDFString || value instanceof PDFHexString) {
    return value.asString().length > 0;
  }
  return true; // dates / refs count as present
}

function nameTreeEntryCount(tree: PDFDict): number {
  let count = 0;
  const names = lookupMaybeArray(tree, "Names");
  if (names !== undefined) count += names.size() / 2;
  const kids = lookupMaybeArray(tree, "Kids");
  if (kids !== undefined) {
    for (let i = 0; i < kids.size(); i += 1) {
      const kid = kids.lookup(i);
      if (kid instanceof PDFDict) count += nameTreeEntryCount(kid);
    }
  }
  return count;
}

function namesTreeOf(doc: PDFDocument, treeName: string): PDFDict | undefined {
  const namesDict = lookupMaybeDict(doc.catalog, "Names");
  if (namesDict === undefined) return undefined;
  return lookupMaybeDict(namesDict, treeName);
}

function openActionIsJs(doc: PDFDocument): boolean {
  const openAction = lookupMaybeDict(doc.catalog, "OpenAction");
  if (openAction === undefined) return false;
  const s = openAction.lookup(PDFName.of("S"));
  return s instanceof PDFName && s.asString() === "/JavaScript";
}

function inspectDocumentHidden(doc: PDFDocument): PdfHiddenInfo {
  let metadataFields = 0;
  const infoRef = doc.context.trailerInfo.Info;
  const info = infoRef === undefined ? undefined : doc.context.lookup(infoRef, PDFDict);
  if (info !== undefined) {
    for (const name of METADATA_FIELD_NAMES) {
      if (nonEmptyValue(info, name)) metadataFields += 1;
    }
  }
  const embeddedTree = namesTreeOf(doc, "EmbeddedFiles");
  const jsTree = namesTreeOf(doc, "JavaScript");
  let embeddedStreams = 0;
  let scriptActions = 0;
  let metadataStreams = 0;
  const objects = doc.context.enumerateIndirectObjects().map(([, object]) => object);
  const seen = new Set<PDFObject>();
  while (objects.length) {
    const object = objects.pop()!;
    if (seen.has(object)) continue;
    seen.add(object);
    if (object instanceof PDFDict) {
      if (doc.context.lookup(object.get(PDFName.of("S")))?.toString() === "/JavaScript") scriptActions++;
      objects.push(...object.entries().map(([, value]) => value));
    } else if (object instanceof PDFArray) objects.push(...object.asArray());
    else if (object instanceof PDFStream) {
      const type = doc.context.lookup(object.dict.get(PDFName.of("Type")))?.toString();
      if (type === "/EmbeddedFile") embeddedStreams++;
      if (type === "/Metadata") metadataStreams++;
      objects.push(object.dict);
    }
  }
  return {
    metadataFields,
    xmp: doc.catalog.has(PDFName.of("Metadata")) || metadataStreams > 0,
    attachments: Math.max(embeddedStreams, embeddedTree === undefined ? 0 : nameTreeEntryCount(embeddedTree)),
    javascript: Math.max(scriptActions, (jsTree === undefined ? 0 : nameTreeEntryCount(jsTree)) + (openActionIsJs(doc) ? 1 : 0)),
  };
}

/** 审计一个 PDF 的隐藏信息（元数据字段/XMP/附件/文档级 JS 计数）。 */
export async function inspectPdfHidden(input: Uint8Array): Promise<PdfHiddenInfo> {
  const doc = await PDFDocument.load(input, { ignoreEncryption: true, updateMetadata: false });
  return inspectDocumentHidden(doc);
}

/** 独立隐藏信息清洗（不涂黑只清洗）：Info 用户数据字段/XMP/附件/文档级 JS。
 *  输出整本重存，Creator/Producer 置中性名。 */
export async function cleanPdfHiddenInfo(
  input: Uint8Array,
): Promise<{ pdf: Uint8Array; removed: PdfHiddenInfo }> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(input, { ignoreEncryption: true, updateMetadata: false });
  } catch (error) {
    throw new Error(`pdf_parse_failed:${error instanceof Error ? error.message : String(error)}`);
  }
  if (doc.isEncrypted) throw new Error("pdf_hidden_clean_encrypted_manual_review");
  const before = inspectDocumentHidden(doc);
  const infoRef = doc.context.trailerInfo.Info;
  const info = infoRef === undefined ? undefined : doc.context.lookup(infoRef, PDFDict);
  if (info !== undefined) {
    for (const key of info.keys()) info.delete(key);
  }
  const catalog = doc.catalog;
  catalog.delete(PDFName.of("Metadata"));
  const namesDict = lookupMaybeDict(catalog, "Names");
  let attachmentsRemoved = 0;
  let javascriptRemoved = 0;
  if (namesDict !== undefined) {
    const embeddedTree = lookupMaybeDict(namesDict, "EmbeddedFiles");
    if (embeddedTree !== undefined) {
      attachmentsRemoved = nameTreeEntryCount(embeddedTree);
      namesDict.delete(PDFName.of("EmbeddedFiles"));
    }
    const jsTree = lookupMaybeDict(namesDict, "JavaScript");
    if (jsTree !== undefined) {
      javascriptRemoved = nameTreeEntryCount(jsTree);
      namesDict.delete(PDFName.of("JavaScript"));
    }
  }
  if (openActionIsJs(doc)) {
    catalog.delete(PDFName.of("OpenAction"));
    javascriptRemoved += 1;
  }
  doc.setCreator("legal-cn-anonymizer");
  doc.setProducer("legal-cn-anonymizer");
  await doc.flush();
  // Associated files can also be attached to pages/structure objects via AF
  // or file-attachment annotations; JavaScript actions may be nested in AA.
  const containers = doc.context.enumerateIndirectObjects().map(([, object]) => object);
  const cleaned = new Set<PDFObject>();
  const removedPayload = (value: PDFObject): boolean => {
    const target = doc.context.lookup(value);
    return target instanceof PDFDict &&
      (doc.context.lookup(target.get(PDFName.of("S")))?.toString() === "/JavaScript" ||
       doc.context.lookup(target.get(PDFName.of("Subtype")))?.toString() === "/FileAttachment");
  };
  while (containers.length) {
    const object = containers.pop()!;
    if (cleaned.has(object)) continue;
    cleaned.add(object);
    if (object instanceof PDFDict) {
      object.delete(PDFName.of("AF"));
      object.delete(PDFName.of("Metadata"));
      for (const [key, value] of object.entries()) {
        if (removedPayload(value)) object.delete(key);
        else containers.push(value);
      }
    } else if (object instanceof PDFArray) {
      for (let i = object.size() - 1; i >= 0; i--) {
        const value = object.get(i);
        if (removedPayload(value)) object.remove(i);
        else containers.push(value);
      }
    } else if (object instanceof PDFStream) containers.push(object.dict);
  }
  // Saving serializes all indirect objects, including deleted name-tree
  // payloads. Keep only objects reachable from the surviving PDF trailer;
  // page resources, forms, outlines and ordinary links retain their objects.
  const reachable = new Set<string>();
  const pending = Object.values(doc.context.trailerInfo).filter((value): value is PDFObject => value !== undefined);
  while (pending.length) {
    const object = pending.pop()!;
    if (object instanceof PDFRef) {
      const key = object.toString();
      if (reachable.has(key)) continue;
      reachable.add(key);
      const target = doc.context.lookup(object);
      if (target === undefined) throw new Error("pdf_hidden_clean_dangling_reference");
      pending.push(target);
    } else if (object instanceof PDFDict) {
      pending.push(...object.entries().map(([, value]) => value));
    } else if (object instanceof PDFArray) {
      pending.push(...object.asArray());
    } else if (object instanceof PDFStream) {
      pending.push(object.dict);
    }
  }
  for (const [ref] of doc.context.enumerateIndirectObjects()) {
    if (!reachable.has(ref.toString())) doc.context.delete(ref);
  }
  // Rich-media and other unhandled attachment references must not leave a
  // recoverable payload while the public receipt reports no attachments.
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFStream && doc.context.lookup(object.dict.get(PDFName.of("Type")))?.toString() === "/EmbeddedFile") {
      throw new Error("pdf_hidden_clean_embedded_payload_remaining");
    }
  }
  const pdf = await doc.save({ useObjectStreams: false, rewrite: true, updateFieldAppearances: false });
  return {
    pdf,
    removed: {
      metadataFields: before.metadataFields,
      xmp: before.xmp,
      attachments: Math.max(before.attachments, attachmentsRemoved),
      javascript: Math.max(before.javascript, javascriptRemoved),
    },
  };
}

// ─── 双层文本层：逐 item 净化文本（替换落首个覆盖 item，后续覆盖删位） ──────

function sanitizedItemText(
  itemStr: string,
  itemStart: number,
  itemEnd: number,
  changes: readonly { start: number; end: number; replacement: string }[],
): string {
  let out = "";
  let cursor = 0;
  for (const change of changes) {
    if (change.end <= itemStart) continue;
    if (change.start >= itemEnd) break;
    const from = Math.max(0, change.start - itemStart);
    const to = Math.min(itemStr.length, change.end - itemStart);
    out += itemStr.slice(cursor, from);
    if (change.start >= itemStart) out += change.replacement;
    cursor = to;
  }
  return out + itemStr.slice(cursor);
}

// ─── 标识章 ──────────────────────────────────────────────────────────────────

const DEFAULT_PAGE_MARKER = (page: number, total: number) => `第 ${page} 页 / 共 ${total} 页`;

function stampPageMarker(
  page: PDFPage,
  font: PDFFont,
  format: (page: number, total: number) => string,
  index: number,
  total: number,
  size: number,
): void {
  const label = format(index + 1, total);
  const width = font.widthOfTextAtSize(label, size);
  page.drawText(label, {
    x: (page.getWidth() - width) / 2,
    y: 16,
    size,
    font,
    color: rgb(0.15, 0.15, 0.15),
  });
}

function stampClassified(
  page: PDFPage,
  font: PDFFont,
  label: string,
  size: number,
): void {
  const textWidth = font.widthOfTextAtSize(label, size);
  const pad = 6;
  const boxWidth = textWidth + pad * 2;
  const boxHeight = size + pad * 2;
  const x = page.getWidth() - boxWidth - 24;
  const y = page.getHeight() - boxHeight - 24;
  page.drawRectangle({
    x,
    y,
    width: boxWidth,
    height: boxHeight,
    borderColor: rgb(0.7, 0, 0),
    borderWidth: 1.5,
  });
  page.drawText(label, {
    x: x + pad,
    y: y + pad + size * 0.15,
    size,
    font,
    color: rgb(0.7, 0, 0),
  });
}

// ─── 编排 ────────────────────────────────────────────────────────────────────

export async function scrubPdfBuffer(
  input: Uint8Array,
  engine: PdfSpanSource,
  options: PdfWritebackOptions = {},
): Promise<ScrubPdfResult> {
  const outputMode = options.output ?? "dual";
  if (outputMode === "replace") return scrubPdfReplaceBuffer(input, engine, options);
  const raster: RasterOptions = {
    scale: options.raster?.scale ?? 2,
    jpegQuality: options.raster?.jpegQuality ?? 85,
  };
  if (!(raster.scale > 0)) throw new Error("pdf_bad_raster_scale");

  const openOptions: PdfOpenOptions = {};
  if (options.password !== undefined) openOptions.password = options.password;
  const source: PdfSource = await openPdf(input, openOptions);
  try {
    // 页缝注入 → engine span 携带 1 基源页码（页码标识的回执侧）。
    const scrub = await engine.scrubText(source.joinedText, {
      pageSeams: source.seams,
    });
    const spans = scrub.receipt.spans;
    const changes = spansToChanges(source.joinedText, spans);

    const boxesByPage: RedactionBox[][] = source.pages.map(() => []);
    let redactionBoxes = 0;
    for (const change of changes) {
      const boxes = spanBoxes(source.items, change.start, change.end);
      redactionBoxes += boxes.length;
      for (const box of boxes) boxesByPage[box.pageIndex]!.push(box);
    }

    // 源隐藏信息审计（加密输入无法安全低层审计，按 fail-closed 口径置零
    // 并在回执具名 inputEncrypted；输出整本重建不受影响）。
    const hiddenSource: PdfHiddenInfo = source.encrypted
      ? { ...EMPTY_HIDDEN }
      : await inspectPdfHidden(input);

    const pageMarker =
      options.pageMarker === undefined
        ? { format: DEFAULT_PAGE_MARKER, size: 9 }
        : options.pageMarker === false
          ? null
          : { format: options.pageMarker.format ?? DEFAULT_PAGE_MARKER, size: options.pageMarker.size ?? 9 };
    const classified = options.classified;
    if (classified !== undefined && classified.label.length === 0) {
      throw new Error("pdf_classified_label_required");
    }
    // CJK 字体仅在需要画文本时装载（双层文本层/页码标识/密级章）；纯 burn
    // 无章无层走纯栅格路径，不触字体。三态 vault 懒取（票F7）。
    const needsFont =
      outputMode === "dual" || pageMarker !== null || classified !== undefined;
    let font: PDFFont | null = null;
    const out = await PDFDocument.create();
    out.registerFontkit(fontkit);
    if (needsFont) {
      const fontSource = await resolvePdfFontBytes();
      font = await out.embedFont(fontSource.bytes, { subset: true });
    }
    out.setCreator("legal-cn-anonymizer");
    out.setProducer("legal-cn-anonymizer");

    let pageMarkers = 0;
    for (let p = 0; p < source.pageCount; p += 1) {
      const jpeg = await source.rasterizePage(p, boxesByPage[p]!, raster);
      const image = await out.embedJpg(jpeg);
      const pageInfo = source.pages[p]!;
      const page = out.addPage([pageInfo.width, pageInfo.height]);
      page.drawImage(image, {
        x: 0,
        y: 0,
        width: pageInfo.width,
        height: pageInfo.height,
      });
      if (outputMode === "dual") {
        const textFont = font!;
        for (const item of source.items) {
          if (item.pageIndex !== p) continue;
          const text = sanitizedItemText(item.str, item.start, item.end, changes);
          if (text.trim().length === 0) continue;
          // 不可见文本层：render mode 3（OCR 双层同构），净化文本就位，
          // 原表面不进层。
          page.drawText(text, {
            x: item.x - pageInfo.view[0],
            y: item.y - pageInfo.view[1],
            size: item.fontSize,
            font: textFont,
            rotate: degrees((item.angle * 180) / Math.PI),
            renderMode: 3,
          });
        }
      }
      if (pageMarker !== null) {
        stampPageMarker(page, font!, pageMarker.format, p, source.pageCount, pageMarker.size);
        pageMarkers += 1;
      }
      if (classified !== undefined) {
        stampClassified(page, font!, classified.label, classified.size ?? 14);
      }
    }

    // 输出无元数据声明：摘掉 Info 中的日期/用户字段（Title/Author/Subject/
    // Keywords/CreationDate/ModDate）。pdf-lib create() 默认写 CreationDate/
    // ModDate；中立工具签名 Creator/Producer 按设计保留、不计入清洗计数。
    const outInfoRef = out.context.trailerInfo.Info;
    const outInfo = outInfoRef === undefined ? undefined : out.context.lookup(outInfoRef, PDFDict);
    if (outInfo !== undefined) {
      for (const name of METADATA_FIELD_NAMES) outInfo.delete(PDFName.of(name));
    }

    const pdf = await out.save({ useObjectStreams: false });
    const hiddenOutput = inspectDocumentHidden(out);

    // 输出复核：重开产物做文本层证据（dual 逐项保留/残余计数）。
    const output = await openPdf(pdf);
    let residualsInOutput = 0;
    let textLayerPreserved = false;
    try {
      const outputText = output.items.map((item) => item.str).join("");
      for (const span of spans) {
        if (span.action === "keep") continue;
        if (outputText.includes(source.joinedText.slice(span.start, span.end))) {
          residualsInOutput += 1;
        }
      }
      if (outputMode === "dual") {
        const covered = new Set(
          changes.flatMap((change) =>
            source.items
              .filter((item) => item.start < change.end && item.end > change.start)
              .map((item) => item.start),
          ),
        );
        textLayerPreserved = true;
        for (const item of source.items) {
          if (covered.has(item.start)) continue;
          const fragment = item.str.trim();
          if (fragment.length === 0) continue;
          if (!outputText.includes(fragment)) {
            textLayerPreserved = false;
            break;
          }
        }
      }
    } finally {
      await output.destroy();
    }

    return {
      pdf,
      text: scrub.text,
      receipt: scrub.receipt,
      writeback: {
        output: outputMode,
        pages: source.pageCount,
        rasterScale: raster.scale,
        jpegQuality: raster.jpegQuality,
        redactionBoxes,
        replacementsApplied: changes.length,
        textLayerPreserved,
        residualsInOutput,
        pageMarkers,
        classifiedLabel: classified?.label ?? null,
        inputEncrypted: source.encrypted,
        hiddenSource,
        hiddenOutput,
        outputClean:
          hiddenOutput.metadataFields === 0 &&
          !hiddenOutput.xmp &&
          hiddenOutput.attachments === 0 &&
          hiddenOutput.javascript === 0,
        reversible: false,
      },
    };
  } finally {
    await source.destroy();
  }
}

// ─── replace 模式：内容流矢量原位替换（ticket F10，参考机制默认关同口径） ────

/** The replace path: pdfjs stays the detection surface (same spans as
 *  burn/dual), then the content streams are rewritten in place — no
 *  rasterization, no rebuild. The document keeps its metadata and structure
 *  (hidden-info cleaning is NOT a side effect here, honest outputClean);
 *  page markers / classified stamps remain available and are drawn additively.
 *  Zero changes and no stamps → the input bytes pass through untouched. */
async function scrubPdfReplaceBuffer(
  input: Uint8Array,
  engine: PdfSpanSource,
  options: PdfWritebackOptions,
): Promise<ScrubPdfResult> {
  const raster: RasterOptions = {
    scale: options.raster?.scale ?? 2,
    jpegQuality: options.raster?.jpegQuality ?? 85,
  };
  if (!(raster.scale > 0)) throw new Error("pdf_bad_raster_scale");
  const openOptions: PdfOpenOptions = {};
  if (options.password !== undefined) openOptions.password = options.password;
  const source: PdfSource = await openPdf(input, openOptions);
  try {
    const scrub = await engine.scrubText(source.joinedText, {
      pageSeams: source.seams,
    });
    const spans = scrub.receipt.spans;
    const changes = spansToChanges(source.joinedText, spans);

    const pageMarker =
      options.pageMarker === undefined
        ? { format: DEFAULT_PAGE_MARKER, size: 9 }
        : options.pageMarker === false
          ? null
          : { format: options.pageMarker.format ?? DEFAULT_PAGE_MARKER, size: options.pageMarker.size ?? 9 };
    const classified = options.classified;
    if (classified !== undefined && classified.label.length === 0) {
      throw new Error("pdf_classified_label_required");
    }
    const passthrough = changes.length === 0 && pageMarker === null && classified === undefined;

    let pdf = input;
    let detail: PdfReplaceDetail;
    let pageMarkers = 0;
    if (passthrough) {
      detail = {
        editsApplied: 0,
        stringsRewritten: 0,
        streamsRewritten: 0,
        untouchedStreams: 0,
        kernsDropped: 0,
        widthFits: 0,
        widthFitSkipped: 0,
        fallbackFontPages: 0,
        passthrough: true,
      };
    } else {
      let doc: PDFDocument;
      try {
        doc = await PDFDocument.load(input, { ignoreEncryption: true, updateMetadata: false });
      } catch (error) {
        throw new Error(`pdf_parse_failed:${error instanceof Error ? error.message : String(error)}`);
      }
      if (doc.isEncrypted) throw new Error("pdf_replace_encrypted");
      detail = await rewritePdfContentStreams(doc, source, changes);
      // Stamps stay available on the replace path, drawn additively on the
      // original pages (they carry no source text — no residual face).
      if (pageMarker !== null || classified !== undefined) {
        const fontSource = await resolvePdfFontBytes();
        const stampFont = await doc.embedFont(fontSource.bytes, { subset: true });
        for (let p = 0; p < source.pageCount; p += 1) {
          const page = doc.getPage(p);
          if (pageMarker !== null) {
            stampPageMarker(page, stampFont, pageMarker.format, p, source.pageCount, pageMarker.size);
            pageMarkers += 1;
          }
          if (classified !== undefined) {
            stampClassified(page, stampFont, classified.label, classified.size ?? 14);
          }
        }
      }
      // Never append an incremental revision to a document containing the
      // original operators. Old bytes would remain recoverable by extraction.
      pdf = await doc.save({ useObjectStreams: false, rewrite: true, updateFieldAppearances: false });
    }

    const hiddenSource = await inspectPdfHidden(input);
    const hiddenOutput = passthrough ? hiddenSource : await inspectPdfHidden(pdf);

    // Face audit: re-open the output, count original surfaces that survive
    // and verify the text layer (untouched fragments + each replacement).
    const output = await openPdf(pdf);
    let residualsInOutput = 0;
    let textLayerPreserved = true;
    try {
      const outputText = output.items.map((item) => item.str).join("");
      for (const span of spans) {
        if (span.action === "keep") continue;
        if (outputText.includes(source.joinedText.slice(span.start, span.end))) {
          residualsInOutput += 1;
        }
      }
      for (const change of changes) {
        if (change.replacement.length > 0 && !outputText.includes(change.replacement)) {
          textLayerPreserved = false;
          break;
        }
      }
      if (textLayerPreserved) {
        const covered = new Set(
          changes.flatMap((change) =>
            source.items
              .filter((item) => item.start < change.end && item.end > change.start)
              .map((item) => item.start),
          ),
        );
        for (const item of source.items) {
          if (covered.has(item.start)) continue;
          const fragment = item.str.trim();
          if (fragment.length === 0) continue;
          if (!outputText.includes(fragment)) {
            textLayerPreserved = false;
            break;
          }
        }
      }
    } finally {
      await output.destroy();
    }

    return {
      pdf,
      text: scrub.text,
      receipt: scrub.receipt,
      writeback: {
        output: "replace",
        pages: source.pageCount,
        rasterScale: raster.scale, // unused on this path (no rasterization)
        jpegQuality: raster.jpegQuality, // unused on this path
        redactionBoxes: 0, // no raster boxes — vector operands replaced in place
        replacementsApplied: changes.length,
        textLayerPreserved,
        residualsInOutput,
        pageMarkers,
        classifiedLabel: classified?.label ?? null,
        inputEncrypted: false, // encrypted inputs fail closed above (pdf_replace_encrypted)
        hiddenSource,
        hiddenOutput,
        outputClean:
          hiddenOutput.metadataFields === 0 &&
          !hiddenOutput.xmp &&
          hiddenOutput.attachments === 0 &&
          hiddenOutput.javascript === 0,
        reversible: true,
        replaceDetail: detail,
      },
    };
  } finally {
    await source.destroy();
  }
}
