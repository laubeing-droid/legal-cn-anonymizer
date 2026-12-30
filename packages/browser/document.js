import { recognize } from "./resources.js";
import { ocrSpanBoxes } from "../engine/src/ocr/boxes.ts";
import { pageTerms } from "../engine/src/review/page-terms.ts";
import { findProtectedLiterals, literalKey } from "../engine/src/rules/literals.ts";
import { remainingLiterals } from "../engine/src/verify/literals.ts";
import { verifyUtilityConservation } from "../engine/src/verify/facts.ts";

const maxPixels = 24000000;
export const png = (c) =>
  new Promise((yes, no) =>
    c.toBlob((x) => (x ? yes(x) : no(Error("图片编码失败，请重试。"))), "image/png"),
  );
async function pdfModule() {
  if (!window.localPDF) {
    const el = document.createElement("script");
    el.src = "pdf.js";
    await new Promise((ok, no) => {
      el.onload = ok;
      el.onerror = no;
      document.head.append(el);
    });
  }
  return window.localPDF;
}
export async function openFile(file, progress) {
  if (file.size > 128 * 1024 * 1024) throw Error("文件大于 128 MB，请分份处理。");
  const frames = [];
  const ext = file.name.split(".").pop().toLowerCase();
  if (["txt", "md", "markdown", "text"].includes(ext)) {
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      throw Error("请存为 UTF-8 文本再试。");
    }
    if (!text.trim() || text.includes("\0")) throw Error("没有可识别的文字，请检查文件格式。");
    frames.push(await recognize({ text }, progress));
    return frames;
  }
  const scan = async (canvas, layer, size, n = 1, total = 1) => {
    const prefix = total > 1 ? "第 " + n + " / " + total + " 页 · " : "";
    const result = await recognize(
      layer ? { text: layer.text } : { image: await createImageBitmap(canvas) },
      (s) => progress(prefix + s),
    );
    if (!result.text?.trim() && !layer) progress("未识别到文字，请手工核对画面。");
    const { width, height } = canvas;
    frames.push({ ...layer, ...result, width, height, size, blob: await png(canvas) });
  };
  if (ext === "pdf") {
    try {
      await (await pdfModule()).open(file, scan);
    } catch (e) {
      throw Error(
        e.message?.startsWith("本机")
          ? e.message
          : "此 PDF 无法完整读取，请检查密码、字体和页面，或改用本机便携版。",
      );
    }
  } else if (["jpg", "jpeg", "png"].includes(ext)) {
    const image = await createImageBitmap(file).catch(() => {
      throw Error("图片无法打开，请检查文件。");
    });
    try {
      if (image.width * image.height > maxPixels) throw Error("图片像素过多，请分段处理或使用便携版。");
      const c = document.createElement("canvas");
      c.width = image.width;
      c.height = image.height;
      const g = c.getContext("2d");
      g.fillStyle = "white";
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(image, 0, 0);
      await scan(c);
    } finally {
      image.close();
    }
  } else throw Error("请用本机便携版打开 Word、Excel 或其他格式。支持的文件会继续处理。");
  if (!frames.length) throw Error("未读取到页面。");
  return frames;
}

