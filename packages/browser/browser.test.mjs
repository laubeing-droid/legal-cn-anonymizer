// Only synthetic fixtures. Exercise the packaged UI as a user, then inspect downloaded bytes.
import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const require = createRequire(resolve("../engine/package.json"));
const { GlobalFonts, createCanvas, loadImage } = require("@napi-rs/canvas");
const { PDFDocument } = require("@cantoo/pdf-lib");
const fontPath = resolve("../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf");
GlobalFonts.registerFromPath(fontPath, "Synthetic");
const cwd = resolve("dist");
const output = process.env.LCA_SCREENSHOTS;
if (output) mkdirSync(output, { recursive: true });
function record(name, data) {
  if (output) writeFileSync(resolve(output, name), data);
}
const server = createServer((req, res) => {
  const name = req.url.slice(1);
  if (req.method !== "GET" || !/^[\w-]+\.(html|css|js)$/.test(name)) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader(
    "Content-Type",
    name.endsWith(".css") ? "text/css" : name.endsWith(".html") ? "text/html" : "text/javascript",
  );
  res.end(readFileSync(resolve(cwd, name)));
});
const offline = process.env.LCA_BROWSER_FILE === "1";
if (!offline) await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const root = offline ? pathToFileURL(cwd + "/").href : "http://127.0.0.1:" + server.address().port + "/";
const browser = await chromium.launch({ executablePath: process.env.LCA_CHROMIUM || "/usr/bin/chromium" });
const p = await browser.newPage({ viewport: { width: 1366, height: 828 }, colorScheme: "light", offline });
const external = [],
  errors = [],
  metrics = { browser: browser.version(), offline };
