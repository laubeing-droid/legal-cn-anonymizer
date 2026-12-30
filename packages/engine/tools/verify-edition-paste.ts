// Synthetic clipboard event, no access to the machine clipboard.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { startStudio } from "../dist/review/studio.js";

const require = createRequire(resolve(process.env.LCA_BROWSER_DEPS ?? ".", "package.json"));
const browser = await require("playwright-core").chromium.launch({
  executablePath: process.env.LCA_CHROMIUM ?? "/usr/bin/chromium",
});
const page = await browser.newPage({
  viewport: { width: 390, height: 844 },
  colorScheme: "dark",
  locale: "zh-CN",
});
page.setDefaultTimeout(90000);
page.on("dialog", (dialog: any) => dialog.accept());
const root = mkdtempSync(join(tmpdir(), "lca-paste-"));
const studio = await startStudio(resolve("dist/cli/lca.js"), 0, root);
let stage = "open";
try {
  let external = 0;
  page.on("request", (r: any) => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).hostname !== "127.0.0.1") external++;
  });
  await page.goto(studio.url);
  await page.locator(".empty").waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.LCA_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.LCA_SCREENSHOTS, "narrow.png"), fullPage: true });
  await page.setViewportSize({ width: 1360, height: 850 });
  GlobalFonts.registerFromPath(
    resolve("../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf"),
    "Synthetic",
  );
  const img = createCanvas(1240, 480),
    ctx = img.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 1240, 480);
  ctx.fillStyle = "#000";
  ctx.font = "44px Synthetic";
  for (const [i, line] of ["合成材料  民事合同", "联系电话：13812345678", "请妥善保管此文件。"].entries())
    ctx.fillText(line, 100, 120 + 100 * i);
  const raw = await img.encode("png");
  stage = "clipboard";
  const intercepted = await page.evaluate((image: string) => {
    const t = new DataTransfer();
    t.setData("text/plain", "附件说明");
    t.items.add(
      new File([Uint8Array.from(atob(image), (s) => s.charCodeAt(0))], "image.png", { type: "image/png" }),
    );
    return !document.body.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: t, bubbles: true, cancelable: true }),
    );
  }, raw.toString("base64"));
  assert.ok(intercepted);
  stage = "visual";
  const row = page.locator(".row").filter({ hasText: "粘贴截图1.png" });
  const f = page.frameLocator("iframe");
  await f.locator("#confirm:enabled").waitFor();
  const boxes = await f.locator("#boxes button").count();
  assert.ok(boxes > 0);
  assert.equal(await page.locator(".row").count(), 1);
  assert.equal(await row.getByText("下载副本").count(), 0);
  await f.locator("#confirm").click();
  stage = "sign";
  const [response] = await Promise.all([
    page.waitForResponse((r: any) => r.url().endsWith("/api/apply")),
    f
      .locator("#apply")
      .click()
      .then(() => f.locator("#accept").click()),
  ]);
  assert.ok(response.ok());
  stage = "receiver";
  await row.getByText("下载副本").waitFor();
  async function download(label: string) {
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      row.getByText(label, { exact: true }).click(),
    ]);
    return readFileSync(await file.path());
  }
  const out = await download("下载副本");
  assert.ok((await download("取回原件")).equals(raw));
  const info = await sharp(out).metadata();
  assert.ok(info.format === "png" && info.width === 1240 && info.height === 480);
  async function pixels(data: Buffer) {
    return sharp(data).removeAlpha().raw().toBuffer();
  }
  const old = await pixels(raw),
    now = await pixels(out);
  let changed = 0;
  let samples = 0;
  for (let y = 0; y < 480; y++)
    for (let x = 0; x < 1240; x++) {
      const offset = 3 * (1240 * y + x);
      if (y < 145 || y >= 260) assert.equal(now[offset], old[offset]);
      if (y >= 178 && y < 219 && x >= 321 && x < 578) {
        if (old[offset]! > 200 && now[offset] === 0) changed++;
        if (old[offset]! < 64) {
          samples++;
          assert.equal(now[offset], 0);
        }
      }
    }
  assert.ok(changed > 3000 && samples > 500);
  assert.equal(external, 0);
  console.log(
    JSON.stringify({
      platform: process.platform,
      driver: "chromium",
      syntheticPaste: true,
      narrowWidth: 390,
      boxes,
      maskedNewPixelsInDigits: changed,
      digitInkSamples: samples,
      otherRowsEqual: true,
      sourceUnchanged: true,
      external,
    }),
  );
} catch {
  console.error("paste verification failed", stage);
  process.exitCode = 1;
} finally {
  await browser.close();
  studio.stop();
  await studio.closed;
  rmSync(root, { recursive: true, force: true });
}
