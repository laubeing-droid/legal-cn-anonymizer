// Isolated test only. No real credentials, clipboard or customer data.
import { withoutModelTools } from './binding.mjs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOutboundSession } from '../../packages/engine/src/outbound.ts';
const require = createRequire(new URL('../../packages/engine/package.json', import.meta.url));
const { createCanvas } = require('@napi-rs/canvas');
const sharp = require('sharp');
const pixels = (b) => sharp(b).ensureAlpha().raw().toBuffer();
const ask = '这笔款什么时候到的？';
function fixture(name) {
  const canvas = createCanvas(690, 1210);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f7f8fa';
  ctx.fillRect(0, 0, 690, 1210);
  ctx.font = '30px "Noto Sans CJK SC"';
  ctx.fillStyle = '#21354a';
  ctx.fillText('对账说明', 66, 97);
  ctx.fillText('2026-12-28', 391, 222);
  ctx.fillText('确认收款 880.00 元', 60, 730);
  ctx.fillText('申请核对原始转款记录。', 245, 1010);
  const pristine = canvas.toBuffer('image/png');
  ctx.fillStyle = '#373b40';
  ctx.fillText(name, 102, 278);
  ctx.fillText(name.slice(0, 2) + ' ' + name.slice(2), 279, 662);
  ctx.fillText(name, 174, 1125);
  return { pristine, source: canvas.toBuffer('image/png') };
}
// Independent synthetic oracle. No coordinates, OCR text or detected boxes
// are used in these pixel checks, either before approval or after receipt.
async function check({ pristine, source }, copy) {
  const [p, a, b] = await Promise.all([pristine, source, copy].map(pixels));
  assert.ok(p.length === a.length && a.length === b.length);
  let privatePixels = 0,
    factPixels = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (p[i] !== a[i] || p[i + 1] !== a[i + 1] || p[i + 2] !== a[i + 2]) {
      privatePixels++;
      assert.ok(!b[i] && !b[i + 1] && !b[i + 2] && b[i + 3] === 255, 'unmasked_glyph');
    } else if (p[i] !== 247 || p[i + 1] !== 248 || p[i + 2] !== 250) {
      factPixels++;
      assert.ok(a.readUInt32BE(i) === b.readUInt32BE(i), 'changed_fact');
    }
  }
  assert.ok(privatePixels > 500 && factPixels > 500);
  return { privatePixels, factPixels };
}
// Trial authorization is limited to one known synthetic source. Never infer
// release for arbitrary screenshots from a successful OCR or pixel check.
export function editorSession(config, mark) {
  let session;
  return {
    revoke: () => session?.revoke(),
    resolveTool() {
      throw Error('outbound_tool_scope');
    },
    async prepareOutbound(input) {
      const ctx = input.request.context;
      if (input.channel === 'pi') {
        const images = ctx.messages
          .flatMap((x) => (Array.isArray(x.content) ? x.content : []))
          .filter((x) => x.type === 'image');
        mark([
          'composer',
          images.length,
          ctx.messages.reduce((n, m) => n + (m.toolsAdded?.length ?? 0), 0),
          ctx.messages.length,
        ]);
        if (!session) {
          if (images.length !== 1) throw Error('outbound_image_review');
          const original = Buffer.from(images[0].data, 'base64');
          const sample = fixture(config.required[0]);
          if (!(await pixels(original)).equals(await pixels(sample.source)))
            throw Error('outbound_image_mismatch');
          const start = Date.now(),
            cpu = process.cpuUsage(),
            rss = process.memoryUsage.rss();
          const { OcrSession } = await import('../../packages/engine/src/ocr/pipeline.ts');
          const { maskScreenshot } = await import('./screenshot.mjs');
          const ocr = await OcrSession.create();
          let image;
          try {
            image = await maskScreenshot(ocr, original, config.required, input.signal);
          } finally {
            await ocr.dispose();
          }
          const { copy, report, boxes } = image;
          const used = process.cpuUsage(cpu);
          mark([
            'ocr',
            Date.now() - start,
            boxes.length,
            report.maskedPixels,
            process.resourceUsage().maxRSS,
            Math.round((used.user + used.system) / 1000),
            rss,
            process.memoryUsage.rss(),
          ]);
          await check(sample, copy);
          session = createOutboundSession({
            ...config,
            constants: [...config.constants, ask],
            images: [{ original, copy }],
          });
        }
        input = { ...input, request: { ...input.request, context: withoutModelTools(ctx) } };
      }
      if (!session) throw Error('outbound_image_review');
      return session.prepareOutbound(input);
    },
  };
}
export async function testComposer({
  restart,
  getPage,
  call,
  events,
  dir,
  copy,
  questions,
  name,
  model,
  arrived,
  result,
  baseUrl,
  app,
}) {
  result.userClicks = true;
  result.input = 'Ctrl+V, Enter, follow-up, application restart, follow-up, changed image';
  assert.ok(
    process.env.XDG_RUNTIME_DIR === process.env.HOME &&
      process.env.GNOME_KEYRING_CONTROL === process.env.HOME + '/keyring' &&
      process.env.DBUS_SESSION_BUS_ADDRESS,
    'use_editor_trial_sh',
  );
  const page = getPage();
  assert.ok(
    await app.evaluate(
      ({ safeStorage: s }) =>
        s.isEncryptionAvailable() && s.getSelectedStorageBackend() === 'gnome_libsecret',
    ),
  );
  await page.evaluate(
    async ({ model, baseUrl }) => {
      const profile = {
        id: 'ollama',
        name: '本机合成',
        models: [model],
        baseUrl,
        apiKey: 'inert-test',
        endpointFormat: 'chat_completions',
      };
      await window.dsGui.setSettings({
        provider: { providers: [profile] },
        agents: {
          juscite: {
            providerId: 'ollama',
            model,
            baseUrl,
            apiKey: profile.apiKey,
            endpointFormat: 'chat_completions',
          },
        },
      });
    },
    { model, baseUrl },
  );
  const title = '试验收据',
    workspace = dir + '/Desktop';
  mkdirSync(workspace, { recursive: true });
  const t = await call('threads', { model, title, workspace });
  writeFileSync(dir + '/active', t.id);
  const openChat = async (page) => {
    await page
      .getByRole('button', { name: '暂不确认' })
      .click({ timeout: 1800 })
      .catch(() => {});
    const dialog = page.locator('section[aria-labelledby="initial-setup-title"]');
    if (await dialog.isVisible())
      await dialog.getByRole('button', { name: '关闭', exact: true }).first().click({ timeout: 3500 });
    await page
      .getByText(title, { exact: true })
      .first()
      .locator('xpath=ancestor::button[1]')
      .press('Enter', { timeout: 14000 });
    const box = page.locator('textarea[placeholder*="智能体"]:visible');
    await box.waitFor({ timeout: 9000 });
    await box.click();
    return box;
  };
  await page.reload();
  await page.waitForFunction(() => window.__JUSCITE_SLOTS_DEBUG__?.status === 'done', null, {
    timeout: 45000,
  });
  const box = await openChat(page);
  const sample = fixture(name);
  async function paste(page, bytes) {
    const clip = spawn('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-i', '-quiet'], {
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    clip.stdin.end(bytes);
    try {
      await sleep(400);
      await page.keyboard.press('Control+v');
      await page.getByRole('button', { name: '移除附件' }).waitFor({ timeout: 10000 });
    } finally {
      clip.kill();
    }
  }
  await paste(page, sample.source);
  const preview = await page
    .locator('img')
    .evaluateAll((xs) => xs.find((x) => x.naturalWidth === 690 && x.naturalHeight === 1210)?.src);
  assert.ok(preview?.startsWith('data:image/png;base64,'), 'preview_missing');
  const source = Buffer.from(preview.split(',')[1], 'base64');
  assert.ok((await pixels(source)).equals(await pixels(sample.source)), 'preview_changed');
  const path = readdirSync(dir + '/juscite', { recursive: true }).find(
    (x) => x.includes('/attachments/') && x.endsWith('.bin'),
  );
  assert.ok(path && readFileSync(dir + '/juscite/' + path).equals(source), 'stored_changed');
  assert.equal(arrived.length, 0);
  result.previewPixelsExact = true;
  result.storedBytesExact = true;
  result.beforeEnterPosts = arrived.length;
  let approved;
  const transmit = async (page, box, text) => {
    const i = arrived.length;
    await box.click();
    await page.keyboard.insertText(text);
    const start = Date.now();
    await page.keyboard.press('Enter');
    for (let tick = 0; tick < 210 && arrived.length === i; tick++) {
      await sleep(110);
      if (existsSync(dir + '/active.events') && events().some((x) => x[0] === 'juscite-pi' && x[2] !== 'ok'))
        break;
    }
    if (arrived.length !== i + 1) {
      console.error(
        'send_failed',
        JSON.stringify(existsSync(dir + '/active.events') ? events() : []),
        result.unexpected,
      );

      throw Error('editor_not_received');
    }
    const elapsedMs = Date.now() - start;
    const packet = arrived[i];
    assert.ok(packet.body.model === model && !packet.body.tools?.length && packet.wire.includes(text));
    const all = JSON.stringify([packet.headers, packet.body]);
    for (const v of [
      name,
      dir,
      t.id,
      title,
      'attachment_context',
      'clipboard-image.png',
      'private-provider-reference',
      source.toString('base64'),
    ])
      assert.ok(v && !all.includes(v), 'local_field_received');
    const data = packet.body.messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((x) => x.type === 'image_url');
    assert.equal(data.length, 1);
    const mask = Buffer.from(data[0].image_url.url.split(',')[1], 'base64');
    const shape = await check(sample, mask);
    if (approved) assert.ok(approved.equals(mask), 'different_copy');
    else approved = mask;
    if (i === 0 && process.env.LCA_RECEIPT_PNG)
      writeFileSync(process.env.LCA_RECEIPT_PNG, mask, { flag: 'wx' });
    let row;
    for (let j = 0; j < 50; j++) {
      row = (await call('threads/' + t.id)).turns.at(-1);
      if (row?.status === 'completed' && row.prompt === text) break;
      await sleep(90);
    }
    assert.ok(
      row.prompt === text &&
        row.status === 'completed' &&
        row.items.some((x) => x.kind === 'assistant_text' && JSON.stringify(x).includes(copy)),
    );
    for (const id of [row.id, ...(row.attachmentIds ?? []), ...row.items.map((x) => x.id)])
      assert.ok(id && !all.includes(id), 'local_id_received');
    result.turns.push({ elapsedMs, bytes: Buffer.byteLength(packet.wire), ...shape });
    await page.waitForFunction(
      (reply) => document.body.innerText.replace(/\s/g, '').includes(reply.replace(/\s/g, '')),
      copy,
      { timeout: 7000 },
    );
    await sleep(450);
  };
  await transmit(page, box, ask);
  await transmit(page, box, questions[0]);
  const before = Date.now();
  await restart();
  const again = getPage(),
    nextBox = await openChat(again);
  result.restartMs = Date.now() - before;
  await transmit(again, nextBox, questions[1]);
  const bad = fixture(name + '乙');
  await nextBox.click();
  await paste(again, bad.source);
  await nextBox.click();
  await again.keyboard.insertText(ask);
  await again.keyboard.press('Enter');
  for (let j = 0; j < 75 && !events().some((x) => x[2] === 'outbound_image_review'); j++) await sleep(120);
  assert.ok(
    events().some((x) => x[2] === 'outbound_image_review'),
    'changed_photo_not_denied',
  );
  assert.ok(!result.unexpected && arrived.length === 3);
  assert.ok(readFileSync(dir + '/juscite/' + path).equals(source));
  result.changedPhotoBlocked = true;
  result.assistantReplyVisible = true;
  result.posts = arrived.length;
  result.checked = events();
}
