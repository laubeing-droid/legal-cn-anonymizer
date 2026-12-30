import { openFile, begin, addTerms, ranges, draw, approve, verified } from "./document.js";
import { release } from "./resources.js";
const $ = (id) => document.getElementById(id);
const jobs = [];
let selected = null,
  queue = Promise.resolve(),
  phase = 0,
  activePage = 0,
  toast;
const draft = () => selected?.editions[selected.recipient];
const message = (text, keep = false) => {
  clearTimeout(toast);
  $("notice").hidden = false;
  $("notice").textContent = text;
  if (!keep) toast = setTimeout(() => ($("notice").hidden = true), 4200);
};
function ask(title, detail, yes, run) {
  $("dlgTitle").textContent = title;
  $("detail").textContent = detail;
  $("accept").textContent = yes;
  $("cancel").hidden = !run;
  $("cancel").onclick = () => $("decision").close();
  $("accept").onclick = () => {
    $("decision").close();
    run?.();
  };
  $("decision").showModal();
}
function line(text) {
  const n = document.createElement("span");
  n.textContent = text;
  return n;
}
function action(title, click) {
  const b = document.createElement("button");
  b.textContent = title;
  b.onclick = click;
  return b;
}
function list() {
  const pending = jobs.filter((j) => !j.frames && !j.error).length;
  $("count").textContent = jobs.length + " 份" + (pending ? " · 还剩 " + pending + " 份" : "");
  const focused = $("jobs").contains(document.activeElement) ? document.activeElement : null;
  $("jobs").replaceChildren(
    ...jobs.map((job, i) => {
      const b = (job.button ??= action("", () => show(job)));
      b.textContent = i + 1 + "　" + job.file.name;
      b.removeAttribute("aria-current");
      if (job === selected) b.setAttribute("aria-current", "true");
      const s = document.createElement("small");
      s.textContent = job.signing
        ? job.status
        : job.editions[job.recipient]?.problem
          ? "复查未通过 · 可修正"
          : job.error
            ? "未完成 · 可重试"
            : job.frames
              ? job.recipient + " · " + (job.editions[job.recipient].signed ? "已签署" : "待核对")
              : job.status;
      b.append(s);
      return b;
    }),
  );
  focused?.focus({ preventScroll: true });
}
function show(job) {
  if (selected?.frames) selected.page = activePage;
  selected = job;
  $("review").inert = !!job?.signing;
  if (job?.signing) message(job.status, true);
  else if (draft()?.problem) message(draft().problem, true);
  else $("notice").hidden = true;
  activePage = job?.page || 0;
  phase++;
  $("review").hidden = !job;
  $("home").hidden = !!job;
  list();
  $("q").value = "";
  $("compare").classList.remove("single");
  $("view").textContent = "只看副本";
  for (const id of ["original", "result", "items", "summary", "title", "tip", "state"])
    $(id).replaceChildren();
  if (!job) {
    $("source").focus();
    return;
  }
  $("title").textContent = job.file.name;
  $("working").hidden = !!job.frames;
  $("ready").hidden = !job.frames;
  $("audience").value = job.recipient;
  if (job.frames) render();
  else update(job);
}
function update(job) {
  list();
  if (selected !== job) return;
  $("state").textContent = job.error || job.status;
  $("retry").hidden = !job.error;
}
function processJob(job) {
  job.error = "";
  job.status = "等待识别";
  update(job);
  queue = queue.then(async () => {
    if (!jobs.includes(job)) return;
    try {
      // Reuse only recognition of identical input still open on this page.
      // Each decision set, recipient and signature is constructed anew.
      const ext = job.file.name.split(".").pop().toLowerCase();
      const peers = jobs.filter(
        (j) =>
          j.frames && j.file.size === job.file.size && j.file.name.split(".").pop().toLowerCase() === ext,
      );
      let frames;
      if (peers.length) {
        const key = async (j) =>
          (j.digest ??= Array.from(
            new Uint8Array(await crypto.subtle.digest("SHA-256", await j.file.arrayBuffer())),
          ).join("."));
        job.status = "核对同批材料";
        update(job);
        for (const other of peers)
          if ((await key(job)) === (await key(other)) && jobs.includes(other)) {
            frames = other.frames;
            break;
          }
      }
      frames ??= await openFile(job.file, (s) => {
        job.status = s;
        update(job);
      });
      if (!jobs.includes(job)) return;
      job.editions[job.recipient] = begin(frames, job.terms);
      job.frames = frames;
      if (selected === job) show(job);
      else list();
    } catch (e) {
      job.error = e.message || "识别中断，请重试。";
      update(job);
    }
  });
}
function add(files) {
  let first;
  for (const file of files) {
    const terms = $("terms")
      .value.split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const job = { id: crypto.randomUUID(), file, terms, recipient: "AI", editions: {} };
    jobs.push(job);
    first ??= job;
    processJob(job);
  }
  if (first) {
    $("terms").value = "";
    show(first);
    message("已添加 " + files.length + " 份，逐份在本机识别。");
  }
}
$("create").onclick = () => show(null);
$("choose").onclick = () => $("files").click();
$("files").onchange = (e) => {
  add([...e.target.files]);
  e.target.value = "";
};
$("source").oninput = () => {
  $("start").disabled = !$("source").value.trim();
  $("length").textContent = $("source").value.length + " 字";
};
$("start").onclick = () => {
  add([new File([$("source").value], "粘贴文字 " + (jobs.length + 1) + ".txt")]);
  $("source").value = "";
  $("source").oninput();
};
document.addEventListener("paste", (e) => {
  if (document.querySelector("dialog[open]")) return;
  const images = [...e.clipboardData.files]
    .filter((f) => /^image\/(png|jpeg)$/.test(f.type))
    .map((f) =>
      /\.(png|jpe?g)$/i.test(f.name)
        ? f
        : new File([f], "粘贴截图." + (f.type === "image/jpeg" ? "jpg" : "png"), { type: f.type }),
    );
  if (images.length) {
    e.preventDefault();
    add(images);
    return;
  }
  if (e.target.matches("input,textarea")) return;
  const t = e.clipboardData.getData("text/plain");
  if (t) {
    e.preventDefault();
    show(null);
    $("source").setRangeText(t);
    $("source").oninput();
  }
});
document.ondragover = (e) => {
  e.preventDefault();
  document.body.classList.add("drag");
};
document.ondragleave = (e) => {
  if (!e.relatedTarget) document.body.classList.remove("drag");
};
document.ondrop = (e) => {
  e.preventDefault();
  document.body.classList.remove("drag");
  if (!document.querySelector("dialog[open]")) add([...e.dataTransfer.files]);
};
$("retry").onclick = () => processJob(selected);
$("remove").onclick = () =>
  ask("移除这份材料？", "将清除本页中这份材料的所有版本。原文件和已下载的副本不受影响。", "移除", () => {
    jobs.splice(jobs.indexOf(selected), 1);
    show(jobs[0] || null);
    if (!jobs.length) release();
    message("已移除本页记录。");
  });
