import assert from 'node:assert/strict';
let browser;
const report = { platform: process.platform, node: process.version, releaseTest: false, reviewCounts: [] };
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
const digest = (buffer) => createHash('sha256').update(buffer).digest('hex');
const { _electron, chromium } = createRequire(resolve(process.env.LCA_PLAYWRIGHT_ROOT || '.', 'package.json'))(
  'playwright-core',
);
const root = process.cwd(),
  profile = mkdtempSync(root + '/isolated-');
const env = {
  HOME: profile,
  USER: 'demo',
  PATH: process.env.PATH,
  DISPLAY: process.env.DISPLAY,
  XAUTHORITY: process.env.XAUTHORITY,
  LANG: 'C.UTF-8',
  JUSCITE_USER_DATA_DIR: profile + '/userdata',
  JUSCITE_DATA_ROOT: profile + '/juscite',
  DSH_HOME: profile + '/dsh',
  JUSCITE_DEV_NODE: process.execPath,
  JUSCITE_OFFICE_PYTHON: '/usr/bin/python3',
  NO_PROXY: 'localhost,127.0.0.1',
  HTTPS_PROXY: 'http://127.0.0.1:1',
  HTTP_PROXY: 'http://127.0.0.1:1',
  NODE_USE_ENV_PROXY: '1',
};
const start = Date.now();
const app = await _electron.launch({
  executablePath: root + '/electron/electron',
  args: [
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    root + '/shell-source',
  ],
  env,
  cwd: root + '/shell-source',
  timeout: 60000,
});
try {
  const page = await app.firstWindow({ timeout: 60000 });
  await page.waitForLoadState();
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(e.name));
  report.windowMs = Date.now() - start;
  report.electron = await app.evaluate(() => process.versions.electron);
  await page
    .waitForFunction(
      () =>
        window.__JUSCITE_SLOTS_DEBUG__?.status &&
        !['loading', 'idle', 'mounting', 'running'].includes(window.__JUSCITE_SLOTS_DEBUG__.status),
      null,
      { timeout: 60000 },
    )
    .catch(() => {});
  await page.waitForTimeout(500);
  await page
    .getByRole('button', { name: '暂不确认' })
    .click({ timeout: 1000 })
    .catch(() => {});
  await page.waitForTimeout(1300);
  const state = await page.evaluate(async () => {
    const x = window.__JUSCITE_SLOTS_DEBUG__ || {};
    const bridge = window.dsGui;
    const q =
      bridge &&
      (await bridge
        .runtimeRequest('/v1/dsh/plugin-api/api/legal-cn-anonymizer/state', 'GET')
        .catch(() => null));
    return {
      status: x.status,
      applied: x.applied,
      failed: x.failed,
      bridge: !!bridge,
      protocol: location.protocol,
      clientStatus: q?.status,
    };
  });
  report.clientsReadyMs = Date.now() - start;
  report.clientsApplied = state.applied.length;
  report.clientsFailed = state.failed.length;
  report.DSHStatus = state.clientStatus;
  assert.equal(state.status, 'done');
  assert.equal(state.protocol, 'file:');
  assert.equal(state.failed.length, 0);
  assert.equal(state.clientStatus, 200);
  const shellLog = () => readFileSync(profile + '/userdata/shell.log', 'utf8');
  assert.ok(shellLog().includes('dsh plugins: 10 started, 0 failed, 0 skipped'));
  report.dshStarted = 10;
  const act = (x) => page.getByText(x, { exact: true }).first().click({ timeout: 10000 });
  const q = async (action, body, slug = 'legal-cn-anonymizer') =>
    page.evaluate(
      async ({ action, body, slug }) => {
        const r = await window.dsGui.runtimeRequest(
          '/v1/dsh/plugin-api/api/' + slug + '/' + action,
          body ? 'POST' : 'GET',
          body ? JSON.stringify(body) : undefined,
        );
        return JSON.parse(r.body);
      },
      { action, body, slug },
    );
  const source = '原告：张三，联系电话：13812345678，2026年4月2日支付8000元。';
  // Test-only handoff after the real shell IPC and URL policy. Never launch the user’s external browser.
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (href) => {
      const u = new URL(href);
      if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1') throw Error('nonlocal');
      globalThis.latestLocation = u.href;
    };
  });
  await act('本机脱敏');
  await page.waitForTimeout(1000);
  const startup = page.locator('section[aria-labelledby="initial-setup-title"]');
  if (await startup.isVisible())
    await startup.getByRole('button', { name: '关闭', exact: true }).first().click({ timeout: 3000 });
  await page.waitForTimeout(500);
  if (await page.getByText('一键开启隐私保护', { exact: true }).count()) await act('一键开启隐私保护');
  await page.waitForTimeout(1100);
  await act('粘贴文字');
  await page.screenshot({ path: root + '/privacy.png' });
  const r = await q('scrub', { text: source });
  assert.equal(r.status, 'review_required');
  assert.equal(r.deliveryAvailable, false);
  assert.ok(!r.sanitizedText);
  report.unsignedWithheld = true;
  await page.getByLabel('待脱敏文字').fill(source);
  await act('创建本机复核任务');
  await page.getByText('打开正文本机复核').waitFor({ timeout: 60000 });
  await act('打开正文本机复核');
  const link = async () => {
    for (let i = 0; i < 40; i++) {
      const x = await app.evaluate(() => {
        let v = globalThis.latestLocation;
        delete globalThis.latestLocation;
        return v;
      });
      if (x) return x;
      await page.waitForTimeout(75);
    }
    return null;
  };
  const url = await link();

  const open = async (href) =>
    page.evaluate(async (href) => !!(await window.dsGui.openExternal(href)).ok, href);
  assert.ok(url);
  for (const candidate of ['http://127.0.0.1:7/', url + 'extra', url + '?altered', url])
    assert.ok(!(await open(candidate)));
  report.deniedRequests = 4;
  browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    args: [
      '--no-sandbox',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    ],
  });
  const review = async (url) => {
    const rp = await browser.newPage({ viewport: { width: 1400, height: 930 } });
    rp.setDefaultTimeout(6500);
    await rp.goto(url);
    await rp.locator('[data-act=sign]').waitFor();
    let count = 0;
    while ((await rp.locator('[data-act=sign]').isDisabled()) && count < 6) {
      await rp.locator('[data-act=confirm]').click();
      count++;
      await rp.waitForTimeout(400);
    }
    report.reviewCounts.push(count);
    await rp.locator('[data-act=sign]').click();
    await rp.locator('[data-act=doExport]').click();
    await rp.getByText('已签署', { exact: true }).first().waitFor({ timeout: 18000 });
    await rp.close();
  };
  await review(url);
  await page.waitForTimeout(2600);
  await page.getByText('下载已签署正文 TXT').waitFor({ timeout: 18000 });
  await act('下载已签署正文 TXT');
  const download = await link();
  assert.ok(download);
  const f = await fetch(download);
  const text = await f.text();
  const check = (value) => {
    assert.ok(!value.includes('张三') && !value.includes('13812345678'));
    assert.ok(value.includes('8000元') && value.includes('2026年4月2日'));
  };
  assert.equal(f.status, 200);
  check(text);
  report.txt = { sha256: digest(text), protected: true, facts: true };
  writeFileSync(root + "/signed.txt", text);
  await page.screenshot({ path: root + "/signed.png" });
  await act('在本机还原回复中的代号');
  await page.getByLabel('原格式任务的待还原回复').fill(text);
  await act('打开回复的本机还原稿');
  const restore = await link();
  assert.ok(restore);
  const tx = await (await fetch(restore)).text();
  assert.ok(tx === source);
  report.txt.restoredExactly = true;
  await review(r.reviewUrl);
  const d = await q('scrub', { jobId: r.jobId });
  assert.equal(d.status, 'done');
  check(d.sanitizedText);
  const b = await q('rehydrate', { text: d.sanitizedText, mapHandle: d.mapHandle });
  assert.ok(b.restoreUrl);
  const orig = await (await fetch(b.restoreUrl)).text();
  assert.ok(orig === source);
  report.dsh = { protected: true, facts: true, restoredExactly: true };
  await act('Word / 表格 / PDF / 图片');
  const { Document, Packer, Paragraph, TextRun } = createRequire(root + '/runtime/package.json')('docx');
  const buf = await Packer.toBuffer(
    new Document({
      creator: 'Local test',
      sections: [
        {
          children: [
            new Paragraph({
              children: [
                new TextRun('原告：张'),
                new TextRun('三，联系电话：13812345678，2026年4月2日支付8000元。'),
              ],
            }),
          ],
        },
      ],
    }),
  );
  const choose = page.waitForEvent('filechooser');
  await act('选择原格式文件');
  await (
    await choose
  ).setFiles({
    name: '试验材料.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: buf,
  });
  await act('开始本机文件复核');
  await page.getByText('打开原格式本机复核').waitFor({ timeout: 60000 });
  await act('打开原格式本机复核');
  const doc = await link();
  assert.ok(doc);
  await review(doc);
  await page.getByText('领取已签署原格式文件').waitFor({ timeout: 18000 });
  await act('领取已签署原格式文件');
  const href = await link();
  assert.ok(href);
  const file = await fetch(href);
  assert.equal(file.status, 200);
  const body = await file.arrayBuffer();
  const Zip = createRequire(root + '/vendor/anonymizer-runtime/packages/engine/package.json')('adm-zip');
  const zip = new Zip(Buffer.from(body));
  const document = zip.readAsText('word/document.xml');
  check(document.replace(/<[^>]*>/g, ''));
  const all = zip
    .getEntries()
    .map((x) =>
      x
        .getData()
        .toString()
        .replace(/<[^>]*>/g, ''),
    )
    .join('');
  check(all);
  report.docx = { bytes: body.byteLength, sha256: digest(Buffer.from(body)), protected: true, facts: true };
  writeFileSync(root + "/signed.docx", Buffer.from(body));
  report.elapsedMs = Date.now() - start;
  assert.ok(!shellLog().includes('13812345678') && !shellLog().includes('张三'));
  report.noLiteralInShellLog = true;
  report.pageErrors = consoleErrors.length;
  for (const key of ['dsh-bundle/index.js', 'packages/engine/dist/cli/lca.js', 'packages/engine/dist/index.js'])
    report[key] = digest(readFileSync(root + '/vendor/anonymizer-runtime/' + key));
  writeFileSync(root + '/receipt.json', JSON.stringify(report, null, 2) + '\n');
} finally {
  await browser?.close();
  await app.close();
}
