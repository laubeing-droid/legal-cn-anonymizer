import {
  prepareZXingModule,
  readBarcodes,
  ZXING_WASM_SHA256,
} from "../engine/node_modules/zxing-wasm/dist/es/reader/index.js";
import { loadOrt } from "../engine/src/ner/inference.ts";
import { BertWordPieceTokenizer } from "../engine/src/ner/tokenizer.ts";
import { runNerPipeline } from "../engine/src/ner/pipeline.ts";
import { arbitratePrioritySpans, ruleSignal } from "../engine/src/priority.ts";
import { scanCanon } from "../engine/src/rules/engine.ts";
import { runDet } from "../engine/src/ocr/det.ts";
import { runCls } from "../engine/src/ocr/cls.ts";
import { loadCharset, runRec } from "../engine/src/ocr/rec.ts";
import pixels from "./pixels.js";

const canon = JSON.parse(CANON, (_, v) => (v?.regex ? new RegExp(v.regex, v.flags) : v));
canon.categories = new Map(canon.categories);
const sessions = {},
  checks = CHECKS;
const charSet = loadCharset("chars");
const progress = (message) => postMessage({ message });
let ort;
async function init(name, bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  if (Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("") !== checks[name])
    throw Error("integrity");
  if (name === "qr") {
    if (checks[name] !== ZXING_WASM_SHA256) throw Error("integrity");
    prepareZXingModule({ overrides: { wasmBinary: bytes } });
  } else if (name === "wasm") {
    ort = await loadOrt();
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = bytes;
  } else
    sessions[name] = await ort.InferenceSession.create(bytes, {
      executionProviders: ["wasm"],
      enableCpuMemArena: false,
    });
}
const tokenizer = new BertWordPieceTokenizer("vocab", { doLowerCase: true });
async function detect(text) {
  progress("正在核对人名、机构、地址和号码…");
  const { spans } = await runNerPipeline(
    text,
    { session: sessions.ner, tokenizer, id2label: LABELS },
    { batch: 3 },
  );
  const rules = scanCanon(text, canon, {
    retainOverlaps: true,
    checksumCandidates: true,
    personSpans: spans.filter((x) => x.type === "PER"),
    organizationSpans: spans.filter((x) => x.type === "ORG"),
  });
  const candidates = rules.map((x) => ({ ...x, signal: ruleSignal(x), provenance: "ruleOverride" }));
  for (const s of spans) {
    const type = { PER: "name", ORG: "org_suffix", address: "address_label" }[s.type];
    candidates.push({
      ...s,
      type,
      track: "mask",
      codeLabel: canon.categories.get(type)?.label || "身份",
      signal: "model-hesitant",
      provenance: "defaultMasked",
    });
  }
  return arbitratePrioritySpans(candidates, true).map((s) => ({
    start: s.start,
    end: s.end,
    label: s.codeLabel,
    type: s.type,
    professional: s.type === "org_law_firm" ||
      (s.type === "court_actor" && /律师\s*[:：]?\s*$/.test(text.slice(Math.max(0, s.start - 24), s.start))),
    keep: s.track === "keep" && s.signal !== "review-candidate",
    uncertain: s.reviewRequired || s.signal === "review-candidate",
  }));
}
async function ocr(image) {
  progress("正在定位图片文字…");
  const { boxes } = await runDet(sessions.det, image);
  const lines = [],
    lineStarts = [];
  let text = "";
  for (let at = 0; at < boxes.length; at += 6) {
    progress("正在识别图片文字　" + (at + 1) + " / " + boxes.length);
    const crops = [];
    for (const box of boxes.slice(at, at + 6)) {
      const { x0: left, y0: top, x1, y1 } = box,
        width = x1 - left,
        height = y1 - top;
      const crop = {
        width,
        height,
        image: pixels(pixels(image).extract({ left, top, width, height }).toBuffer()),
      };
      const { flip } = await runCls(sessions.cls, crop);
      if (flip) crop.image.rotate(180);
      crops.push({ ...crop, angleFlipped: flip, box });
    }
    const rows = await runRec(sessions.rec, crops, charSet);
    rows.forEach((row, i) => {
      const { box, angleFlipped } = crops[i];
      lineStarts.push(text.length);
      lines.push({ text: row.text, box, angleFlipped, score: row.score });
      text += row.text + "\n";
    });
  }
  const raw = pixels(image).raw().toBuffer();
  const symbols = await readBarcodes(new ImageData(raw, image.width, image.height), {
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
  });
  const codes = symbols.map(({ position }) => {
    const p = Object.values(position),
      xs = p.map((i) => i.x),
      ys = p.map((i) => i.y);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  });
  return { lines, lineStarts, text, codes };
}
self.onmessage = async ({ data }) => {
  try {
    if (data.bytes) {
      await init(data.name, data.bytes);
      postMessage({ ok: true });
      return;
    }
    const result = data.image ? await ocr(data.image) : { text: data.text };
    if (!data.onlyOCR) result.spans = await detect(result.text);
    postMessage({ ok: true, result });
  } catch (e) {
    postMessage({
      error:
        e.message === "integrity"
          ? "识别文件校验失败，请重新完整解压。"
          : "本机识别没有完成，请重试或用便携版打开。",
    });
  } finally {
    data.image?.close();
  }
};
