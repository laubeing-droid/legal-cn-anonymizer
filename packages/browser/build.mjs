import { familyStyle, familyScript, coordinateScript } from "../engine/src/review/family.ts";
// Build file:// resources from the same rules and pinned assets as portable.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { cpSync, readFileSync as read, writeFileSync as write, mkdirSync, copyFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadCanon } from "../engine/src/rules/canon.ts";
process.chdir(import.meta.dirname);
const out = "dist",
  ort = "node_modules/onnxruntime-web/dist/",
  base = "../../models/",
  ner = base + "ner-cn-v3/";
mkdirSync(out, { recursive: true });
const json = (p) => JSON.parse(read(p, "utf8"));
const sha = (x) => createHash("sha256").update(x).digest("hex");
const model = json(ner + "manifest.json");
const pins = Object.fromEntries(
  json(base + "manifest.json").ocr.files.map((f) => ["../../" + f.path, f.sha256]),
);
for (const [name, pin] of Object.entries(model.files)) pins[ner + name] = pin.sha256;
function checked(path) {
  const b = read(path);
  if (pins[path] && sha(b) !== pins[path]) throw Error("Model mismatch: " + path);
  return b;
}
const assets = {
  qr: "../engine/node_modules/zxing-wasm/dist/reader/zxing_reader.wasm",
  wasm: ort + "ort-wasm-simd-threaded.wasm",
  ner: ner + "model_int8pc.onnx",
  det: base + "PP-OCRv6_det_small.onnx",
  rec: base + "PP-OCRv6_rec_small.onnx",
  cls: base + "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
};
const checks = {};
for (const [key, file] of Object.entries(assets)) {
  const b = checked(file);
  checks[key] = sha(b);
  const size = 6 * 1024 * 1024;
  for (let i = 0; i < b.length; i += size)
    write(
      out + "/" + key + "-" + i / size + ".js",
      'window.lcaPart("' + b.subarray(i, i + size).toString("base64") + '");',
    );
  assets[key] = b.length;
}
if (
  assets.ner !== 152835832 ||
  checks.ner !== "22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f"
)
  throw Error("NER model mismatch");
const c = loadCanon();
const knowledge = JSON.stringify(
  { categories: [...c.categories], rules: c.rules, lexicons: c.lexicons },
  (k, v) => (v instanceof RegExp ? { regex: v.source, flags: v.flags } : v),
);
const staticFiles = {
  vocab: checked(ner + "vocab.txt").toString(),
  chars: checked(base + "ppocrv6_dict.txt").toString(),
};
const webPlatform = {
  name: "offline",
  setup(b) {
    b.onResolve({ filter: /^(?:node:.*|yaml|sharp|onnxruntime-node)$/ }, ({ path }) => ({
      path: resolve(
        path === "sharp"
          ? "pixels.js"
          : path === "onnxruntime-node"
            ? ort + "ort.wasm.bundle.min.mjs"
            : "platform.js",
      ),
    }));
  },
};
const compile = async (entry, define = {}, plugins = []) =>
  (
    await build({
      entryPoints: [entry],
      write: false,
      format: "iife",
      platform: "browser",
      target: "es2022",
      bundle: true,
      minify: true,
      legalComments: "inline",
      define: { "import.meta.url": "self.location.href", ...define },
      plugins,
      logOverride: { "empty-import-meta": "silent" },
    })
  ).outputFiles[0].text;
const worker = await compile(
  "worker.js",
  {
    CHECKS: JSON.stringify(checks),
    CANON: JSON.stringify(knowledge),
    LABELS: JSON.stringify(model.labels.id2label),
    DICTIONARIES: JSON.stringify(staticFiles),
  },
  [webPlatform],
);
write(
  out + "/local.js",
  "window.lcaWorker=" + JSON.stringify(worker) + ";window.lcaSizes=" + JSON.stringify(assets) + ";",
);
const pdfBuild = "../engine/node_modules/pdfjs-dist/build/";
const pdfWorker = await compile(pdfBuild + "pdf.worker.min.mjs");
write(
  out + "/pdf.js",
  "window.lcaPDFWorker=" + JSON.stringify(pdfWorker) + ";" + (await compile("pdf.js")),
);
write(out + "/app.js", await compile("app.js"));
for (const name of [
  "index.html",
  "app.css",
  "../../THIRD_PARTY_NOTICES.md",
  "../../LICENSE",
  "../../NOTICE",
])
  copyFileSync(name, out + "/" + name.split("/").pop());
console.log({ model: checks.ner, assets, worker: worker.length });
write(out + "/app.css", familyStyle + "\n" + read("app.css", "utf8"));
write(out + "/app.js", familyScript + "\n" + coordinateScript + "\n" + read(out + "/app.js", "utf8"));

cpSync("../engine/licenses/native-runtime/ONNXRuntime-1.24.3", out + "/licenses/ONNXRuntime-1.24.3", {
  recursive: true,
});
for (const name of [
  "zxing-wasm/LICENSE",
  "pdfjs-dist/LICENSE",
  "@cantoo/pdf-lib/LICENSE.md",
  "pako/LICENSE",
  "tslib/LICENSE.txt",
]) {
  copyFileSync("../engine/node_modules/" + name, out + "/licenses/" + name.replaceAll("/", "-"));
}
copyFileSync("QUICKSTART.txt", out + "/双击 index.html 打开工作台.txt");