p.setDefaultTimeout(40000);
p.on("request", (r) => {
  if (!r.url().startsWith(root) && !r.url().startsWith("blob:") && !r.url().startsWith("data:"))
    external.push(r.resourceType());
});
p.on("pageerror", (e) => {
  errors.push(e.name);
  console.error(e.message.slice(0, 120));
});
const shot = async (name) => {
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (output) {
    await p.evaluate(
      () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))),
    );
    await p.screenshot({ path: resolve(output, name + ".png"), fullPage: name !== "05-chat" });
  }
};
const click = (id) => p.locator("#" + id).click();
const command = async (title) => {
  await p.keyboard.press("Control+k");
  await p.getByRole("searchbox", { name: "查找命令" }).fill(title);
  await p.keyboard.press("Enter");
};
let start;
function measured(label) {
  metrics[label] = Math.round(performance.now() - start);
  console.log(label, metrics[label]);
}
async function ready(label) {
  await p.locator("#ready:visible,#retry:visible").first().waitFor({ timeout: 180000 });
  assert(!(await p.isVisible("#retry")), await p.textContent("#state"));
  await p.locator("#original:not(:empty)").waitFor();
  measured(label);
}
async function save(name) {
  start = performance.now();
  await click("finish");
  await click("accept");
  if (name === "chat.png") {
    await p.getByRole("button", { name: /粘贴文字 1/ }).click();
    assert(await p.isVisible("#download"));
    await p.getByRole("button", { name: /长聊天截图/ }).click();
  }
  await p.waitForFunction(() => !document.querySelector("#review").inert, undefined, { timeout: 180000 });
  assert(await p.isVisible("#download"), await p.textContent("#notice"));
  const [dl] = await Promise.all([p.waitForEvent("download"), click("download")]);
  assert.match(dl.suggestedFilename(), /^脱敏副本-(同事|AI|对方)-[0-9a-f]{8}-V\d+\./);
  const bytes = readFileSync(await dl.path());
  record(name, bytes);
  measured(name + "Ms");
  return bytes;
}
function sampleImage() {
  const c = createCanvas(700, 2490),
    ctx = c.getContext("2d");
  ctx.fillStyle = "#F5F5F5";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.font = "31px Synthetic";
  for (const [i, s] of [
    "付款安排已收到。",
    "合同约定支付 8000 元。",
    "请先核对附件。",
    "联系电话 13812345678",
    "周三可以吗？",
    "可以，请准备原件。",
    "还有一份补充协议。",
    "要核对第二页的签字。",
    "收到。",
    "请保留付款回单。",
    "下次一起带过来。",
    "好的。",
  ].entries()) {
    const y = 16 + 205 * i,
      x = i % 2 ? 136 : 32;
    ctx.fillStyle = i % 2 ? "#c7edcb" : "#ffffff";
    ctx.fillRect(x, y, 530, 100);
    ctx.fillStyle = "#1b1b1b";
    ctx.fillText(s, x + 18, y + 62);
  }
  return c.toBuffer("image/png");
}
async function transfer(event, files) {
  const data = await p.evaluateHandle(
    (rows) => {
      const value = new DataTransfer();
      for (const [name, type, b64] of rows)
        value.items.add(new File([Uint8Array.from(atob(b64), (v) => v.charCodeAt(0))], name, { type }));
      return value;
    },
    files.map(([name, type, buf]) => [name, type, buf.toString("base64")]),
  );
  await p.evaluate(
    ([type, d]) =>
      document.body.dispatchEvent(
        type === "paste"
          ? new ClipboardEvent(type, { clipboardData: d, bubbles: true, cancelable: true })
          : new DragEvent(type, { dataTransfer: d, bubbles: true, cancelable: true }),
      ),
    [event, data],
  );
  await data.dispose();
}
try {
  start = performance.now();
  await p.goto(root + "index.html");
  await p.getByRole("button", { name: "选择文件" }).waitFor();
  measured("openMs");
  await shot("01-home");
  await p.setViewportSize({ width: 375, height: 760 });
  await shot("02-small");
  await p.setViewportSize({ width: 1366, height: 828 });
  await command("切换深色");
  await shot("03-dark");
  await command("切换浅色");
  const text =
    "合同履行记录\n原告张三，联系电话 13812345678。\n约定于2026年4月10日支付8000元。\n货品标记：白 芍乙。\n另页标记：白\n芍乙。";
  await p.evaluate((text) => {
    const d = new DataTransfer();
    d.setData("text/plain", text);
    document.body.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }),
    );
  }, text);
  assert.equal(await p.inputValue("#source"), text);
  start = performance.now();
  await command("开始识别");
  await ready("coldTextMs");
  assert(!/13812345678|张三/.test(await p.textContent("#result")));
  await p.fill("#q", "白芍乙");
  await click("mark");
  assert(!/芍乙/.test(await p.textContent("#result")));
  await p.keyboard.press("Control+z");
  assert.match(await p.textContent("#result"), /芍乙/);
  await p.keyboard.press("Control+Shift+z");
  assert.doesNotMatch(await p.textContent("#result"), /芍乙/);
  await p.selectOption("#audience", "同事");
  const feedback = await p.locator("#notice").boundingBox();
  assert(feedback && feedback.y + feedback.height <= (await p.locator("#compare").boundingBox()).y);
  await shot("04-review");
  const tree = await p.locator("body").ariaSnapshot();
  assert.match(tree, /button "核对并签署"/);
  assert.match(tree, /searchbox "查找并补遮"/);
  record("text.aria.txt", tree);
  const sent = (await save("synthetic.txt")).toString();
  assert.match(sent, /2026年4月10日支付8000元/);
  assert.doesNotMatch(sent, /13812345678|张三|芍乙/);
  await click("copy");
  if (!offline) await p.getByRole("status").filter({ hasText: "已复制给同事" }).waitFor();
  await p.selectOption("#audience", "AI");
  assert(!(await p.isVisible("#download")));
  await p.selectOption("#audience", "同事");
  assert(await p.isVisible("#download"));
  await click("create");
  await p.fill("#source", text);
  start = performance.now();
  await click("start");
  await ready("warmTextMs");
  assert.equal(await p.textContent("#original"), text);
  assert.match(await p.textContent("#result"), /芍乙/);
  assert(!(await p.isVisible("#download")));
  await click("create");
  const png = sampleImage();
  await p.fill("#terms", "13812345678\n另件用名");
  start = performance.now();
  await transfer("paste", [["长聊天截图.png", "image/png", png]]);
  await ready("chatImageMs");
  assert.match(await p.innerText("#unlocated"), /另件用名/);
  assert.doesNotMatch(await p.innerText("#unlocated"), /13812345678/);
  await p.locator(".entry button").first().click();
  await p.mouse.move(0, 0);
  await p.waitForFunction(
    () => ["original", "result"].every((id) => document.getElementById(id).scrollTop > 300),
    undefined,
    { timeout: 3000 },
  );
  await p.evaluate(() => window.scrollTo(0, 0));
  await shot("05-chat");
  assert((await p.locator(".entry").count()) > 0);
  await p.locator("#original").evaluate((e) => (e.scrollTop = 0));
  await p.locator("#original").scrollIntoViewIfNeeded();
  const c = await p.locator("#original canvas").boundingBox();
  await p.mouse.move(c.x + 5, c.y + 10);
  await p.mouse.down();
  await p.mouse.move(c.x + 45, c.y + 46);
  await p.mouse.up();
  await click("undo");
  await click("redo");
  await click("checked");
  const img = await loadImage(await save("chat.png"));
  assert.equal(img.height, 2490);
  const ctx = createCanvas(img.width, img.height).getContext("2d");
  ctx.drawImage(img, 0, 0);
  const phone = ctx.getImageData(320, 672, 140, 18).data;
  assert(
    phone.every((v, i) => v === (i % 4 === 3 ? 255 : 0)),
    "phone pixels",
  );

  const pdf = await PDFDocument.create();
  pdf.registerFontkit(require("@cantoo/fontkit"));
  const font = await pdf.embedFont(readFileSync(fontPath), { subset: true });
  for (let i = 0; i < 2; i++) {
    const page = pdf.addPage([560, 280]);
    page.drawText("合同 第 " + (i + 1) + " 页", { x: 24, y: 230, size: 22, font });
    page.drawText("联系电话 13812345678", { x: 24, y: 170, size: 22, font });
    page.drawText("约定支付 8000 元", { x: 24, y: 90, size: 22, font });
  }
  pdf.setTitle("13812345678");
  const scan = await pdf.embedPng(png);
  pdf.addPage([350, 1245]).drawImage(scan, { x: 0, y: 0, width: 350, height: 1245 });
  await click("create");
  start = performance.now();
  await transfer("drop", [
    ["损坏.jpg", "image/jpeg", Buffer.of(0)],
    ["合同和扫描件.pdf", "application/pdf", Buffer.from(await pdf.save())],
    ["补充.txt", "text/plain", Buffer.from(text)],
  ]);
  await p.locator("#retry").waitFor();
  await click("retry");
  await p.getByRole("button", { name: /合同和扫描件/ }).click();
  await ready("contractMs");
  assert(!(await p.isVisible("#unlocated")));
  await shot("06-contract");
  for (let i = 1; i <= 3; i++) {
    await p.locator("#checked:enabled").waitFor();
    assert.match(await p.textContent("#pageNo"), new RegExp("第 " + i + " / 3"));
    assert((await p.locator(".entry").count()) > 0);
    await click("checked");
  }
  const copy = await PDFDocument.load(await save("contract.pdf"));
  assert.equal(copy.getPageCount(), 3);
  assert(!copy.getTitle());
  for (const page of copy.getPages()) {
    assert(!page.node.Annots()?.size());
    assert(!page.node.Resources().lookup(require("@cantoo/pdf-lib").PDFName.of("Font"))?.keys().length);
  }
  await p.getByRole("button", { name: /补充.txt/ }).click();
  await p.locator("#finish:enabled").waitFor();
  await click("remove");
  await click("cancel");
  assert.match(await p.textContent("#title"), /补充/);
  await click("remove");
  await click("accept");
  assert.doesNotMatch(await p.textContent("#jobs"), /补充/);
  // A long document must navigate to the visible text, including a
  // field kept by the reviewer. The original pane is hidden in this view.
  await click("create");
  await p.fill("#source", "履行记录\n".repeat(32) + "联系电话 13812345678。");
  await click("start");
  await ready("longTextMs");
  await click("view");
  const position = p.locator(".entry button").filter({ hasText: "13812345678" }).first();
  await position.click();
  const visibleOffset = () => p.locator("#result").evaluate((el) => el.scrollTop);
  assert((await visibleOffset()) > 0);
  await p.locator(".entry").filter({hasText: "13812345678"}).getByRole("button",{name:/保留此处/}).click();
  await click("accept");
  assert((await visibleOffset()) > 0);
  await p.locator("#result").evaluate((el) => (el.scrollTop = 0));
  await position.click();
  assert((await visibleOffset()) > 0);
  await click("view");
  assert((await p.locator("#original").evaluate((el) => el.scrollTop)) > 0);
  assert.match(await p.textContent("#result"), /13812345678/);
  await p.selectOption("#audience", "同事");
  assert.doesNotMatch(await p.textContent("#result"), /13812345678/);
  assert(await p.isHidden("#download"));
  await p.selectOption("#audience", "AI");
  assert.match(await p.textContent("#result"), /13812345678/);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  metrics.outsideRequests = external.length;
  record("browser.json", JSON.stringify(metrics, null, 2) + "\n");
  console.log(metrics);
  if (process.env.GITHUB_ACTIONS) console.log("::notice title=Local browser::" + JSON.stringify(metrics));
} catch (e) {
  const status = await p
    .evaluate(() =>
      ["state", "notice"].map((id) => document.getElementById(id)?.textContent?.slice(0, 70)).join(" "),
    )
    .catch(() => "navigation");
  console.error("state", status);
  if (process.env.GITHUB_ACTIONS)
    console.log(
      "::error title=Browser test::" +
        [
          Object.keys(metrics).at(-1),
          e.name,
          String(e.stack).match(/browser[.]test[.]mjs:\d+/)?.[0],
          status,
        ].join(" "),
    );
  if (output) await p.screenshot({ path: resolve(output, "failure.png"), fullPage: true });
  throw e;
} finally {
  await browser.close();
  server.close();
}