$("how").onclick = () =>
  ask(
    "使用说明",
    "请完整解压，双击 index.html。初次识别需载入本地模型，后续自动复用。文书与核对记录只存在当前页面。\n\n文字输出星号副本。图片与 PDF 仅保留处理后的像素，无法还原。头像、印章、签名请手工补框。核实金额、日期、角色、折行及图片边缘。\n\n原格式 Word、Excel、代号还原与换机备份请使用本机便携版。\n\nCtrl / ⌘ + K 查找命令，Ctrl / ⌘ + Z 撤销，加 Shift 重做。",
    "知道了",
  );
// Copy only changed pages. Shared page arrays are immutable across revisions.
function snapshot(d) {
  return { changes: d.changes, terms: d.terms };
}
function commitEdit(d, next) {
  d.undo.push(snapshot(d));
  if (d.undo.length > 24) d.undo.shift();
  d.redo = [];
  applyEdit(d, next);
}
function applyEdit(d, next) {
  const changed = next.changes.findIndex((rows, i) => d.changes[i] !== rows);
  if (changed >= 0 && d.changes[activePage] === next.changes[activePage]) {
    activePage = changed;
    $("q").value = "";
    $("original").scrollTop = $("result").scrollTop = 0;
  }
  d.checked = d.checked.map((ok, i) => ok && d.changes[i] === next.changes[i]);
  Object.assign(d, next);
  d.problem = "";
  d.signed = null;
  d.version++;
}
function changePage(edit) {
  const d = draft();
  const changes = d.changes.slice();
  changes[activePage] = structuredClone(changes[activePage]);
  edit(changes[activePage]);
  commitEdit(d, { changes, terms: d.terms });
}
function step(key, to) {
  const d = draft();
  if (!d[key].length) return;
  d[to].push(snapshot(d));
  applyEdit(d, d[key].pop());
  render();
  message(key === "undo" ? "已撤销，请核对改动处。" : "已重做，请核对改动处。");
}
$("undo").onclick = () => step("undo", "redo");
$("redo").onclick = () => step("redo", "undo");
$("audience").onchange = (e) => {
  $("notice").hidden = true;
  const prev = draft(),
    job = selected;
  job.recipient = e.target.value;
  const fresh = !draft();
  if (fresh) {
    // Copy supplemental masks, never the other recipient's permission to see originals.
    const next = structuredClone(snapshot(prev));
    for (const rows of next.changes)
      for (const row of rows) {
        row.hide = true;
        delete row.maskStart;
        delete row.maskEnd;
      }
    job.editions[job.recipient] = {
      ...next,
      professionalNames: prev.professionalNames,
      unlocated: prev.unlocated,
      version: 1,
      checked: [],
      undo: [],
      redo: [],
    };
  }
  render();
  message(fresh
    ? "给" + job.recipient + "的新副本已沿用补遮。此前保留的内容已重新遮盖，请核对。"
    : "已切回给" + job.recipient + "的副本，请核对收件对象和遮盖范围。");
};
const frame = () => selected.frames[activePage];
const entries = () => draft().changes[activePage];
function manual({ x, y, width, height }) {
  changePage((rows) => rows.push({ boxes: [{ x, y, width, height }], hide: true, label: "手动遮盖" }));
  render();
  message("已补框，请核对脱敏副本。");
}
function drawBox(c) {
  const point = (e) => {
    const r = c.getBoundingClientRect();
    return [
      Math.max(0, Math.min(c.width, ((e.clientX - r.x) * c.width) / r.width)),
      Math.max(0, Math.min(c.height, ((e.clientY - r.y) * c.height) / r.height)),
    ];
  };
  let start = null,
    path;
  const reset = () => {
    start = null;
    path?.remove();
  };
  c.onpointerdown = (e) => {
    if (e.button !== 0 || e.pointerType === "touch") return;
    reset();
    c.setPointerCapture(e.pointerId);
    start = point(e);
    path = document.createElement("div");
    path.style.cssText =
      "position:fixed;background:#ff9d0033;outline:2px solid #d94000;pointer-events:none";
    document.body.append(path);
  };
  c.onpointermove = (e) => {
    if (!start) return;
    const r = c.getBoundingClientRect(),
      x = r.x + (start[0] * r.width) / c.width,
      y = r.y + (start[1] * r.height) / c.height;
    Object.assign(path.style, {
      left: Math.min(x, e.clientX) + "px",
      top: Math.min(y, e.clientY) + "px",
      width: Math.abs(x - e.clientX) + "px",
      height: Math.abs(y - e.clientY) + "px",
    });
  };
  c.onpointercancel = c.onlostpointercapture = reset;
  c.onpointerup = (e) => {
    if (!start) return;
    const [a, b] = start,
      [u, v] = point(e);
    reset();
    const x = Math.floor(Math.min(a, u)),
      y = Math.floor(Math.min(b, v)),
      width = Math.ceil(Math.max(a, u)) - x,
      height = Math.ceil(Math.max(b, v)) - y;
    if (width > 2 && height > 2) manual({ x, y, width, height });
  };
}
$("coordinates").onclick = () => enterRectangle(frame().width, frame().height, manual);
// The original and result have matching text/mark nodes, even when a
// non-BMP character expands to two UTF-16 units only in the original.
function textLocation(host, row) {
  const source = $("original").childNodes;
  let offset = 0;
  for (let i = 0; i < source.length; i++) {
    const length = source[i].textContent.length;
    if (row.start < offset + length) {
      const node = host.childNodes[i];
      const range = document.createRange();
      if (node.nodeType === Node.TEXT_NODE) {
        range.setStart(node, row.start - offset);
        range.setEnd(node, Math.min(length, row.end - offset));
      } else range.selectNodeContents(node);
      return range;
    }
    offset += length;
  }
}
function locate(row) {
  const box = row.boxes[0];
  if (box) {
    const c = $("original").querySelector("canvas");
    if (!c) return;
    const k = (c.clientWidth || $("result").querySelector("canvas").clientWidth) / c.width;
    ($("original").clientWidth ? $("original") : $("result")).scrollIntoView({ block: "nearest" });
    for (const host of [$("original"), $("result")]) {
      host.scrollTo({ left: box.x * k - 60, top: box.y * k - 50 });
    }
  } else {
    const pane = $("original").clientWidth ? $("original") : $("result");
    const range = textLocation(pane, row);
    const rect = range?.getClientRects()[0];
    if (!rect) return;
    pane.scrollTop += rect.top - pane.getBoundingClientRect().top - pane.clientHeight / 3;
    pane.scrollIntoView({ block: "nearest" });
    if (CSS.highlights) {
      const highlight = new Highlight(range);
      CSS.highlights.set("located", highlight);
      setTimeout(() => {
        if (CSS.highlights.get("located") === highlight) CSS.highlights.delete("located");
      }, 1800);
    }
  }
}
// Limit a proposed text mask to a literal selection. The source span stays
// intact so the reviewer can widen it again or start a new recipient copy.
function adjust(id, value) {
  const dialog = $("bounds"), field = $("segment"), repeat = $("repeat");
  const current = entries(), row = current[id];
  const matches = current.filter((r) => r.hide && !r.required && !r.covered &&
    r.type === row.type && frame().text.slice(r.start, r.end) === value);
  $("repeatLabel").hidden = matches.length < 2;
  $("matchCount").textContent = "同时调整本份中相同的 " + matches.length + " 处（请核对是否同一对象）";
  repeat.checked = false;
  field.value = value;
  // A readonly textarea in Chromium ignores keyboard range selection.
  // Keep native selection but never accept an edit to the source.
  const normalized = field.value;
  field.onbeforeinput = (e) => e.preventDefault();
  field.oninput = () => {
    field.value = normalized;
    field.select();
    preview();
  };
  // Textarea selection offsets count a CRLF pair as one character.
  const offsets = [0];
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\r" && value[i + 1] === "\n") i++;
    offsets.push(i + 1);
  }
  function preview() {
    const a = offsets[field.selectionStart], b = offsets[field.selectionEnd];
    const chosen = value.slice(a, b);
    const valid = field.value === normalized && !!chosen.trim() && chosen.isWellFormed();
    $("applyBounds").disabled = !valid;
    $("example").textContent = valid
      ? "本处预览　" + value.slice(0, a) + chosen.replace(/[^\s]/gu, "＊") + value.slice(b)
      : "请先选中需要遮盖的文字。";
    return valid && { a, b };
  }
  field.onselectionchange = field.onselect = preview;
  $("dismissBounds").onclick = () => dialog.close();
  $("applyBounds").onclick = () => {
    const span = preview();
    if (!span) return;
    const targets = repeat.checked ? new Set(matches) : new Set([row]);
    dialog.close();
    changePage((rows) => {
      current.forEach((r, i) => {
        if (!targets.has(r)) return;
        rows[i].maskStart = r.start + span.a;
        rows[i].maskEnd = r.start + span.b;
      });
    });
    render();
    message("已调整 " + targets.size + " 处，请检查副本中露出的原文。");
  };
  dialog.onclose = () => {
    field.onbeforeinput = field.oninput = field.onselectionchange = field.onselect = null;
    $("applyBounds").onclick = null;
    field.value = $("example").textContent = "";
  };
  dialog.showModal();
  field.setSelectionRange(offsets.indexOf((row.maskStart ?? row.start) - row.start),
    offsets.indexOf((row.maskEnd ?? row.end) - row.start));
  preview();
}
function items() {
  const host = $("items"),
    top = host.scrollTop,
    frag = document.createDocumentFragment(),
    q = $("q").value.trim();
  let n = 0;
  for (const [id, row] of entries().entries()) {
    if (row.covered) continue;
    const label = row.label,
      value = row.end === undefined ? "" : frame().text.slice(row.start, row.end);
    if (q && !(label + value).includes(q)) continue;
    const div = document.createElement("div");
    div.className = "entry";
    const position = action(id + 1 + "　" + label + (value ? " · " + value : ""), () => {
      for (const el of host.children) el.classList.toggle("selected", el === div);
      locate(row.hide && row.maskStart !== undefined
        ? { ...row, start: row.maskStart, end: row.maskEnd } : row);
    });
    position.className = "position";
    if (row.uncertain && !row.required) div.append(line("请留意"));
    const partial = row.maskStart > row.start || row.maskEnd < row.end;
    div.append(position, line(row.hide ? (partial ? "部分遮盖" : "已遮盖") : "保留原文"));
    if (row.required) div.append(line("必遮项"));
    else {
      if (row.hide && !frame().blob && value.length > 1) {
        const edit = action("调整范围", () => adjust(id, value));
        edit.setAttribute("aria-label", "调整范围 · 第 " + (id + 1) + " 处");
        div.append(edit);
      }
      const toggle = action(row.hide ? "保留此处" : "重新遮盖", () => {
        const change = () => {
          changePage((rows) => {
            rows[id].hide = !row.hide;
          });
          render();
          message("已更新副本，请再次核对。");
        };
        if (row.hide) ask("在副本中保留这一处？", "此处原文或像素将对接收方可见。", "保留此处", change);
        else change();
      });
      toggle.setAttribute("aria-label", toggle.textContent + " · 第 " + (id + 1) + " 处");
      div.append(toggle);
    }
    frag.append(div);
    n++;
  }
  if (!n)
    frag.append(line(q ? "没有匹配的标注，可补遮全部同写法。" : "没有自动标注，请核对原件并补充遗漏。"));
  host.replaceChildren(frag);
  host.scrollTop = top;
}
$("q").oninput = items;
function supplement(terms) {
  const d = draft(),
    next = { changes: d.changes.slice(), terms: d.terms.slice() };
  const count = addTerms(selected.frames, next, terms);
  if (!count) {
    message("未找到新位置。若图片识别有误，请用补框。");
    return;
  }
  commitEdit(d, next);
  $("q").value = "";
  render();
  message("已补遮 " + count + " 处，含折行或空格变体。");
}
$("hideProfessionals").onclick = () => supplement(draft().professionalNames);
$("mark").onclick = () => {
  const term = $("q").value.trim();
  if (!term) return $("q").focus();
  supplement([term]);
};
$("view").onclick = () => {
  const result = $("result");
  const fraction = result.scrollTop / Math.max(1, result.scrollHeight - result.clientHeight);
  $("view").textContent = $("compare").classList.toggle("single") ? "并排对照" : "只看副本";
  result.scrollTop = fraction * (result.scrollHeight - result.clientHeight);
  $("original").scrollTop = result.scrollTop;
};
$("zoom").onclick = () => {
  $("zoom").setAttribute("aria-pressed", String($("compare").classList.toggle("large")));
};
for (const [a, b] of [
  ["original", "result"],
  ["result", "original"],
])
  $(a).onscroll = () => {
    if ($(a).clientWidth && $(b).clientWidth) {
      $(b).scrollTop = $(a).scrollTop;
      $(b).scrollLeft = $(a).scrollLeft;
    }
  };