function box(frame, r, pad = 3) {
  const x = Math.max(0, Math.floor(r.x0) - pad),
    y = Math.max(0, Math.floor(r.y0) - pad);
  return {
    x,
    y,
    width: Math.min(frame.width, Math.ceil(r.x1) + pad) - x,
    height: Math.min(frame.height, Math.ceil(r.y1) + pad) - y,
  };
}
export function begin(frames, terms) {
  const changes = frames.map((frame) => {
    const rows = frame.spans
      .filter((s) => !s.keep)
      .map((s) => ({
        ...s,
        label: s.type === "name" ? "姓名" : s.label || "待核对",
        hide: true,
        boxes: frame.blob ? ocrSpanBoxes(frame, s.start, s.end).map((r) => box(frame, r)) : [],
      }));
    if (frame.blob && rows.some((r) => !r.boxes.length))
      throw Error("识别到的文字无法定位，请用本机便携版复核。");
    for (const rect of frame.codes || [])
      rows.push({ label: "二维码或条码", hide: true, boxes: [box(frame, rect, 8)] });
    return rows;
  });
  const draft = { terms: [], changes, checked: [], undo: [], redo: [], version: 1 };
  const professionalNames = new Set();
  for (const frame of frames)
    for (const span of frame.spans)
      if (span.keep && span.professional) {
        const name = frame.text.slice(span.start, span.end).trim();
        if (name && name !== "律师事务所") professionalNames.add(name);
      }
  draft.professionalNames = [...professionalNames];
  // The task list can apply to several documents. Absence here does not
  // mean we have verified that a name is absent from the underlying pixels.
  if (terms.length) {
    const flat = literalKey(frames.map((frame) => frame.text).join("\n"));
    draft.unlocated = terms.filter((term) => !flat.includes(literalKey(term)));
  }
  addTerms(frames, draft, terms);
  return draft;
}
export function addTerms(frames, draft, terms) {
  const extra = terms.filter(
    (x) => literalKey(x) && !draft.terms.some((y) => literalKey(x) === literalKey(y)),
  );
  if (!extra.length) return 0;
  const masks = frames[0].blob ? pageTerms(frames, extra) : null;
  let count = 0;
  for (const [i, frame] of frames.entries()) {
    const found = masks
      ? (masks.get(i) || []).map((r) => ({ boxes: [box(frame, r)] }))
      : findProtectedLiterals(frame.text, extra).map(({ start, end }) => ({ start, end, boxes: [] }));
    if (!found.length) continue;
    const rows = (draft.changes[i] = structuredClone(draft.changes[i]));
    for (const item of found) {
      if (masks) {
        const rect = item.boxes[0];
        const duplicate = rows.find(
          (r) => r.boxes.length === 1 && Object.keys(rect).every((k) => r.boxes[0][k] === rect[k]),
        );
        if (duplicate) {
          duplicate.required = duplicate.hide = true;
          count++;
          continue;
        }
      }
      rows.push({ ...item, hide: true, required: true, label: "指定遮盖" });
      count++;
      if (!masks)
        for (const prev of rows)
          if (prev !== rows.at(-1) && prev.start >= item.start && prev.end <= item.end) prev.covered = true;
    }
  }
  draft.terms.push(...extra);
  return count;
}
// Both plain-text preview and byte production use the same offsets.
export function ranges(text, rows) {
  const sorted = rows
    .map((r, id) => ({ ...r, id, start: r.maskStart ?? r.start, end: r.maskEnd ?? r.end }))
    .filter((r) => r.hide && r.end !== undefined)
    .sort((a, b) => a.start - b.start);
  const parts = [];
  let pos = 0;
  for (const r of sorted) {
    if (r.end <= pos) continue;
    if (pos < r.start) parts.push({ text: text.slice(pos, r.start) });
    const value = text.slice(Math.max(pos, r.start), r.end);
    parts.push({ text: value, masked: value.replace(/[^\s]/gu, "＊"), id: r.id });
    pos = r.end;
  }
  parts.push({ text: text.slice(pos) });
  return parts;
}
export function draw(canvas, bitmap, rows, preview) {
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const g = canvas.getContext("2d");
  g.drawImage(bitmap, 0, 0);
  g.lineWidth = Math.max(2, bitmap.width / 450);
  g.strokeStyle = "#be380f";
  g.fillStyle = preview ? "#000" : "#ff9d0044";
  for (const r of rows)
    if (r.hide)
      for (const { x, y, width, height } of r.boxes) {
        g.fillRect(x, y, width, height);
        if (!preview) g.strokeRect(x, y, width, height);
      }
}

