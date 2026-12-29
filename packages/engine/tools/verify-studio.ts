// End-to-end, synthetic documents only. The optional driver belongs to the
// acceptance environment and is not part of the offline application.
import { createRequire } from "node:module";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { buildDoc97Sample, buildXls97Sample } from "./legacy-samples.ts";
import { parseCfb, rootStream } from "../src/writeback/cfb.ts";
import { parseClx, parseFib, extractDocText } from "../src/writeback/word97.ts";
import { extractCellText } from "../src/writeback/xls97.ts";
import { PDFDocument } from "@cantoo/pdf-lib";
import fontkit from "@cantoo/fontkit";
import { GlobalFonts, createCanvas } from "@napi-rs/canvas";
import sharp from "sharp";
import { openPdf } from "../src/writeback/pdf-read.ts";

const driver = createRequire(resolve(process.env.LCA_BROWSER_DEPS ?? ".", "package.json"));
const { chromium } = driver("playwright-core");
const root = mkdtempSync(join(tmpdir(), "studio-acceptance-"));
const shots = process.env.LCA_SCREENSHOTS;
const cli = resolve(process.env.LCA_TEST_CLI ?? "dist/cli/lca.js");
const phone = "13812345678",
  amount = "32000",
  date = "2025年3月15日";
const text =
  "民事起诉状\n\n原告：张三。\n被告：李四。\n\n诉讼请求\n请判令被告支付原告货款人民币 " +
  amount +
  " 元。\n\n事实与理由\n双方于" +
  date +
  "签订书面合同。原告履行了交付义务，现诉请法院依法判决。\n\n此致\n人民法院";
