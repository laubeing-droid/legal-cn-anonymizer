// Review panel page (ticket 6): a single self-contained HTML page (no
// external assets, offline-capable) served by the local review server. The
// layout follows the reference review UI: original text with highlighted
// spans on the left, grouped hit panel with per-hit disposition / code edit /
// locate / exempt / remove on the right, code table with inline editing, an
// undo/redo toolbar and an apply step. The page talks to the same-origin
// local server only; mutating posts carry the write-origin guard header.

export const PANEL_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>复核面板</title>
<style>
  :root { --line:#d8dee6; --bg:#f7f8fa; --accent:#2563eb; --warn:#b45309; --ok:#047857; }
  * { box-sizing: border-box; }
  body { margin:0; font: 14px/1.5 "Segoe UI","Microsoft YaHei",sans-serif; color:#1f2937; background:var(--bg); }
  header { display:flex; gap:12px; align-items:center; padding:8px 14px; background:#fff; border-bottom:1px solid var(--line); position:sticky; top:0; z-index:5; }
  header b { font-size:15px; }
  header .spacer { flex:1; }
  button { border:1px solid var(--line); background:#fff; border-radius:6px; padding:4px 10px; cursor:pointer; font:inherit; }
  button:hover { border-color:var(--accent); color:var(--accent); }
  button:disabled { opacity:.45; cursor:not-allowed; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  main { display:grid; grid-template-columns: minmax(0,1fr) 420px; gap:0; height: calc(100vh - 45px); }
  #textwrap { overflow:auto; padding:16px; border-right:1px solid var(--line); position:relative; }
  #block-banner { position:sticky; top:0; z-index:4; background:#fef2f2; border:1px solid #fca5a5; color:#991b1b; border-radius:8px; padding:8px 12px; margin-bottom:10px; display:flex; flex-direction:column; gap:4px; }
  #block-banner .btitle { font-weight:600; }
  #block-banner a.cand { color:var(--accent); cursor:pointer; text-decoration:underline; font-size:12px; width:fit-content; }
  .rangemark { background:#fde68a; outline:2px solid var(--warn); }
  #text { white-space:pre-wrap; font: 15px/1.9 Georgia,"Songti SC",SimSun,serif; }
  .hit { border-radius:3px; padding:0 1px; cursor:pointer; outline:1px solid transparent; }
  .hit.code { background:#dbeafe; outline-color:#93c5fd; }
  .hit.partialMask, .hit.fullMask, .hit.erase { background:#fee2e2; outline-color:#fca5a5; }
  .hit.keep { background:#e5e7eb; outline-color:#cbd5e1; }
  .hit.exempt { background:#fef3c7; outline-color:#fcd34d; }
  .hit.focused { outline:2px solid var(--accent); background:#bfdbfe; }
  .hit.selected { background:#93c5fd; outline:2px solid var(--accent); }
  #selbar { position:sticky; bottom:10px; margin-top:12px; background:#fff; border:1px solid var(--line); border-radius:8px; padding:8px 10px; display:flex; gap:8px; align-items:center; box-shadow:0 2px 8px rgba(0,0,0,.08); }
  #selbar select { font:inherit; }
  aside { overflow:auto; padding:12px; display:flex; flex-direction:column; gap:12px; }
  .panel { background:#fff; border:1px solid var(--line); border-radius:8px; }
  .panel h3 { margin:0; padding:8px 12px; border-bottom:1px solid var(--line); font-size:13px; display:flex; gap:8px; align-items:center; }
  .panel h3 .n { color:#6b7280; font-weight:normal; }
  .panel .body { padding:8px 12px; max-height:40vh; overflow:auto; }
  .group { margin-bottom:10px; }
  .group > .ghead { font-weight:600; color:#374151; padding:2px 0; }
  .hitrow { display:flex; flex-direction:column; gap:4px; border:1px solid var(--line); border-radius:6px; padding:6px 8px; margin:4px 0; background:#fafafa; }
  .hitrow .meta { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .hitrow .surface { font-weight:600; }
  .hitrow .offs { color:#9ca3af; font-size:12px; }
  .hitrow .badge { font-size:12px; border-radius:10px; padding:1px 8px; background:#e5e7eb; }
  .hitrow.exempt { background:#fef9c3; }
  .hitrow .ops { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
  .hitrow input { font:inherit; border:1px solid var(--line); border-radius:4px; padding:2px 6px; width:120px; }
  #images .imgblock { border:1px solid var(--line); border-radius:6px; padding:8px; margin-bottom:10px; background:#fafafa; }
  #images canvas { width:100%; height:auto; display:block; border:1px solid var(--line); background:#fff; touch-action:none; cursor:crosshair; }
  #images img.cand { width:100%; height:auto; display:block; border:1px solid var(--line); background:#fff; margin-top:6px; }
  #images .imgmeta { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin:6px 0; }
  table { border-collapse:collapse; width:100%; font-size:13px; }
  th, td { border-bottom:1px solid var(--line); padding:4px 6px; text-align:left; }
  td input { font:inherit; border:1px solid var(--line); border-radius:4px; padding:2px 6px; width:130px; }
  a.loc { color:var(--accent); cursor:pointer; text-decoration:underline; font-size:12px; }
  #events .evt { font-size:12px; color:#4b5563; padding:2px 0; border-bottom:1px dashed #e5e7eb; }
  #applyresult { padding:12px; }
  #applyresult pre { white-space:pre-wrap; background:#0f172a; color:#e2e8f0; padding:12px; border-radius:8px; max-height:40vh; overflow:auto; }
  #applyresult .nums { display:flex; gap:14px; flex-wrap:wrap; margin-bottom:10px; }
  .muted { color:#6b7280; }
  .err { color:#b91c1c; font-size:12px; margin-top:4px; }
</style>
</head>
<body>
<header>
  <b>复核面板</b>
  <span class="muted" id="matter"></span>
  <span class="muted" id="mode"></span>
  <span class="spacer"></span>
  <span class="muted" id="stats"></span>
  <button id="undo" title="撤销上一次标注决定">撤销</button>
  <button id="redo" title="重做">重做</button>
  <button id="toggle-codes">代号表</button>
  <button id="toggle-events">决策事件</button>
  <button id="apply" class="primary">完成复核</button>
</header>
<main>
  <section id="textwrap">
    <div id="block-banner" hidden></div>
    <div id="text"></div>
    <div id="selbar" hidden>
      <span>补标：</span>
      <select id="sel-type"></select>
      <select id="sel-action"></select>
      <button id="sel-add" class="primary">补标选中</button>
      <button id="sel-cancel">取消</button>
      <span class="err" id="sel-err"></span>
    </div>
    <div class="muted" id="selhint" style="margin-top:14px">提示：在左侧原文中选中一段文字后可框选补标；点击高亮块可在右侧命中面板定位。</div>
  </section>
  <aside>
    <div class="panel" id="hits-panel">
      <h3>命中项 <span class="n" id="hits-count"></span></h3>
      <div class="body" id="hits"></div>
    </div>
    <div class="panel" id="images-panel" hidden>
      <h3>图片 <span class="n" id="images-count"></span></h3>
      <div class="body" id="images"></div>
    </div>
    <div class="panel" id="codes-panel" hidden>
      <h3>代号表 <span class="n" id="codes-count"></span></h3>
      <div class="body">
        <table><thead><tr><th>代号</th><th>原文</th><th>出现</th><th></th></tr></thead><tbody id="codes"></tbody></table>
        <div class="muted" style="margin-top:6px">行内改代号会同步到本项目所有文件；改名受唯一性约束。</div>
      </div>
    </div>
    <div class="panel" id="events-panel" hidden>
      <h3>决策事件（入档） <span class="n" id="events-count"></span></h3>
      <div class="body" id="events"></div>
    </div>
    <div class="panel" id="applyresult" hidden></div>
  </aside>
</main>
<script>
"use strict";
let state = null;
let focused = -1;
const ACTIONS = [
  ["code", "代号（可还原）"],
  ["partialMask", "部分掩码"],
  ["fullMask", "完全掩码"],
  ["erase", "擦除"],
  ["keep", "保留不动"],
];

function post(path, body) {
  return fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lca-review": "1" },
    body: JSON.stringify(body),
  }).then(async (res) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || ("HTTP " + res.status)), { detail: data });
    return data;
  });
}

function op(body) {
  return post("/api/decision", body).then((next) => { if (!state || next.eventCount >= state.eventCount) { state = next; render(); } }).catch((e) => alert("操作失败：" + e.message));
}

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function renderText() {
  const host = document.getElementById("text");
  host.textContent = "";
  const active = state.spans.filter((s) => s.status !== "dropped").sort((a, b) => a.start - b.start);
  const mark = window.__rangeMark;
  const items = active.slice();
  if (mark && !active.some((s) => s.start < mark.end && mark.start < s.end)) {
    items.push({ start: mark.start, end: mark.end, mark: true });
    items.sort((a, b) => a.start - b.start);
  }
  let cursor = 0;
  for (const span of items) {
    if (span.start > cursor) host.append(state.text.slice(cursor, span.start));
    if (span.mark) {
      host.append(el("span", { class: "rangemark", id: "rangemark" }, state.text.slice(span.start, span.end)));
    } else {
      host.append(el("span", {
        class: "hit " + (span.status === "exempt" ? "exempt" : span.action) + (span.index === focused ? " focused" : ""),
        "data-i": span.index,
        onclick: () => focusHit(span.index),
      }, state.text.slice(span.start, span.end)));
    }
    cursor = span.end;
  }
  host.append(state.text.slice(cursor));
}

// 票30: jump to an unframed residual position — the delivery check reports
// output-text leftovers the detection never framed, so there is no hit row
// to focus; the range is highlighted in place instead.
function focusRange(start, end) {
  window.__rangeMark = { start, end };
  renderText();
  const mark = document.getElementById("rangemark");
  if (mark) mark.scrollIntoView({ block: "center" });
}

// 票30: the in-page interception banner (replaces the alert) — reasons, gate
// names, residual counts and jump links built from the structured detail
// (counts and frame indices/offsets only, never a surface).
function showBlock(detail) {
  const banner = document.getElementById("block-banner");
  banner.textContent = "";
  banner.hidden = false;
  const title = el("div", { class: "btitle" });
  if (detail.error === "delivery_blocked") {
    if ((detail.residuals?.ledgerSurfaceResidual ?? 0) > 0) {
      const n = (detail.candidates && detail.candidates.length) || detail.residuals.ledgerSurfaceResidual;
      title.textContent = "交付检查：同名漏处 " + n + " 处";
    } else if ((detail.residuals?.ruleResidual ?? 0) > 0) {
      title.textContent = "交付检查：规则残留 " + detail.residuals.ruleResidual + " 处";
    } else {
      title.textContent = "交付检查未通过";
    }
    if ((detail.residuals?.moneyInvariantFailures ?? 0) > 0) title.textContent += "，金额变动 " + detail.residuals.moneyInvariantFailures + " 处";
    if ((detail.residuals?.legalDateInvariantFailures ?? 0) > 0) title.textContent += "，法律事件日期变动 " + detail.residuals.legalDateInvariantFailures + " 处";
  } else if (detail.error === "review_confirmation_required") {
    title.textContent = "复核未完成：还有 " + (detail.candidates ? detail.candidates.length : 0) + " 处未确认";
  } else {
    title.textContent = "拦截：" + (detail.error || "未知原因");
    if (detail.reasons && detail.reasons.length) title.textContent += "（" + detail.reasons.join("；") + "）";
  }
  banner.append(title);
  if (detail.gates && Object.keys(detail.gates).length) {
    banner.append(el("div", { class: "cand" }, "门：" + Object.entries(detail.gates).map(([k, v]) => k + "=" + v).join("，")));
  }
  for (const cand of detail.candidates || []) {
    const label = cand.index !== undefined
      ? "定位第 " + cand.index + " 框 [" + cand.start + "," + cand.end + ")"
      : "定位 [" + cand.start + "," + cand.end + ")";
    banner.append(el("a", { class: "loc cand", onclick: () => {
      if (cand.index !== undefined) focusHit(cand.index);
      else focusRange(cand.start, cand.end);
    } }, label));
  }
}

function focusHit(index) {
  focused = index;
  renderText();
  document.querySelectorAll("#hits .hitrow").forEach((row) => {
    row.style.outline = Number(row.dataset.i) === index ? "2px solid var(--accent)" : "";
  });
}

function renderHits() {
  const host = document.getElementById("hits");
  host.textContent = "";
  const dropped = state.spans.filter((s) => s.status === "dropped").length;
  document.getElementById("hits-count").textContent =
    state.spans.length - dropped + " 处命中（已移除 " + dropped + "）";
  for (const group of state.groups) {
    const g = el("div", { class: "group" }, el("div", { class: "ghead" }, group.label + "（" + group.count + "）"));
    for (const index of group.indices) {
      const span = state.spans[index];
      const actionSel = el("select", { onchange: (e) => op({ op: "annotate", index, action: e.target.value }) },
        ...ACTIONS.map(([v, label]) => el("option", { value: v, ...(v === span.action ? { selected: "" } : {}) }, label)));
      const codeInput = el("input", { value: span.code || "", placeholder: "代号", "aria-label": "代号", title: "输入后按 Enter 保存代号", onkeydown: (e) => {
        if (e.key === "Enter" && e.target.value && e.target.value !== span.code) op({ op: "rename_code", code: span.code, display: e.target.value });
      } });
      const row = el("div", { class: "hitrow" + (span.status === "exempt" ? " exempt" : ""), "data-i": index },
        el("div", { class: "meta" },
          el("span", { class: "surface" }, span.surface),
          el("span", { class: "offs" }, "[" + span.start + "," + span.end + ")"),
          el("span", { class: "badge" },
            span.provenance === "manual" ? "人工补标"
              : span.provenance === "ruleOverride" ? "规则覆盖"
                : span.provenance === "modelConfirmed" ? "模型确认"
                  : span.provenance === "checksumCandidate" ? "校验位待核"
                    : span.provenance === "writingPropagation" ? "同写法传播"
                      : "默认遮"),
          span.status === "exempt" ? el("span", { class: "badge" }, "已豁免") : null,
        ),
        el("div", { class: "ops" },
          el("a", { class: "loc", onclick: () => focusHit(index) }, "定位原文"),
          actionSel,
          span.action === "code" ? codeInput : null,
          span.status === "exempt"
            ? el("button", { onclick: () => op({ op: "unexempt", index }) }, "解除豁免")
            : el("button", { onclick: () => op({ op: "exempt", index }) }, "白名单豁免"),
          el("button", { onclick: () => op({ op: "drop", index }) }, "移除标注"),
          el("button", { onclick: () => op({ op: "confirm", index }) }, "确认"),
        ),
      );
      g.append(row);
    }
    host.append(g);
  }
}

function renderCodes() {
  const body = document.getElementById("codes");
  body.textContent = "";
  document.getElementById("codes-count").textContent = state.codeTable.length + " 条";
  for (const row of state.codeTable) {
    const input = el("input", { value: row.code, "aria-label": "代号", title: "输入后按 Enter 保存代号", onkeydown: (e) => {
      if (e.key === "Enter" && e.target.value && e.target.value !== row.code) op({ op: "rename_code", code: row.code, display: e.target.value });
    } });
    body.append(el("tr", {},
      el("td", {}, input),
      el("td", {}, row.surface),
      el("td", {}, Object.values(row.occurrences).reduce((a, b) => a + b, 0)),
      el("td", {}, row.firstOffset !== null ? el("a", { class: "loc", onclick: () => focusHitByOffset(row.firstOffset) }, "定位原文") : null),
    ));
  }
}

function focusHitByOffset(offset) {
  const span = state.spans.find((s) => s.status !== "dropped" && offset >= s.start && offset < s.end);
  if (span) focusHit(span.index);
  else {
    const node = document.getElementById("text");
    node.scrollTop = 0;
    focusHit(-1);
  }
}

function renderEvents() {
  const host = document.getElementById("events");
  host.textContent = "";
  document.getElementById("events-count").textContent = state.eventCount + " 条";
  for (const evt of state.events.slice().reverse()) {
    host.append(el("div", { class: "evt" }, "#" + evt.seq + " " + evt.ts.slice(11, 19) + " " + evt.kind + (evt.actor === "engine" ? "（系统）" : "")));
  }
}

// ── 票32 嵌图复核（图片区） ─────────────────────────────────────────────
// 每张嵌入图都要看原图、看实际遮盖预览，才能确认；拖框补遮，移除候选框
// 表示明确保留该区域。未确认任何一张图都不能定稿。规则与逐页视觉轨一致。
const blobs = new Map();

function imgOp(body) {
  return post("/api/decision", body).then((next) => { if (!state || next.eventCount >= state.eventCount) { state = next; render(); } }).catch((e) => alert("图片操作失败：" + e.message));
}

async function blobUrl(key, path) {
  let u = blobs.get(key);
  if (!u) {
    const r = await fetch(path);
    if (!r.ok) { const data = await r.json().catch(() => ({})); throw new Error(data.error || ("HTTP " + r.status)); }
    u = URL.createObjectURL(await r.blob());
    blobs.set(key, u);
  }
  return u;
}

function dropStaleBlobUrls() {
  for (const [key, u] of blobs) {
    const i = Number(key.split(":")[0]), rev = Number(key.split(":")[1]);
    const img = (state.images || []).find((x) => x.index === i);
    if (!img || img.revision !== rev) { URL.revokeObjectURL(u); blobs.delete(key); }
  }
}

function paintImage(canvas, image, boxes, drag) {
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  ctx.lineWidth = Math.max(2, canvas.width / 400);
  ctx.font = Math.max(12, canvas.width / 70) + "px system-ui";
  for (const box of boxes) {
    ctx.strokeStyle = box.decision === "mask" ? "#c45d0b" : "#148245";
    ctx.strokeRect(box.x, box.y, box.width, box.height);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fillText("#" + box.id, box.x + 3, Math.max(16, box.y - 3));
  }
  if (drag) { ctx.strokeStyle = "#185b9a"; ctx.strokeRect(drag.x, drag.y, drag.ex - drag.x, drag.ey - drag.y); }
}

async function viewOriginal(img, canvas, quiet) {
  try {
    const url = await blobUrl(img.index + ":" + img.revision + ":original", "/api/image?image=" + img.index + "&view=original");
    const image = await new Promise((resolve, reject) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = () => reject(new Error("image_load_failed")); im.src = url; });
    canvas.__image = image;
    paintImage(canvas, image, img.boxes, null);
  } catch (e) { if (!quiet) alert("原图加载失败：" + e.message); }
}

async function viewPreview(img, cand, canvas, quiet) {
  try {
    const url = await blobUrl(img.index + ":" + img.revision + ":preview", "/api/image?image=" + img.index + "&revision=" + img.revision);
    await new Promise((resolve, reject) => { cand.onload = () => resolve(); cand.onerror = () => reject(new Error("preview_load_failed")); cand.src = url; });
    const cur = (state.images || []).find((x) => x.index === img.index);
    if (cur && canvas.__image) paintImage(canvas, canvas.__image, cur.boxes, null);
  } catch (e) { if (!quiet) alert("预览加载失败：" + e.message); }
}

function attachImageDrag(canvas, img) {
  let drag = null;
  const point = (event) => {
    if (!canvas.__image) return null;
    const rect = canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(canvas.width, (event.clientX - rect.left) * canvas.width / rect.width)), y: Math.max(0, Math.min(canvas.height, (event.clientY - rect.top) * canvas.height / rect.height)) };
  };
  canvas.addEventListener("pointerdown", (event) => { const p = point(event); if (!p) return; drag = { x: p.x, y: p.y, ex: p.x, ey: p.y }; canvas.setPointerCapture(event.pointerId); });
  canvas.addEventListener("pointermove", (event) => { if (!drag) return; const p = point(event); if (!p) return; drag.ex = p.x; drag.ey = p.y; paintImage(canvas, canvas.__image, img.boxes, drag); });
  canvas.addEventListener("pointerup", (event) => {
    if (!drag) return;
    const p = point(event); const start = drag; drag = null;
    if (!p) { if (canvas.__image) paintImage(canvas, canvas.__image, img.boxes, null); return; }
    const x = Math.floor(Math.min(start.x, p.x)), y = Math.floor(Math.min(start.y, p.y)),
      width = Math.min(canvas.width, Math.ceil(Math.max(start.x, p.x))) - x, height = Math.min(canvas.height, Math.ceil(Math.max(start.y, p.y))) - y;
    if (canvas.__image) paintImage(canvas, canvas.__image, img.boxes, null);
    if (width > 0 && height > 0) imgOp({ op: "add", image: img.index, revision: img.revision, box: { x, y, width, height, shape: "rect" } });
  });
  canvas.addEventListener("pointercancel", () => { drag = null; if (canvas.__image) paintImage(canvas, canvas.__image, img.boxes, null); });
}

function renderImages() {
  const panel = document.getElementById("images-panel");
  const host = document.getElementById("images");
  const images = state.images || [];
  panel.hidden = images.length === 0;
  document.getElementById("images-count").textContent = images.length + " 张（每张都要看原图、看预览并确认）";
  host.textContent = "";
  dropStaleBlobUrls();
  for (const img of images) {
    const canvas = el("canvas", {});
    const cand = el("img", { class: "cand", alt: "遮盖候选预览" });
    const block = el("div", { class: "imgblock" },
      el("div", { class: "imgmeta" },
        el("b", {}, "图 " + (img.index + 1)),
        el("span", { class: "muted" }, img.width + "×" + img.height + " · " + img.part.split("/").pop()),
        el("span", { class: "badge" }, img.confirmed ? "已确认" : "待确认")),
      canvas,
      cand,
      el("div", { class: "imgmeta" },
        el("button", { onclick: () => viewOriginal(img, canvas) }, "看原图"),
        el("button", { onclick: () => viewPreview(img, cand, canvas) }, "看预览"),
        el("button", { onclick: () => imgOp({ op: "confirm", image: img.index, revision: img.revision }) }, "确认本图")));
    for (const box of img.boxes) {
      block.append(el("div", { class: "imgmeta" },
        el("span", { class: "muted" }, "#" + box.id + " " + (box.category === "ocr_low_confidence" ? "OCR识别不确定" : (box.category || box.kind)) + " · " + (box.decision === "mask" ? "遮盖" : "明确保留")),
        el("button", { onclick: () => imgOp({ op: box.decision === "mask" ? "remove" : "restore", image: img.index, revision: img.revision, id: box.id }) }, box.decision === "mask" ? "移除框，保留区域" : "恢复遮盖")));
    }
    host.append(block);
    attachImageDrag(canvas, img);
    if (blobs.has(img.index + ":" + img.revision + ":original")) viewOriginal(img, canvas, true);
    if (blobs.has(img.index + ":" + img.revision + ":preview")) viewPreview(img, cand, canvas, true);
  }
}

function renderTypes() {
  const typeSel = document.getElementById("sel-type");
  typeSel.textContent = "";
  for (const t of state.types) typeSel.append(el("option", { value: t.key }, t.label + "（" + t.key + "）"));
  const actionSel = document.getElementById("sel-action");
  actionSel.textContent = "";
  for (const [v, label] of ACTIONS) actionSel.append(el("option", { value: v }, label));
}

function render() {
  document.getElementById("matter").textContent = "事项 " + state.matterId;
  document.getElementById("mode").textContent = "模式 " + state.mode;
  const activeCount = state.spans.filter((s) => s.status !== "dropped").length;
  document.getElementById("stats").textContent =
    "命中 " + activeCount + "｜豁免 " + state.whitelist.length + "｜事件 " + state.eventCount + (state.applied ? "｜已定稿" : "");
  document.getElementById("undo").disabled = state.applied;
  document.getElementById("redo").disabled = state.applied;
  document.getElementById("apply").disabled = state.applied;
  renderText();
  renderHits();
  renderImages();
  renderCodes();
  renderEvents();
  renderTypes();
  if (state.applied) {
    document.getElementById("selbar").hidden = true;
  }
}

// ── box-select patching ─────────────────────────────────────────────────
// Absolute text offset of a selection boundary inside #text, via a text walk.
function absOffset(node, offset) {
  const host = document.getElementById("text");
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let acc = 0;
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (n === node) return acc + offset;
    acc += n.textContent.length;
  }
  return null;
}

function showSelectionBar() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) { document.getElementById("selbar").hidden = true; return; }
  const range = sel.getRangeAt(0);
  const host = document.getElementById("text");
  if (!host.contains(range.startContainer) || !host.contains(range.endContainer)) return;
  const start = absOffset(range.startContainer, range.startOffset);
  const end = absOffset(range.endContainer, range.endOffset);
  if (start === null || end === null || start >= end) return;
  window.__sel = { start, end };
  document.getElementById("sel-err").textContent = "";
  document.getElementById("selbar").hidden = false;
  document.getElementById("selhint").textContent =
    "已框选 [" + start + "," + end + "）：「" + state.text.slice(start, end) + "」";
}

document.addEventListener("selectionchange", () => {
  if (!state || state.applied) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
    const host = document.getElementById("text");
    if (host.contains(sel.getRangeAt(0).commonAncestorContainer)) { showSelectionBar(); return; }
  }
});

document.getElementById("sel-add").addEventListener("click", () => {
  const range = window.__sel;
  if (!range) return;
  op({ op: "patch_add", start: range.start, end: range.end,
       type: document.getElementById("sel-type").value,
       action: document.getElementById("sel-action").value })
    .then(() => { document.getElementById("selbar").hidden = true; });
});
document.getElementById("sel-cancel").addEventListener("click", () => {
  document.getElementById("selbar").hidden = true;
  document.getElementById("selhint").textContent = "提示：在左侧原文中选中一段文字后可框选补标；点击高亮块可在右侧命中面板定位。";
});

// ── toolbar ──────────────────────────────────────────────────────────────
document.getElementById("undo").addEventListener("click", () => op({ op: "undo" }));
document.getElementById("redo").addEventListener("click", () => op({ op: "redo" }));
document.getElementById("toggle-codes").addEventListener("click", () => {
  const p = document.getElementById("codes-panel");
  p.hidden = !p.hidden;
});
document.getElementById("toggle-events").addEventListener("click", () => {
  const p = document.getElementById("events-panel");
  p.hidden = !p.hidden;
});
document.getElementById("apply").addEventListener("click", () => {
  if (!confirm("完成复核并生成脱敏稿？")) return;
  post("/api/apply", {}).then((data) => {
    document.getElementById("block-banner").hidden = true;
    Object.assign(state, data.reviewState);
    render();
    const host = document.getElementById("applyresult");
    host.hidden = false;
    host.textContent = "";
    host.append(el("h3", {}, "定稿完成"));
    const nums = el("div", { class: "nums" });
    for (const [k, v] of Object.entries(data.counts)) nums.append(el("span", {}, k + "：" + v));
    host.append(nums, el("p", { class: "muted" }, "输出：" + data.output), el("pre", {}, data.text));
  }).catch((e) => showBlock(e.detail || { error: e.message }));
});

fetch("/api/state").then((res) => res.json()).then((data) => { state = data; render(); });
</script>
</body>
</html>
`;
