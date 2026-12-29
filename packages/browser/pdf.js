import * as pdfjs from "../engine/node_modules/pdfjs-dist/build/pdf.min.mjs";
import {
  PDFDocument,
  PDFName,
  PDFRawStream,
} from "../engine/node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js";
import { positionedText } from "../engine/src/review/positioned-text.ts";

const pdfURL = URL.createObjectURL(new Blob([window.lcaPDFWorker], { type: "text/javascript" }));
delete window.lcaPDFWorker;
pdfjs.GlobalWorkerOptions.workerPort = new Worker(pdfURL);
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) {
    pdfjs.GlobalWorkerOptions.workerPort?.terminate();
    URL.revokeObjectURL(pdfURL);
  }
});
const textOps = new Set(
  "save restore dependency beginText endText setFont setTextMatrix moveText setLeading showText nextLine setFillRGBColor setFillGray setLeadingMoveText"
    .split(" ")
    .map((k) => pdfjs.OPS[k]),
);
// A copy we generate contains exactly one opaque image and one drawing
// stream per page. Check the serialized objects too. A render alone would
// miss an unused original image or an image hidden by a second layer.
const copyOps = new Set(
  ["save", "restore", "dependency", "transform", "paintImageXObject"].map((k) => pdfjs.OPS[k]),
);
const invalidCopy = () => Error("导出的 PDF 与核对结果不一致，已停止下载。请重新核对或使用便携版。");
async function imageSizes(bytes, frames) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const streams = doc.context.enumerateIndirectObjects().filter(([, v]) => v instanceof PDFRawStream);
  if (doc.getPageCount() !== frames.length || streams.length !== 2 * frames.length) throw invalidCopy();
  const images = new Set();
  return doc.getPages().map((page, i) => {
    const media = page.getMediaBox(),
      [w, h] = frames[i].size;
    if (media.x || media.y || Math.abs(media.width - w) > 0.001 || Math.abs(media.height - h) > 0.001)
      throw invalidCopy();
    const objects = page.node.Resources()?.lookup(PDFName.of("XObject"))?.values();
    const image = objects?.length === 1 && doc.context.lookup(objects[0]);
    if (!(image instanceof PDFRawStream) || images.has(image)) throw invalidCopy();
    images.add(image);
    const field = (name) => image.dict.lookup(PDFName.of(name));
    if (
      field("Subtype") !== PDFName.of("Image") ||
      field("ColorSpace") !== PDFName.of("DeviceRGB") ||
      field("BitsPerComponent")?.asNumber() !== 8 ||
      field("Filter") !== PDFName.of("FlateDecode") ||
      field("Mask") ||
      field("SMask") ||
      field("Decode") ||
      field("ImageMask") ||
      field("Interpolate")
    )
      throw invalidCopy();
    return [field("Width").asNumber(), field("Height").asNumber()];
  });
}

