// Synthetic, end-to-end local Studio and migration trial. Driver is external
// to the product bundle. Never export vault files or material-derived values.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { startStudio } from "../dist/review/studio.js";
import { followup } from "./trial-outbound.ts";

const root = mkdtempSync(join(tmpdir(), "lca-editions-"));
const cli = resolve("dist/cli/lca.js");
const one = join(root, "old"),
  two = join(root, "new");
const password = randomBytes(20).toString("hex");
const fixture =
  "货款确认函\n原告：周庆安。\n被告：苏明。\n交付地点见附件。\n维度\n智能应在2025年3月15日支付32000元。";
const require = createRequire(resolve(process.env.LCA_BROWSER_DEPS ?? ".", "package.json"));
const browser = await require("playwright-core").chromium.launch({
  executablePath: process.env.LCA_CHROMIUM ?? "/usr/bin/chromium",
});
const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, locale: "zh-CN" });
const errors: string[] = [],
  requests: string[] = [];
page.on("pageerror", (err: Error) => errors.push(err.name));
page.on("dialog", (d: any) => d.accept());
page.on("request", (r: any) => {
  if (/^https?:/.test(r.url()) && new URL(r.url()).hostname !== "127.0.0.1") requests.push(r.resourceType());
});
page.setDefaultTimeout(45000);
const shots = process.env.LCA_SCREENSHOTS;
async function shot(name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, name + ".png"), fullPage: true });
}
let app = await startStudio(cli, 0, one);
let stage = "opening";
const stats: Record<string, unknown> = {};
const f = page.frameLocator("iframe");
function row(who: string, index = 0) {
  return page
    .locator(".row")
    .filter({ hasText: "给 " + who })
    .nth(index);
}
async function sign(who: string, edit = false) {
  const start = performance.now();
  stage = "open review";
  await f.locator("#srcDoc").waitFor();
  if (edit) {
    await f.locator('[data-action="fullMask"]').click();
    await f.locator('[data-act="undo"]:enabled').waitFor();
  }
  stage = "confirm";
  let count = 0;
  while (!(await f.locator('[data-act="sign"]').isEnabled()) && count++ < 20) {
    const [response] = await Promise.all([
      page.waitForResponse((r: any) => r.url().endsWith("/api/decision")),
      f.locator('[data-act="confirm"]').click(),
    ]);
    assert.ok(response.ok());
    await f.locator('[data-act="confirm"]:enabled,[data-act="sign"]:enabled').first().waitFor();
  }
  stage = "apply";
  await f.locator('[data-act="sign"]').click();
  const [response] = await Promise.all([
    page.waitForResponse((r: any) => r.url().endsWith("/api/apply")),
    f.locator('[data-act="doExport"]').click(),
  ]);
  assert.ok(response.ok());
  stage = "download";
  await row(who).getByText("下载副本").waitFor();
  stats[who + Object.keys(stats).length] = {
    decisions: count,
    elapsedMs: Math.round(performance.now() - start),
  };
}
async function get(row: any, label: string) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    row.getByText(label, { exact: true }).click(),
  ]);
  return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
}
async function signedText(who: string) {
  const { name, bytes } = await get(row(who), "下载副本");
  const data = bytes.toString();
  assert.ok(name.includes(who) && !name.includes("粘贴文书"));
  assert.ok(
    !data.includes("周庆安") && !data.includes("苏明") && !data.replace(/\s/g, "").includes("维度智能"),
  );
  assert.ok(data.includes("32000元") && data.includes("2025年3月15日"));
  return data;
}
// Use the browser's actual accessibility API. Playwright's DOM snapshot
// serializes input.value even on masked password fields. Never save that.
const access = await page.context().newCDPSession(page);
const accessible = async () => JSON.stringify(await access.send("Accessibility.getFullAXTree"));
async function stop() {
  app.stop();
  await app.closed;
}
async function reboot(path: string) {
  await stop();
  app = await startStudio(cli, 0, path);
  await page.goto(app.url);
}
try {
  await page.goto(app.url);
  await page.locator(".empty").waitFor();
  const tree = await accessible();
  assert.ok(
    tree.includes("选择文件") &&
      tree.includes("指定必遮内容") &&
      tree.includes("同事") &&
      tree.includes("从备份恢复"),
  );
  await shot("welcome");
  await page.locator("#terms").fill("维度智能");
  await page.keyboard.press("Control+k");
  await page.locator("#commands input").fill("粘贴文字");
  await page.keyboard.press("Enter");
  await page.locator("#text").fill(fixture);
  await page.locator("#text").press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await sign("AI");
  const first = await signedText("AI");
  const mustBeRevoked = await followup(one,fixture,first);
  assert.ok((await get(row("AI"), "取回原件")).bytes.equals(Buffer.from(fixture)));
  stage = "restore own";
  await row("AI").getByText("还原代号").click();
  assert.ok((await page.inputValue("#text")) === first);
  await page.click("#submit");
  await page.locator("#text[readonly]").waitFor();
  assert.ok((await page.inputValue("#text")) === fixture);
  await page.click("#dismiss");
  stage = "restore rewritten";
  await row("AI").getByText("还原代号").click();
  const changed = first + "追加内容 <不存在A>。";
  await page.fill("#text", changed);
  await page.click("#submit");
  await page.locator("#picks input").first().waitFor();
  assert.equal(await page.locator("#picks :checked").count(), 0);
  await page.locator("#picks input").first().check();
  await page.click("#submit");
  await page.locator("#text[readonly]").waitFor();
  const restored = await page.inputValue("#text");
  assert.ok(restored.includes("周庆安") && !restored.includes("苏明") && restored.includes("<不存在A>"));
  await page.click("#dismiss");
  for (const [who, prior] of [
    ["同事", "AI"],
    ["对方", "同事"],
  ]) {
    stage = "make edition";
    await row(prior).getByText("另做一份").click();
    await page.selectOption("#who", who);
    if (who === "对方") {
      await page.check("#confirmPrior");
      await page.fill("#required", "维度智能\n另一个名称");
      assert.ok(await page.locator("#confirmPrior").isDisabled());
      await page.fill("#required", "维度智能");
      await page.check("#confirmPrior");
    }
    await page.click("#newEdition");
    await sign(who, who === "同事");
    await signedText(who);
  }
  stage = "editions";
  await page.locator("#notice").waitFor({ state: "hidden" });
  await shot("recipients");
  const oldRecords = readdirSync(join(one, "review", "studio")).map((id) =>
    JSON.parse(readFileSync(join(one, "review", "studio", id, "item.json"), "utf8")),
  );
  assert.equal(new Set(oldRecords.map((r) => r.sourceId)).size, 1);
  assert.equal(new Set(oldRecords.map((r) => r.id)).size, 3);
  const tablePlans = readdirSync(join(one, "review", "approvals")).map((file) =>
    JSON.parse(JSON.parse(readFileSync(join(one, "review", "approvals", file), "utf8")).body.plan),
  );
  assert.equal(tablePlans.filter((p) => p.spans.some((s: any) => s.action === "fullMask")).length, 2);
  const next = oldRecords.find((item) => item.recipient === "对方");
  const priorEvents = JSON.parse(
    readFileSync(join(one, "matters", next.id, "review-decision-events.json"), "utf8"),
  ).events;
  const renewed = priorEvents.filter((e: any) => e.detail?.via === "prior_signed_edition");
  assert.ok(renewed.length > 0);
  stats.confirmationsReused = renewed.length;
  stage = "transfer";
  await row("AI").getByText("更多").click();
  await page.getByText("个人加密备份", { exact: true }).click();
  await page.fill("#password", password);
  await page.fill("#repeat", password);
  const ax = await accessible();
  assert.ok(!ax.includes(password) && ax.includes("•••"));
  assert.equal(await page.locator("#transfer input[type=password]").count(), 2);
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#transferGo")]);
  const bytes = readFileSync(await download.path());
  assert.ok(!bytes.includes(password) && !bytes.includes("周庆安"));
  stage = "restart";
  await reboot(one);
  assert.ok((await signedText("AI")) === first);
  await row("AI").getByText("更多").click();
  await page.getByText("更换原件", { exact: true }).click();
  await page.setInputFiles("#replacement", {
    name: "合同修正.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(fixture.replace("32000", "48000")),
  });
  await page.click("#newEdition");
  await sign("AI");
  assert.equal(await page.locator(".retired").count(), 3);
  await mustBeRevoked();
  assert.ok((await get(row("AI"), "下载副本")).bytes.toString().includes("48000"));
  stage = "distinct case and mismatched copy";
  await page.locator("#terms").fill("维度智能");
  const otherCase = fixture.replace("周庆安", "钱庆山").replace("苏明", "唐月").replace("32000", "16000");
  await page
    .locator("#picker")
    .setInputFiles({ name: "同号另案.txt", mimeType: "text/plain", buffer: Buffer.from(otherCase) });
  await sign("AI");
  await row("AI").getByText("还原代号").click();
  const otherCopy = await page.inputValue("#text");
  assert.ok(otherCopy.includes("16000") && !otherCopy.includes("钱庆山"));
  await page.fill("#text", first);
  const wrong = page.waitForResponse((r: any) => r.url().includes("/restore/"));
  await page.click("#submit");
  assert.equal((await wrong).status(), 409);
  await page
    .locator("#count")
    .getByText(/另一条记录/)
    .waitFor();
  assert.ok((await page.inputValue("#text")) === first);
  await page.click("#dismiss");
  await row("AI").getByText("还原代号").click();
  await page.click("#submit");
  await page.locator("#text[readonly]").waitFor();
  assert.ok((await page.inputValue("#text")) === otherCase);
  await page.click("#dismiss");
  stage = "new computer";
  await reboot(two);
  await page.click("#recover");
  await page.setInputFiles("#backup", {
    name: "测试.lcab",
    mimeType: "application/octet-stream",
    buffer: bytes,
  });
  await page.fill("#password", password + "x");
  await page.click("#transferGo");
  await page
    .locator("#transferStatus")
    .getByText(/密码不正确/)
    .waitFor();
  assert.equal(readdirSync(join(two, "review", "studio")).length, 0);
  await page.fill("#password", password);
  await page.click("#transferGo");
  await page.locator(".retired").waitFor();
  assert.ok(!existsSync(join(two, "review", "signing")));
  assert.equal(await page.getByText("下载副本", { exact: true }).count(), 0);
  assert.ok((await get(row("AI"), "取回历史副本")).bytes.equals(Buffer.from(first)));
  assert.ok((await get(row("AI"), "取回原件")).bytes.equals(Buffer.from(fixture)));
  await reboot(two);
  await row("AI").getByText("还原代号").click();
  await page.click("#submit");
  await page.locator("#text[readonly]").waitFor();
  assert.ok((await page.inputValue("#text")) === fixture);
  await page.click("#dismiss");
  stage = "remove undo purge";
  await row("AI").getByText("更多").click();
  await page.getByText("移除记录").click();
  await page.selectOption("#scope", "hidden");
  await page.getByText("恢复记录").click();
  await page.locator(".retired").waitFor();
  await row("AI").getByText("更多").click();
  await page.getByText("移除记录").click();
  await page.selectOption("#scope", "hidden");
  await page.getByText("彻底清理").click();
  await page.locator(".empty").waitFor();
  assert.equal(readdirSync(join(two, "review", "studio")).length, 0);
  assert.equal(errors.length, 0);
  assert.equal(requests.length, 0);
  console.log(
    JSON.stringify({
      platform: process.platform,
      synthetic: true,
      driver: "chromium",
      stats,
      restoreSelf: true,
      wrongCopyRejected: true,
      editedSelectedOnly: true,
      explicitFoldedTerm: true,
      versions: 3,
      distinctLedgers: 3,
      signatureBound: true,
      badPasswordRejected: true,
      restoredAsHistory: true,
      privateKeyMigrated: false,
      suspendedAfterRevision: 3,
      restart: true,
      removedUndo: true,
      purgedArchive: true,
      externalRequests: 0,
    }),
  );
} catch (e) {
  const where = String((e as Error).stack).match(/verify-editions\.ts:\d+/)?.[0];
  console.error("Studio editions failed", stage, where, (e as Error).name);
  process.exitCode = 1;
} finally {
  await browser.close();
  await stop();
  rmSync(root, { recursive: true, force: true });
}
