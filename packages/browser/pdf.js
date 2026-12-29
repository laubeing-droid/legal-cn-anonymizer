import * as pdfjs from "../engine/node_modules/pdfjs-dist/build/pdf.min.mjs";
import { PDFDocument } from "../engine/node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js";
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
    const file = new Blob([await pdf.save()], { type: "application/pdf" });
    const check = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      useWasm: false,
      stopAtErrors: true,
    });
    try {
      const doc = await check.promise;
      if (doc.numPages !== frames.length || (await doc.getAttachments())) throw Error("invalid");
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        if ((await page.getTextContent()).items.length || (await page.getAnnotations()).length)
          throw Error("hidden");
      }
    } finally {
      await check.destroy();
    }
    return file;
  },
};
