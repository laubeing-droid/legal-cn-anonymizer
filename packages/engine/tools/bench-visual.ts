// Run with Node 26 from packages/engine. No document inputs or model substitutes.
// Time starts after building the synthetic PDF, before opening it. The process
// RSS high-water includes fixture creation (run in a clean process each time).
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument } from "@cantoo/pdf-lib";
import { createEngine } from "../src/index.ts";
import { detectBarcodes } from "../src/barcode/detect.ts";
import { prepareVisualReview, createVisualPerception } from "../src/review/visual.ts";

const count = Number(process.argv[2] ?? 47);
if (process.argv.includes("--profile") && count !== 1) throw Error("profile_requires_one_page");
if (!Number.isSafeInteger(count) || count < 1 || count > 100) throw Error("invalid_page_count");
GlobalFonts.registerFromPath(resolve(import.meta.dirname,
  "../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf"), "NotoSansSC");

const pdf = await PDFDocument.create({ updateMetadata: false });
for (let page = 1; page <= count; page++) {
  const canvas = createCanvas(1190, 1684), ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 1190, 1684);
  ctx.fillStyle = "#000";
  ctx.font = "44px NotoSansSC";
  const lines = [
    "合成文书   民事判决书", "原告林望舒诉被告沈知远合同纠纷一案",
    "本院于2023年11月8日立案受理", "判令被告支付货款人民币27400元整",
    "案件受理费950元由被告负担", "定于2024年2月27日公开开庭审理",
    "联系电话：13900139000", "被告沈知远已预交上述费用", "合成样张  第" + page + "页",
  ];
  lines.forEach((line, i) => ctx.fillText(line, 100, 160 + 84 * i));
  const image = await pdf.embedPng(await canvas.encode("png"));
  pdf.addPage([595, 842]).drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
}
const input = await pdf.save({ useObjectStreams: false });
const cpu0 = process.cpuUsage(), time0 = performance.now();
function report(name: string, detail = {}) {
  const elapsed = performance.now() - time0, cpu = process.cpuUsage(cpu0);
  console.log(JSON.stringify({
    name, pages: count, wallMs: Math.round(elapsed), cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    peakMiB: Math.round(process.resourceUsage().maxRSS / 1024), ...detail,
  }));
}
const session = await prepareVisualReview(input, { format: "pdf" });
const engine = createEngine({ mode: "alias" });
report("open");
try {
  if (process.argv.includes("--profile")) {
    // Run stages in isolation to distinguish native inference time from
    // waiting on other pages. Exclude these samples from end-to-end timings.
    const image = await session.original(0);
    const detectors = await createVisualPerception(engine);
    try {
      let baseline = "";
      for (const phase of ["cold", "repeat", "uncached"]) {
        const t = performance.now();
        const ocr = await detectors.ocr.ocrImage(image, { reuseLines: phase !== "uncached" });
        const ocrMs = performance.now() - t;
        const hash = createHash("sha256").update(JSON.stringify(ocr.lines)).digest("hex");
        if (!ocr.lines.length || (baseline && baseline !== hash)) throw Error("ocr_replay_changed");
        if (phase === "uncached" && ocr.timings.recMs <= 0) throw Error("fresh_recognition_expected");
        baseline = hash;
        const startNer = performance.now();
        const result = await engine.detectText(ocr.text);
        if (!result.ner.available) throw Error("ner_unavailable");
        const milliseconds: Record<string,number> = { ocr: ocrMs, ...ocr.timings, ner: performance.now() - startNer };
        for (const channel of ["face","seal","signature"] as const) {
          const start = performance.now();
          await detectors[channel].detect(image);
          milliseconds[channel] = performance.now() - start;
        }
        const start = performance.now();
        await detectBarcodes(image);
        milliseconds.barcode = performance.now() - start;
        report(phase, { milliseconds, lineCount: ocr.lines.length, fingerprint: hash });
      }
    } finally {
      await Promise.all([detectors.ocr.dispose(), detectors.face.dispose(), detectors.seal.dispose(), detectors.signature.dispose()]);
    }
  } else {
    const run = session.detect(engine);
    await Promise.race([run, session.panelReady()]);
    report("panelReady");
    const start = performance.now();
    for (let i = 0; i < 3; i++) await session.preview(0, session.snapshot().pages[0]!.revision);
    report("preview", { avgMs: Math.round((performance.now() - start) / 3) });
    await run;
    const pages = session.snapshot().pages;
    if (pages.length !== count || pages.some(p => !p.assessment)) throw Error("incomplete_detection");
    report("done", {
      boxes: pages.map(p => p.boxes.length),
      transcriptHash: createHash("sha256").update(JSON.stringify(session.transcriptPages())).digest("hex"),
      assessmentHash: createHash("sha256").update(JSON.stringify(pages.map(p => p.assessment))).digest("hex"),
      geometryHash: createHash("sha256").update(JSON.stringify(pages.map(p => p.boxes))).digest("hex"),
    });
  }
} finally {
  await session.dispose();
  await engine.dispose();
}