const encoder = new TextEncoder();
async function digest(file) {
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(hash));
}
function verifyText(input, output, terms) {
  if (remainingLiterals(output, terms)) throw Error("复查仍有指定内容，请在原件中补遮后再试。");
  if (verifyUtilityConservation(input, output).utility !== "pass")
    throw Error("复查发现金额或日期发生变化，请检查相邻遮盖范围。");
}
// A page's decision array belongs to a single document and recipient.
// Reuse a checked OCR read only when the encoded page is identical.
const reads = new WeakMap();
async function makeCopy(frames, draft, progress) {
  if (!frames[0].blob) {
    const source = frames[0].text;
    const file = new Blob(
      ranges(source, draft.changes[0]).map((p) => p.masked ?? p.text),
      { type: "text/plain;charset=utf-8" },
    );
    verifyText(source, await file.text(), draft.terms);
    return file;
  }
  const output = [],
    readback = [];
  for (const [i, frame] of frames.entries()) {
    const c = document.createElement("canvas"),
      rows = draft.changes[i];
    const img = await createImageBitmap(frame.blob);
    draw(c, img, rows, true);
    img.close();
    const blob = await png(c),
      decoded = await createImageBitmap(blob);
    try {
      c.getContext("2d").drawImage(decoded, 0, 0);
      for (const row of rows)
        if (row.hide)
          for (const r of row.boxes) {
            const region = c.getContext("2d").getImageData(r.x, r.y, r.width, r.height).data;
            if (!region.every((x, n) => x === (n % 4 === 3 ? 255 : 0)))
              throw Error("实际图片遮盖不完整，请重新补框。");
          }
    } finally {
      decoded.close();
      c.width = 0;
    }
    const key = (await digest(blob)).join(".");
    const previous = reads.get(rows);
    const back = previous?.key === key
      ? previous.back
      : await recognize({ image: await createImageBitmap(blob), onlyOCR: true }, (s) =>
          progress("复查第 " + (i + 1) + " 页 · " + s),
        );
    if (back.codes.length) throw Error("第 " + (i + 1) + " 页仍有可读取的二维码或条码。");
    const selected = rows
      .filter((r) => r.hide && r.end !== undefined)
      .map((r) => frame.text.slice(r.start, r.end))
      .filter(
        (s) =>
          literalKey(s).length >= 2 && !rows.some((r) => !r.hide && frame.text.slice(r.start, r.end) === s),
      );
    verifyText(frame.text, back.text, selected);
    reads.set(rows, { key, back });
    readback.push(back);
    output.push({ blob, size: frame.size });
  }
  if (pageTerms(readback, draft.terms, true).size)
    throw Error("图片复查仍有指定内容，请检查折行与跨页位置。");
  return frames[0].size ? window.localPDF.encode(output) : output[0].blob;
}
// Sign the exact bytes and review plan with a non-exportable key for this tab.
// The recipient gets only the copy. No document data goes into persistent storage.
async function binding(job, draft, file) {
  return encoder.encode(
    JSON.stringify([
      job.id,
      job.recipient,
      draft.version,
      draft.terms,
      draft.changes,
      await digest(job.file),
      await digest(file),
    ]),
  );
}
let identity;
const algorithm = { name: "ECDSA", hash: "SHA-256" };
export async function approve(job, draft, progress) {
  const file = await makeCopy(job.frames, draft, progress);
  identity ??= crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const signature = await crypto.subtle.sign(
    algorithm,
    (await identity).privateKey,
    await binding(job, draft, file),
  );
  return { file, signature };
}
export async function verified(job, draft) {
  const { file, signature } = draft.signed;
  if (
    !(await crypto.subtle.verify(
      algorithm,
      (await identity).publicKey,
      signature,
      await binding(job, draft, file),
    ))
  )
    throw Error("副本与核对记录不一致，请重新核对。");
  return file;
}