const facts = "应付金额 " + amount + " 元，合同签订日" + date + "。";
const body = "联系电话：" + phone + "。" + facts;
const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
async function office() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="' +
      mime +
      '"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
      body +
      "</w:t></w:r></w:p></w:body></w:document>",
  );
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("合同");
  sheet.addRow(["联系电话", "金额", "签订日期"]);
  for (let i = 0; i < 65; i++) sheet.addRow([phone, Number(amount), date]);
  return new Map([
    ["合成合同.docx", await zip.generateAsync({ type: "nodebuffer" })],
    ["合成清单.xlsx", Buffer.from(await book.xlsx.writeBuffer())],
    ["合成说明.md", Buffer.from("## 合同\n\n" + body)],
    ["合成旧文书.doc", Buffer.from(buildDoc97Sample({ paragraphs: [body], padWordDoc: true }))],
    [
      "合成旧表格.xls",
      Buffer.from(
        buildXls97Sample([{ name: "合同", cells: [{ row: 0, col: 0, kind: "labelsst", value: body }] }]),
      ),
    ],
  ]);
}
const browser = await chromium.launch({ executablePath: process.env.LCA_CHROMIUM ?? "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, locale: "zh-CN" });
page.setDefaultTimeout(90000);
const errors: string[] = [];
page.on("pageerror", (e: Error) => errors.push(e.name));
page.on("dialog", (d: any) => d.accept());
const snap = async (name: string) => {
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, name + ".png") });
  }
};
const start = Date.now();
function launch() {
  return spawn(process.execPath, [cli, "studio"], {
    env: { ...process.env, LCA_NO_BROWSER: "1", LCA_VAULT_ROOT: join(root, "vault") },
  });
}
let child = launch();
async function open() {
  const [chunk] = await Promise.race([once(child.stdout, "data"), once(child, "exit")]);
  const url = String(chunk).trim().split(" ").pop()!;
  assert.ok(url.startsWith("http://127.0.0.1:"));
  assert.equal((await fetch(url + "", { method: "POST" })).status, 403);
  await page.goto(url);
}
async function download(row: any, label: string) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    row.getByText(label, { exact: true }).click(),
  ]);
  return readFileSync(await file.path());
}
const f = page.frameLocator("iframe");
async function review(row: any) {
  for (let i = 0; i < 30; i++) {
    if (await f.locator('[data-act="sign"]').isEnabled()) break;
    const wait = page.waitForResponse((r: any) => r.url().endsWith("/api/decision"));
    const [decision] = await Promise.all([wait, f.locator('[data-act="confirm"]').click({ timeout: 10000 })]);
    assert.ok(decision.ok());
    await f
      .locator('[data-act="confirm"]:not([disabled])')
      .or(f.locator('[data-act="sign"]:enabled'))
      .first()
      .waitFor();
  }
  await f.locator('[data-act="sign"]').click({ timeout: 4000 });
  const wait = page.waitForResponse((r: any) => r.url().endsWith("/api/apply"));
  await f.locator('[data-act="doExport"]').click();
  const response = await wait;
  if (!response.ok()) throw new Error("review gate " + (await response.json()).error);
  await row.getByText("下载副本").waitFor();
}
async function visual() {
  const file = resolve(import.meta.dirname, "../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf");
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(readFileSync(file), { subset: true });
  const pdfPage = pdf.addPage([620, 240]);
  GlobalFonts.registerFromPath(file, "Synthetic");
  const img = createCanvas(1240, 480),
    ctx = img.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 1240, 480);
  ctx.fillStyle = "#000";
  ctx.font = "44px Synthetic";
  const lines = ["合成材料  民事合同", "联系电话：" + phone, "请妥善保管此文件。"];
  for (const [i, line] of lines.entries()) {
    ctx.fillText(line, 100, 120 + 100 * i);
    pdfPage.drawText(line, { x: 50, y: 180 - 50 * i, size: 22, font });
  }
  const fixtures: [string, Buffer][] = [
    ["合成照片.jpg", await img.encode("jpeg", 96)],
    ["合成文本.pdf", Buffer.from(await pdf.save())],
  ];
  for (const [name, bytes] of fixtures) {
    const isPdf = name.endsWith(".pdf");
    console.log("checking visual", isPdf ? "pdf" : "jpg");
    if (isPdf) {
      const source = await openPdf(bytes);
      try {
        assert.ok(source.joinedText.includes(phone));
      } finally {
        await source.destroy();
      }
    }
    const path = join(root, name);
    writeFileSync(path, bytes);
    await page.locator("#picker").setInputFiles(path);
    const row = page.locator(".row").filter({ hasText: name });
    await f.locator("#candidate").waitFor();
    await f.locator("#confirm:enabled").waitFor();
    assert.ok((await f.locator("#boxes button").count()) > 0);
    assert.equal(await row.getByText("下载副本").count(), 0);
    await snap(isPdf ? "text-pdf" : "jpg");
    await f.locator("#confirm").click();
    const [response] = await Promise.all([
      page.waitForResponse((r: any) => r.url().endsWith("/api/apply")),
      f.locator("#apply").click().then(() => f.locator("#accept").click()),
    ]);
    if (!response.ok()) throw Error("visual_" + (await response.json()).error);
    await row.getByText("下载副本").waitFor();
    const out = await download(row, "下载副本");
    assert.ok(bytes.equals(readFileSync(path)) && bytes.equals(await download(row, "取回原件")));
    if (isPdf) {
      const doc = await openPdf(out);
      try {
        assert.ok(doc.pageCount === 1 && !doc.joinedText.includes(phone));
      } finally {
        await doc.destroy();
      }
    } else {
      const { data, info } = await sharp(out).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.ok((await sharp(out).metadata()).format === "png" && info.width === 1240 && info.height === 480);
      const changed = await sharp(bytes).removeAlpha().raw().toBuffer();
      let blackened = 0;
      for (let i = 0; i < data.length; i += 3) if (data[i] === 0 && changed[i]! > 200) blackened++;
      assert.ok(blackened > 3000);
    }
    console.log("visual signed download verified");
  }
}
try {
  await open();
  await page.locator(".empty").waitFor();
  await snap("studio");
  console.log("first view ms", Date.now() - start);
  await page.click("#paste");
  await page.fill("#text", text);
  await page.click("#submit");
  await f.locator("#srcDoc").waitFor();
  // Returning to the same document immediately used to leave a blank
  // review frame even though the job was still marked ready.
  await page.evaluate(() => {
    document.getElementById("back")!.click();
    document.querySelector<HTMLButtonElement>('#jobs button[data-op="开始核对"]')!.click();
  });
  await f.locator("#srcDoc").waitFor();
  assert.equal(await f.locator("#srcDoc").textContent(), text);
  await snap("review");
  await page.setViewportSize({ width: 390, height: 844 });
  await snap("mobile-review");
  assert(!(await page.locator("#notice").isVisible()), "import progress must not cover the review controls");
  for (const pane of ["outBody", "images-panel-wrap", "srcBody"]) {
    await f.locator('[data-jump="' + pane + '"]').click();
    const visible = await f
      .locator("#" + pane)
      .evaluate((el: HTMLElement) => el.getBoundingClientRect().top < innerHeight - 55);
    assert.ok(visible);
  }
  await f.locator('[data-jump="appHead"]').click();
  await page.setViewportSize({ width: 1360, height: 850 });
  const row = page.locator(".row").filter({ hasText: "粘贴文书.txt" });
  assert.equal(await row.getByText("下载副本").count(), 0);
  const originalPreview = await f.locator("#outDoc").textContent();
  await f.locator('[data-action="fullMask"]').click();
  await f.locator('[data-act="undo"]:enabled').click();
  await f.locator('[data-act="redo"]:enabled').waitFor();
  assert.ok((await f.locator("#outDoc").textContent()) === originalPreview);
  await f.locator("#q").fill("被告");
  await f.getByText("在原件中查找下一处").click();
  await f.locator("#q").fill("");
  await f.locator("#srcDoc [data-i]").first().click();
  await review(row);
  await snap("signed");
  const output = (await download(row, "下载副本")).toString();
  assert.ok(
    !output.includes("张三") && !output.includes("李四") && output.includes(amount) && output.includes(date),
  );
  await page.click("text=还原代号");
  await page.fill("#text", output);
  await page.click("#submit");
  await page.locator("#text[readonly]").waitFor();
  assert.ok((await page.inputValue("#text")) === text);
  await page.click("#dismiss");
  assert.ok((await download(row, "取回原件")).toString() === text);
  console.log("text, undo, signature, download, restore OK");
  const samples = await office();
  const files = [...samples].map(([name, bytes]) => {
    const path = join(root, name);
    writeFileSync(path, bytes);
    return path;
  });
  await page.locator("#picker").setInputFiles(files);
  for (const [name, bytes] of samples) {
    console.log("checking", name.split(".").pop());
    const item = page.locator(".row").filter({ hasText: name });
    await item.locator(".review, .failed, .invalid").waitFor({ state: "attached" });
    assert.equal(await item.locator(".failed,.invalid").count(), 0);
    if (!(await page.locator("#workspace").isVisible())) await item.getByText("开始核对").click();
    await f.locator("#srcDoc").waitFor();
    if (name.endsWith(".xlsx")) {
      await f.getByText("下段", { exact: true }).click();
      await f.getByText("上段", { exact: true }).click();
      await snap("sheet");
    }
    await review(item);
    const out = await download(item, "下载副本");
    assert.ok(bytes.equals(readFileSync(join(root, name))) && bytes.equals(await download(item, "取回原件")));
    if (name.endsWith(".xlsx")) {
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(out);
      const sheet = book.getWorksheet("合同")!;
      assert.equal(sheet.rowCount, 66);
      for (let r = 2; r <= 66; r++) {
        const row = sheet.getRow(r);
        assert.ok(!row.getCell(1).text.includes(phone) && row.getCell(1).text.length > 0);
        assert.ok(row.getCell(2).value === Number(amount) && row.getCell(3).text === date);
      }
    } else {
      let content: string;
      if (name.endsWith(".md")) content = out.toString();
      else if (name.endsWith(".docx"))
        content = await (await JSZip.loadAsync(out)).file("word/document.xml")!.async("string");
      else {
        const { root } = parseCfb(out);
        if (name.endsWith(".doc")) {
          const word = rootStream(root, "WordDocument")!,
            table = rootStream(root, "1Table", "0Table")!;
          const fib = parseFib(word, table.length);
          content = extractDocText(word, parseClx(table, fib.fcClx, fib.lcbClx), fib.lw[3]!).text;
        } else content = extractCellText(rootStream(root, "Workbook")!);
      }
      assert.ok(!content.includes(phone) && content.includes(amount) && content.includes(date));
    }
    console.log("native verification OK");
  }
  await visual();
  // Exercise a real paused edition through the already-planned cold restart.
  const noteName = "合成补标.md", term = "橙色备忘录";
  const original = Buffer.from(("另附《" + term + "》。").repeat(3) + body);
  const note = page.locator(".row").filter({hasText:noteName});
  await page.locator("#picker").setInputFiles({name:noteName,mimeType:"text/markdown",buffer:original});
  await f.locator("#q").fill(term);
  await f.locator('[data-act="markSearch"]').click();
  await f.locator('[data-pact="fullMask"]').click();
  const bulk = f.locator('[data-act="patchAll"]');
  assert.match(await bulk.innerText(), /3 处/);
  assert.ok(await f.locator(".patch").evaluate((el:HTMLElement)=>el.scrollWidth<=el.clientWidth));
  await bulk.click();
  await f.getByText("已在本机暂存 3 处补遮", {exact:false}).first().waitFor();
  await page.locator("#back").click();
  await note.getByText("暂停",{exact:true}).click();
  await page.locator(".paused").first().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#notice").waitFor({ state: "hidden" });
  await snap("mobile");
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  const exited = once(child, "exit");
  await page.click("#exit");
  await exited;
  child = launch();
  await open();
  await row.getByText("下载副本").waitFor();
  assert.ok((await download(row, "下载副本")).toString() === output);
  await page.setViewportSize({width:1180,height:748});
  await note.getByText("恢复补遮并核对").click();
  await f.getByText("已恢复 3 处补遮",{exact:false}).first().waitFor();
  assert.ok(!await f.locator('[data-act="sign"]').isEnabled());
  await review(note);
  const received = (await download(note, "下载副本")).toString();
  assert.ok(!received.includes(term) && !received.includes(phone) && received.includes(facts));
  assert.ok((await download(note,"取回原件")).equals(original));
  console.log("bulk patch, pause, restart, review and reread OK");
  const dir = join(root, "vault", "review", "studio");
  const id = readdirSync(dir).find(
    (id) => JSON.parse(readFileSync(join(dir, id, "item.json"), "utf8")).ext === ".txt",
  )!;
  const table = join(root, "vault", "matters", id, "code-table.json");
  const altered = JSON.parse(readFileSync(table, "utf8"));
  altered.entries[0].surface = "另一人";
  writeFileSync(table, JSON.stringify(altered));
  await row.getByText("还原代号").click();
  await page.fill("#text", output);
  const denied = page.waitForResponse((r: any) => r.url().endsWith("/restore/" + id));
  await page.click("#submit");
  assert.equal((await denied).status(), 412);
  assert.ok((await page.inputValue("#text")) === output);
  await page.click("#dismiss");
  console.log("altered ledger rejected");
  writeFileSync(join(dir, id, "result.txt"), output + "!");
  const blocked = page.waitForResponse((r: any) => r.url().endsWith("/download/" + id));
  await row.getByText("下载副本").click();
  assert.equal((await blocked).status(), 409);
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(["合成材料"], "拖入文件.txt"));
    return d;
  });
  await page.dispatchEvent("#drop", "drop", { dataTransfer: dt });
  await page.locator(".row").filter({ hasText: "拖入文件.txt" }).getByText("暂停").click();
  await row.getByText("校验失败").waitFor();
  assert.equal(errors.length, 0);
  console.log("restart, history and signed download OK");
} catch (e) {
  await snap("studio-error");
  const site = String((e as Error).stack).match(/verify-studio\.ts:\d+:\d+/)?.[0] ?? "startup";
  const kind = (e as Error).name.replace(/[^a-zA-Z_]/g, "");
  console.error("Browser check failed",kind,site);
  if (process.env.GITHUB_ACTIONS) console.log("::error title=Studio::"+kind+" "+site);
  process.exitCode = 1;
} finally {
  child.kill();
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
