// Synthetic clipboard and file inputs on a private Xvfb display only.
// Fixed rectangles simulate already reviewed pixels, not an OCR benchmark.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
const require = createRequire(new URL('../../packages/engine/package.json', import.meta.url));
const { createCanvas } = require('@napi-rs/canvas');
const sharp = require('sharp');
const pixels = (b) => sharp(b).ensureAlpha().raw().toBuffer();
const width = 380,
  top = 82;

function sample(height, label) {
  const canvas = createCanvas(width, height),
    ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#fee';
  ctx.fillRect(0, 0, width, top);
  ctx.fillStyle = '#222';
  ctx.font = '20px sans-serif';
  ctx.fillText(label, 18, 45);
  for (let y = 127; y < height; y += 103) ctx.fillText('2026-12-28   880.00   #' + y, 18, y);
  const original = canvas.toBuffer('image/png');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, top);
  return { original, copy: canvas.toBuffer('image/png') };
}

async function clipboard(page, bytes) {
  const clip = spawn('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-i', '-quiet'], {
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  try {
    clip.stdin.end(bytes);
    await page.bringToFront();
    await sleep(400);
    const item = await page.evaluate(() => window.dsGui.readClipboardImage());
    assert.ok(item.ok && item.mimeType === 'image/png', 'clipboard_image_not_received');
    const read = Buffer.from(item.dataBase64, 'base64');
    assert.ok((await pixels(read)).equals(await pixels(bytes)));
    return read;
  } finally {
    clip.kill();
  }
}

export async function testAttachments({
  restart,
  page,
  call,
  turn,
  events,
  dir,
  prompt,
  copy,
  questions,
  name,
  model,
  t,
  arrived,
  result,
}) {
  const samples = [sample(1840, name), sample(465, name + ' B')];
  samples[0].original = await clipboard(page, samples[0].original);
  const upload = async (bytes, i) => {
    const r = await call('attachments', {
      name: name + i + '.png',
      threadId: t.id,
      workspace: dir,
      mimeType: 'image/png',
      dataBase64: bytes.toString('base64'),
    });
    assert.ok(r.attachment.id);
    return r.attachment.id;
  };
  const ids = [];
  for (const [i, img] of samples.entries()) {
    writeFileSync(dir + '/active' + i + '.original.png', img.original);
    writeFileSync(dir + '/active' + i + '.copy.png', img.copy);
    ids.push(await upload(img.original, i));
  }
  const turns = [
    [prompt, ids, [0, 1]],
    [questions[0], [], [0, 1]],
    [questions[1], [ids[1]], [0, 1, 1]],
    [questions[0], [], [0, 1]],
  ];
  for (const [p, attachmentIds, expected] of turns) {
    if (arrived.length === 3) {
      const started = Date.now();
      await restart();
      result.restartMs = Date.now() - started;
    }
    const before = Date.now(),
      index = arrived.length;
    const row = await turn(p, t.id, attachmentIds);
    assert.equal(row.status, 'completed', 'turn_' + index + '_' + events().at(-1)[2]);
    assert.equal(arrived.length, index + 1);
    assert.ok(
      row.prompt === p &&
        row.items.some((x) => x.kind === 'assistant_text' && JSON.stringify(x).includes(copy)),
    );
    const pkt = arrived[index];
    assert.ok(pkt.url === '/v1/chat/completions' && pkt.body.model === model && pkt.wire.includes(copy));
    const wire = JSON.stringify([pkt.headers, pkt.body]);
    for (const s of [
      name,
      dir,
      t.id,
      row.id,
      ...ids,
      'attachment_context',
      'private-provider-reference',
      ...samples.map((x) => x.original.toString('base64')),
    ])
      assert.ok(s && !wire.includes(s), 'raw_value');
    const data = pkt.body.messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((x) => x.type === 'image_url')
      .map((x) => x.image_url.url);
    assert.equal(data.length, expected.length, 'copies_per_turn');
    for (const [i, url] of data.entries()) {
      const sample = samples[expected[i]];
      assert.ok(url === 'data:image/png;base64,' + sample.copy.toString('base64'), 'wrong_pixels');
      const raw = await pixels(Buffer.from(url.split(',')[1], 'base64'));
      const boundary = width * top * 4;
      assert.ok(raw.subarray(0, boundary).every((n, k) => n === (k % 4 === 3 ? 255 : 0)));
      assert.ok(raw.subarray(boundary).equals((await pixels(sample.original)).subarray(boundary)));
    }
    result.turns.push({
      status: row.status,
      elapsedMs: Date.now() - before,
      bytes: Buffer.byteLength(pkt.wire),
      images: data.length,
    });
  }
  const next = await upload(sample(465, name + ' C').original, 2);
  const before = events().length;
  assert.equal((await turn(questions[1], t.id, [next])).status, 'failed');
  assert.ok(
    events()
      .slice(before)
      .some((x) => x[2] === 'outbound_image_review'),
  );
  assert.equal(arrived.length, 4);
  const files = readdirSync(dir + '/juscite', { recursive: true });
  for (const [i, id] of ids.entries()) {
    const path = files.find((x) => x.endsWith('/' + id + '.bin'));
    assert.ok(path && readFileSync(dir + '/juscite/' + path).equals(samples[i].original), 'changed_original');
  }
  Object.assign(result, {
    clipboardIPC: true,
    sourcePixelsUnchanged: true,
    explicitReattachment: true,
    changedImageBlocked: true,
    unreviewedPosts: 0,
    opaqueMasks: true,
    otherPixelsExact: true,
    originalInPackets: false,
    checkedStages: events(),
  });
}
