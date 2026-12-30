// One sequential queue per tab. Models never leave this computer.
let worker,
  workerURL,
  loaded = new Set(),
  timer,
  active;
export function release() {
  worker?.terminate();
  worker = null;
  if (workerURL) URL.revokeObjectURL(workerURL);
  workerURL = null;
  loaded.clear();
  clearTimeout(timer);
  active?.reject(Error("本次识别已取消"));
  active = null;
}
async function call(data, transfer, onprogress) {
  if (!worker) {
    workerURL = URL.createObjectURL(new Blob([window.lcaWorker], { type: "text/javascript" }));
    // Local files have opaque origins. A module worker would require CORS.
    worker = new Worker(workerURL);
  }
  const result = await new Promise((resolve, reject) => {
    active = { reject };
    worker.onmessage = ({ data }) =>
      data.message ? onprogress(data.message) : data.ok ? resolve(data.result) : reject(Error(data.error));
    worker.onerror = () => reject(Error("识别组件未启动，请完整解压并用新版 Chrome 或 Edge 打开。"));
    worker.postMessage(data, transfer);
  }).finally(() => (active = null));
  return result;
}
async function load(name, onprogress) {
  if (loaded.has(name)) return;
  const bytes = new Uint8Array(window.lcaSizes[name]);
  let offset = 0;
  window.lcaPart = (chunk) => {
    if (bytes.setFromBase64) {
      offset += bytes.subarray(offset).setFromBase64(chunk).written;
      return;
    }
    const binary = atob(chunk);
    for (let i = 0; i < binary.length; i++) bytes[offset++] = binary.charCodeAt(i);
  };
  try {
    for (let part = 0; offset < bytes.length; part++) {
      const before = offset;
      onprogress(
        (name === "ner"
          ? "载入本地中文识别模型 "
          : name === "wasm"
            ? "启动离线识别 "
            : "载入图片识别组件 ") +
          Math.floor((100 * offset) / bytes.length) +
          "%",
      );
      const script = document.createElement("script");
      script.src = name + "-" + part + ".js";
      try {
        await new Promise((ok, no) => {
          script.onload = ok;
          script.onerror = () => no(Error("缺少离线资源，请重新完整解压。"));
          document.head.append(script);
        });
      } finally {
        script.remove();
      }
      if (before === offset) throw Error("离线资源损坏，请完整解压。");
    }
  } finally {
    delete window.lcaPart;
  }
  await call({ name, bytes }, [bytes.buffer], onprogress);
  loaded.add(name);
}
// Limit model calls to one at a time. A signed export may use the next
// available slot between pages of a batch, without blocking the workbench.
let pending = Promise.resolve();
export function recognize(data, onprogress) {
  const result = pending.then(() => run(data, onprogress));
  pending = result.catch(() => {});
  return result;
}
async function run(data, onprogress) {
  clearTimeout(timer);
  try {
    for (const name of [
      "wasm",
      ...(data.onlyOCR ? [] : ["ner"]),
      ...(data.image ? ["qr", "det", "cls", "rec"] : []),
    ])
      await load(name, onprogress);
    return await call(data, data.image ? [data.image] : [], onprogress);
  } catch (error) {
    release();
    throw error;
  } finally {
    timer = setTimeout(release, 120000);
  }
}