async function verifyPage(page, { blob, size }, [width, height]) {
  const viewport = page.getViewport({ scale: 1 });
  if (
    page.rotate ||
    page.userUnit !== 1 ||
    Math.abs(viewport.width - size[0]) > 0.001 ||
    Math.abs(viewport.height - size[1]) > 0.001 ||
    (await page.getTextContent()).items.length ||
    (await page.getAnnotations()).length
  )
    throw invalidCopy();
  const { fnArray, argsArray } = await page.getOperatorList();
  if (
    !fnArray.every((op) => copyOps.has(op)) ||
    fnArray.filter((op) => op === pdfjs.OPS.paintImageXObject).length !== 1
  )
    throw invalidCopy();

  // Even on a uniform page, no part of the embedded picture may extend
  // outside the sheet, where a recipient could extract unreviewed pixels.
  const target = [size[0], 0, 0, size[1], 0, 0];
  let matrix = [1, 0, 0, 1, 0, 0];
  const stack = [];
  for (const [i, op] of fnArray.entries()) {
    if (op === pdfjs.OPS.save) stack.push(matrix);
    if (op === pdfjs.OPS.restore) matrix = stack.pop();
    if (op === pdfjs.OPS.transform) matrix = pdfjs.Util.transform(matrix, argsArray[i]);
    if (op === pdfjs.OPS.paintImageXObject && target.some((n, k) => Math.abs(n - matrix[k]) > 0.001))
      throw invalidCopy();
  }

  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  try {
    if (width !== bitmap.width || height !== bitmap.height) throw invalidCopy();
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    // The review raster uses ceil for each side separately. Reopen at that
    // exact pixel grid, including fractional page sizes and long screenshots.
    await page.render({
      canvas,
      viewport,
      transform: [width / viewport.width, 0, 0, height / viewport.height, 0, 0],
    }).promise;
    const actual = new Uint32Array(g.getImageData(0, 0, width, height).data.buffer);
    g.globalCompositeOperation = "copy";
    g.drawImage(bitmap, 0, 0);
    const expected = new Uint32Array(g.getImageData(0, 0, width, height).data.buffer);
    for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) throw invalidCopy();
  } finally {
    canvas.width = 0;
    bitmap.close();
    page.cleanup();
  }
}

window.localPDF = {
  async open(file, receive) {
    const loading = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      isEvalSupported: false,
      useWasm: false,
      stopAtErrors: true,
      enableXfa: false,
      useSystemFonts: true,
    });
    try {
      const pdf = await loading.promise;
      if (pdf.isPureXfa) throw Error("unsupported");
      for (let number = 1; number <= pdf.numPages; number++) {
        const page = await pdf.getPage(number);
        const size = page.getViewport({ scale: 1 });
        const scale = Math.min(2, 2000 / Math.max(size.width, size.height));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport, annotationMode: pdfjs.AnnotationMode.ENABLE }).promise;
        let layer;
        if (!page.rotate && page.userUnit === 1) {
          const { fnArray } = await page.getOperatorList();
          if (fnArray.includes(pdfjs.OPS.showText) && fnArray.every((n) => textOps.has(n))) {
            const { items } = await page.getTextContent();
            const lines = items
              .filter((t) => t.str)
              .map((t) => ({
                str: t.str,
                x: t.transform[4],
                y: t.transform[5],
                angle: Math.atan2(t.transform[1], t.transform[0]),
                width: t.width,
                height: t.height,
              }));
            layer = await positionedText(
              { pages: [{ ...size, view: page.view }], isPlainTextPage: () => true },
              0,
              lines,
              scale,
            );
          }
        }
        await receive(canvas, layer, [size.width, size.height], number, pdf.numPages);
        canvas.width = 0;
        page.cleanup();
      }
    } finally {
      await loading.destroy();
    }
  },
  async encode(frames) {
    const pdf = await PDFDocument.create();
    for (const { blob, size } of frames) {
      const image = await pdf.embedPng(new Uint8Array(await blob.arrayBuffer()));
      pdf.addPage(size).drawImage(image, { x: 0, y: 0, width: size[0], height: size[1] });
    }
    // Leave page objects outside compressed object streams, so that only
    // the two expected streams per page are present in a valid output.
    const file = new Blob([await pdf.save({ useObjectStreams: false })], { type: "application/pdf" });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sizes = await imageSizes(bytes, frames).catch(() => {
      throw invalidCopy();
    });
    const check = pdfjs.getDocument({
      data: bytes,
      useWasm: false,
      stopAtErrors: true,
      isEvalSupported: false,
    });
    try {
      const doc = await check.promise;
      if (doc.numPages !== frames.length || (await doc.getAttachments())) throw invalidCopy();
      for (let i = 0; i < doc.numPages; i++) await verifyPage(await doc.getPage(i + 1), frames[i], sizes[i]);
    } catch {
      throw invalidCopy();
    } finally {
      await check.destroy();
    }
    return file;
  },
};