function go(delta) {
  activePage += delta;
  $("q").value = "";
  $("original").scrollTop = $("result").scrollTop = 0;
  render();
}
$("prev").onclick = () => go(-1);
$("next").onclick = () => go(1);
$("checked").onclick = () => {
  draft().checked[activePage] = true;
  const next = selected.frames.findIndex((_, i) => !draft().checked[i]);
  if (next !== -1) go(next - activePage);
  else render();
  message(next === -1 ? "全部页面已核对，请签署。" : "已确认，已定位下一待核页。");
};
async function render() {
  const token = ++phase,
    d = draft(),
    f = frame(),
    rows = entries(),
    n = selected.frames.length,
    visual = !!f.blob;
  list();
  $("prev").disabled = !activePage;
  $("next").disabled = activePage === n - 1;
  $("pageNo").textContent =
    "第 " + (activePage + 1) + " / " + n + " 页 · 已核 " + d.checked.filter(Boolean).length + " 页";
  $("pages").hidden = !visual;
  $("checked").textContent = d.checked[activePage] ? "本页已确认" : "确认本页";
  $("undo").disabled = !d.undo.length;
  $("redo").disabled = !d.redo.length;
  $("download").hidden = !d.signed;
  $("copy").hidden = !d.signed || !!f.size;
  $("finish").disabled = $("checked").disabled = $("coordinates").disabled = true;
  $("summary").textContent =
    "给" +
    selected.recipient +
    " · 第 " +
    d.version +
    " 版 · " +
    (d.signed ? "已签署" : "待核对") +
    " · " +
    rows.filter((r) => r.hide && !r.covered).length +
    " 处遮盖";
  $("tip").textContent = visual
    ? "请检查文字边缘、头像、签名、印章和二维码。在原图拖框或按坐标补框。图片遮盖不可还原。"
    : "检查高亮内容、金额和日期。可选择原文或输入文字，一次补遮多处。星号不可还原。";
  if (visual && !f.text.trim())
    $("tip").textContent = "本页未识别到文字，请逐处检查画面。" + $("tip").textContent;
  $("unlocated").hidden = !d.unlocated?.length;
  $("professionals").hidden = d.professionalNames.every((name) => d.terms.includes(name));
  $("unlocated").textContent = d.unlocated?.length
    ? "本份材料未定位到以下指定内容，请检查是否有其他写法或识别遗漏。" + d.unlocated.join("、")
    : "";
  const a = $("original"),
    b = $("result"),
    visible = a.clientWidth ? a : b,
    top = visible.scrollTop,
    left = visible.scrollLeft;
  a.replaceChildren();
  b.replaceChildren();
  items();
  if (visual) {
    const bitmap = await createImageBitmap(f.blob);
    if (token !== phase) {
      bitmap.close();
      return;
    }
    for (const host of [a, b]) {
      const c = document.createElement("canvas");
      c.setAttribute("aria-label", host === a ? "原图与遮盖范围" : "实际像素副本");
      draw(c, bitmap, rows, host === b);
      host.append(c);
      if (host === a) drawBox(c);
    }
    bitmap.close();
    $("coordinates").disabled = false;
    $("checked").disabled = !!d.checked[activePage];
  } else {
    for (const part of ranges(f.text, rows)) {
      if (part.masked) {
        const mark = document.createElement("mark");
        mark.dataset.idx = part.id;
        mark.textContent = part.text;
        a.append(mark);
        const other = mark.cloneNode();
        other.textContent = part.masked;
        b.append(other);
      } else {
        a.append(part.text);
        b.append(part.text);
      }
    }
  }
  for (const host of [a, b]) {
    host.scrollTop = top;
    host.scrollLeft = left;
  }
  $("finish").disabled = !!d.signed || (visual && selected.frames.some((_, i) => !d.checked[i]));
  $("finish").dataset.reason = d.signed ? "已签署，请下载副本" : "请先确认每一页";
}
$("original").onmouseup = () => {
  const s = getSelection();
  if (s?.anchorNode && $("original").contains(s.anchorNode) && s.toString().trim())
    $("q").value = s.toString().trim();
};
$("finish").onclick = () => {
  const job = selected,
    d = draft(),
    visual = frame().blob;
  ask(
    "确认签署给" + job.recipient + "的副本？",
    job.file.name +
      "　·　第 " +
      d.version +
      " 版\n请确认遮盖完整、金额日期无误。" +
      (visual ? "将生成扁平的像素副本，原有文本层、批注及数字签名不会保留。" : "将生成不可逆的星号文本。") +
      "\n\n仅在本页签署核对记录，不会发送给任何人。下载后无法撤回。",
    "确认并复验",
    async () => {
      const progress = (text) => {
        job.status = text;
        if (job === selected) message(text, true);
        list();
      };
      job.signing = true;
      d.problem = "";
      $("review").inert = true;
      progress("正在复验，可切换其他材料。");
      try {
        d.signed = await approve(job, d, progress);
        await verified(job, d);
      } catch (e) {
        d.signed = null;
        d.problem = e.message || "复验未完成，请重新核对。";
      } finally {
        job.signing = false;
        list();
        if (job === selected) {
          $("review").inert = false;
          message(d.problem || "已签署，可下载副本。", !!d.problem);
          await render();
          if (d.signed && job === selected) $("download").focus();
        }
      }
    },
  );
};
async function take(copy) {
  const j = selected,
    d = draft(),
    signed = d.signed;
  try {
    const file = await verified(j, d);
    if (j !== selected || d !== draft() || signed !== d.signed) throw Error("材料发生变化，请重新核对。");
    if (copy) {
      if (file.type.startsWith("text/")) await navigator.clipboard.writeText(await file.text());
      else await navigator.clipboard.write([new ClipboardItem({ "image/png": file })]);
      message("已复制给" + j.recipient + "的副本。");
    } else {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(file);
      link.download =
        "脱敏副本-" +
        j.recipient +
        "-" +
        j.id.slice(0, 8) +
        "-V" +
        d.version +
        "." +
        (frame().size ? "pdf" : frame().blob ? "png" : "txt");
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      message("已交给浏览器下载，请查看下载记录。");
    }
  } catch (e) {
    message(copy ? "剪贴板不可用，请下载副本。" : "签署核对不一致，未下载。");
  }
}
$("download").onclick = () => take(false);
$("copy").onclick = () => take(true);
document.addEventListener("keydown", (e) => {
  if (
    e.isComposing ||
    e.target.closest("input,textarea,select,dialog") ||
    !selected?.frames ||
    selected.signing
  )
    return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    $(e.shiftKey ? "redo" : "undo").click();
  }
  if (frame().blob && e.key === "ArrowRight") $("next").click();
  if (frame().blob && e.key === "ArrowLeft") $("prev").click();
});
window.onbeforeunload = (e) => {
  if (jobs.length || $("source").value) {
    e.preventDefault();
    e.returnValue = true;
  }
};
