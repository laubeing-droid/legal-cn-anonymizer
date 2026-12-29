// Browser fault injection. Only this isolated test bundle edits the serialized bytes.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const dir = resolve("packages/browser");
const require = createRequire(resolve(dir, "package.json"));
const { build } = require("esbuild"),
  { chromium } = require("playwright-core");
async function bundle(input) {
  return (
    await build({
      ...input,
      write: false,
      format: "iife",
      platform: "browser",
      bundle: true,
      target: "es2022",
      minify: true,
      define: { "import.meta.url": "self.location.href" },
    })
  ).outputFiles[0].text;
}
const worker = await bundle({
  entryPoints: [resolve(dir, "../engine/node_modules/pdfjs-dist/build/pdf.worker.min.mjs")],
});
const fault = `
import { PDFName as N, decodePDFRawStream } from "../engine/node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js";
const save = PDFDocument.prototype.save;
PDFDocument.prototype.save = async function(options) {
  const bytes = await save.call(this, options);
  const fault = window.fault;
  if (!fault) return bytes;
  const doc = await PDFDocument.load(bytes);
  const [a,b] = doc.getPages();
  const obj = p => p.node.Resources().lookup(N.of("XObject"));
  const ref = p => obj(p).values()[0];
  if (fault === "swap") {
    const first = ref(a);
    obj(a).set(obj(a).keys()[0],ref(b));
    obj(b).set(obj(b).keys()[0],first);
  } else if (fault === "resize") a.setWidth(a.getWidth()+1);
  else if (fault === "move") a.translateContent(1,0);
  else if (fault === "orphan") await doc.embedPng(window.extra);
  else if (fault === "overlay") a.drawRectangle({x:0,y:0,width:5,height:5});
  else if (fault === "resolution") doc.context.lookup(ref(a)).dict.set(N.of("Width"),doc.context.obj(1119));
  else if (fault === "pixel" || fault === "blur") {
    const original = doc.context.lookup(ref(a));
    const raw = decodePDFRawStream(original).decode();
    if (fault === "pixel") raw[0] ^= 1;
    else for (let i = 0; i < raw.length - 3; i++) raw[i] = (raw[i] + raw[i + 3]) >> 1;
    const patched = doc.context.flateStream(raw);
    for (const [k,v] of original.dict.entries()) if (k!==N.of("Length")) patched.dict.set(k,v);
    doc.context.assign(ref(a),patched);
  } else if (fault === "drop") doc.removePage(0);
  window.injected = true;
  return save.call(doc, options);
};`;
const records = [];
for (const name of ["base", "candidate"]) {
  const source =
    name === "base"
      ? execFileSync("git", ["show", "9d68845:packages/browser/pdf.js"], { encoding: "utf8" })
      : readFileSync(resolve(dir, "pdf.js"), "utf8");
  const program = await bundle({ stdin: { contents: source + "\n" + fault, resolveDir: dir } });
  const browser = await chromium.launch({ executablePath: process.env.LCA_CHROMIUM ?? "/usr/bin/chromium" });
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: "window.lcaPDFWorker=" + JSON.stringify(worker) + ";" + program });
    const session = await browser.newBrowserCDPSession();
    const renderer = async () => {
      const { processInfo } = await session.send("SystemInfo.getProcessInfo");
      return processInfo
        .filter((p) => p.type === "renderer")
        .map(({ id, cpuTime }) => {
          const status = readFileSync("/proc/" + id + "/status", "utf8");
          return { cpuTime, peakMiB: Math.round(Number(status.match(/VmHWM:\s+(\d+)/)[1]) / 1024) };
        })
        .sort((a, b) => b.cpuTime - a.cpuTime)[0];
    };

    const result = await page.evaluate(async () => {
      const frames = [];
      for (const size of [
        [560, 280],
        [560, 280],
        [350, 1245],
        [595.28, 841.89],
      ]) {
        const scale = Math.min(2, 2000 / Math.max(...size));
        const c = document.createElement("canvas");
        c.width = Math.ceil(size[0] * scale);
        c.height = Math.ceil(size[1] * scale);
        const g = c.getContext("2d");
        g.fillStyle = "#fff";
        g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = "#132974";
        g.font = "32px sans-serif";
        g.fillText("合同 " + (frames.length + 1) + " 2026-04-01", 10, 60);
        for (let y = 90; y < c.height; y += 37) g.fillRect(y % 27, y, c.width - 60, 1);
        g.fillStyle = "black";
        g.fillRect(17, 80, 300, 42);
        frames.push({ size, blob: await new Promise((ok) => c.toBlob(ok, "image/png")) });
        c.width = 0;
      }
      window.extra = await frames[1].blob.arrayBuffer();
      const result = { tests: {} };
      const t = performance.now();
      const file = await localPDF.encode(frames);
      result.encodeMs = Math.round(performance.now() - t);
      result.bytes = file.size;
      window.framesForPDFTest = frames.slice(0, 2);
      return result;
    });
    const after = await renderer();
    result.browser = browser.version();
    result.rendererPeakMiB = after.peakMiB;

    result.tests = await page.evaluate(async () => {
      const result = { tests: {} },
        frames = window.framesForPDFTest;
      for (const fault of [
        "pixel",
        "blur",
        "swap",
        "resize",
        "resolution",
        "move",
        "orphan",
        "overlay",
        "drop",
      ]) {
        window.fault = fault;
        window.injected = false;
        try {
          await localPDF.encode(frames.slice(0, 2));
          result.tests[fault] = "accepted";
        } catch (e) {
          if (!window.injected) throw e;
          result.tests[fault] = e.message.includes("已停止下载")
            ? "blocked"
            : e.message === "invalid"
              ? "blocked"
              : "unexpected";
        }
      }
      window.fault = null;
      return result.tests;
    });
    const contract = readFileSync("docs/field-trials/browser/contract.pdf").toString("base64");
    result.contractPages = await page.evaluate(async (raw) => {
      const input = new Blob([Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))], {
        type: "application/pdf",
      });
      const pages = [];
      await localPDF.open(input, async (c, layer, size) => {
        pages.push({ size, blob: await new Promise((ok) => c.toBlob(ok, "image/png")) });
      });
      const copy = await localPDF.encode(pages);
      return pages.length;
    }, contract);
    assert.equal(result.contractPages, 3);
    assert.ok(!Object.values(result.tests).includes("unexpected"));
    console.log(JSON.stringify({ name, ...result }));
    records.push(result);
  } finally {
    await browser.close();
  }
}
assert.ok(Object.values(records[1].tests).every((v) => v === "blocked"));
