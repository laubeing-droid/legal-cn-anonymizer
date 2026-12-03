// 票32: embedded-image docx review — synthetic material only.
// 32-1 watermark image enters review, gets machine boxes, exports blacked-out
//      with the text replaced;
// 32-2 a clean image is preserved byte-identical but still requires explicit
//      confirmation (repo rule 13);
// 32-3 the non-review scrub path rejects any image/embedding/macro by name;
// 32-4 is verified outside the unit suite by the Word COM probe
//      (施工门禁/t32-word-open.mjs, synthetic docx only).

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import JSZip from 'jszip';
import { createEngine } from '../src/engine.ts';
import { CodeLedger } from '../src/ledger/ledger.ts';
import { ReviewArchive } from '../src/review/archive.ts';
import { ReviewSession } from '../src/review/session.ts';
import { assertDocxScrubPayloadBlocked, prepareDocumentReview } from '../src/review/document.ts';
import { startReviewServer } from '../src/review/server.ts';
import { PANEL_HTML } from '../src/review/panel.ts';

const W = 480, H = 160;
const scratch = (): string => mkdtempSync(join(resolve(import.meta.dirname, '../../../../施工门禁'), 'ticket32-'));

async function textImage(text: string, format: 'png' | 'jpeg' = 'png'): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#ffffff"/><text x="20" y="${H / 2 + 14}" font-size="44" font-family="sans-serif" fill="#111111">${text}</text></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return format === 'png' ? png : await sharp(png).jpeg({ quality: 100 }).toBuffer();
}

async function plainImage(color: string, format: 'png' | 'jpeg' = 'png'): Promise<Uint8Array> {
  const png = await sharp({ create: { width: W, height: H, channels: 3, background: color } }).png().toBuffer();
  return format === 'png' ? png : await sharp(png).jpeg({ quality: 100 }).toBuffer();
}

const MIME: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', wmf: 'image/x-wmf' };

async function docxWithImages(images: { name: string; bytes: Uint8Array }[], paragraphs: string[]): Promise<Uint8Array> {
  const drawing = (rid: string, n: string): string => `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="5400000" cy="1800000"/><wp:docPr id="1" name="${n}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="${n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="5400000" cy="1800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const body = paragraphs.map(p => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('') + (images.length ? `<w:p>${images.map((im, k) => drawing('rId' + (k + 1), 'Pic' + (k + 1))).join('')}</w:p>` : '');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + images.map(im => `<Default Extension="${im.name.split('.').pop()}" ContentType="${MIME[im.name.split('.').pop()!] ?? 'application/octet-stream'}"/>`).join('')
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="office" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`);
  if (images.length) zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + images.map((im, k) => `<Relationship Id="rId${k + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${im.name.split('/').pop()}"/>`).join('') + '</Relationships>');
  for (const im of images) zip.file(im.name, im.bytes);
  return await zip.generateAsync({ type: 'nodebuffer' });
}

const PARAGRAPHS = ['原告张伟，联系电话13812345678，住址合成市和平路1号。', '以上为合成材料。'];

async function detectAndReview(input: Uint8Array, engine: ReturnType<typeof createEngine>, matter: string, vaultRoot: string) {
  const ledger = new CodeLedger(matter), archive = ReviewArchive.loadOrCreate(null, matter);
  const prepared = await prepareDocumentReview(input, engine, ledger, 'docx');
  await prepared.images!.detect(engine, { vaultRoot });
  const detection = await engine.detectText(prepared.text);
  const session = new ReviewSession({ text: prepared.text, detection, mode: 'alias', ledger, archive });
  return { prepared, session };
}

function confirmAllTextSpans(session: ReviewSession): void {
  for (const view of session.spansView().filter(v => v.status === 'active')) session.confirm(view.index);
}

test('票32-1: 水印图 docx 进复核、图上出框、确认后导出——图已涂黑、文本已换', async () => {
  const root = scratch();
  const input = await docxWithImages([{ name: 'word/media/image1.png', bytes: await textImage('张三') }], PARAGRAPHS);
  const original = Buffer.from(input);
  const engine = createEngine({ mode: 'alias' });
  try {
    const { prepared, session } = await detectAndReview(input, engine, 't32-wm', join(root, 'vault'));
    try {
      const image = prepared.images!.snapshot().images[0]!;
      const maskCount = image.boxes.filter(box => box.decision === 'mask').length;
      assert.ok(maskCount >= 1, 'watermark image should carry >=1 machine mask box, got ' + image.boxes.length);
      // 确认规则照搬视觉轨：未看原图/未看当前预览不能确认
      assert.throws(() => prepared.images!.decision({ op: 'confirm', image: 0, revision: image.revision }), /visual_actual_preview_required/);
      await prepared.images!.original(0);
      await prepared.images!.preview(0, image.revision);
      prepared.images!.decision({ op: 'confirm', image: 0, revision: image.revision });
      assert.equal(prepared.images!.snapshot().images[0]!.confirmed, true);
      confirmAllTextSpans(session);
      const rendered = await prepared.render(session.buildPlan());
      assert.equal(rendered.imagePlan?.images.length, 1);
      assert.equal(rendered.imagePlan?.images[0]!.masked, true);
      assert.equal(rendered.imagePlan?.images[0]!.rescan.residuals, 0);
      // 文本已换：任何原文名/电话不再出现在成品
      assert.equal(Buffer.from(rendered.bytes).includes('张伟'), false, 'name surface must not survive');
      assert.equal(Buffer.from(rendered.bytes).includes('13812345678'), false, 'phone surface must not survive');
      // 图已涂黑：遮盖框内逐像素为纯黑
      const outZip = await JSZip.loadAsync(rendered.bytes);
      const delivered = await outZip.file('word/media/image1.png')!.async('nodebuffer');
      const boxes = rendered.imagePlan!.images[0]!.boxes.filter(box => box.decision === 'mask');
      const { data, info } = await sharp(delivered).raw().toBuffer({ resolveWithObject: true });
      let checked = 0;
      for (const box of boxes) {
        for (let y = Math.max(0, Math.floor(box.y)); y < Math.min(info.height, Math.ceil(box.y + box.height)); y++) {
          for (let x = Math.max(0, Math.floor(box.x)); x < Math.min(info.width, Math.ceil(box.x + box.width)); x++) {
            const at = (y * info.width + x) * 3;
            assert.deepEqual([data[at], data[at + 1], data[at + 2]], [0, 0, 0]);
            checked++;
          }
        }
      }
      assert.ok(checked > 0, 'mask boxes must cover actual pixels');
      // 输入只读
      assert.deepEqual(input, original);
    } finally { await prepared.images!.dispose(); }
  } finally { await engine.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test('票32-2: 无敏感内容的图原样保留，但仍须点确认后才能导出', async () => {
  const root = scratch();
  const clean = await plainImage('#f6f6f6');
  const input = await docxWithImages([{ name: 'word/media/image1.png', bytes: clean }], PARAGRAPHS);
  const original = Buffer.from(input);
  const engine = createEngine({ mode: 'alias' });
  try {
    const { prepared, session } = await detectAndReview(input, engine, 't32-clean', join(root, 'vault'));
    try {
      const image = prepared.images!.snapshot().images[0]!;
      assert.equal(image.boxes.length, 0, 'plain image should produce no machine boxes, got ' + image.boxes.length);
      confirmAllTextSpans(session);
      const plan = session.buildPlan();
      // 未确认前，导出被具名拦截（渲染内部门 + 提前具名检查同一规则）
      await assert.rejects(prepared.render(plan), /^Error: visual_all_pages_must_be_confirmed$/);
      assert.throws(() => prepared.images!.assertAllConfirmed(), /visual_all_pages_must_be_confirmed/);
      // 查看原图+预览后确认
      await prepared.images!.original(0);
      await prepared.images!.preview(0, image.revision);
      prepared.images!.decision({ op: 'confirm', image: 0, revision: image.revision });
      const rendered = await prepared.render(plan);
      assert.equal(rendered.imagePlan?.images[0]!.masked, false);
      // 原样保留：输出部件字节与输入部件字节一致
      const inZip = await JSZip.loadAsync(input), outZip = await JSZip.loadAsync(rendered.bytes);
      const inBytes = await inZip.file('word/media/image1.png')!.async('nodebuffer');
      const outBytes = await outZip.file('word/media/image1.png')!.async('nodebuffer');
      assert.deepEqual(outBytes, inBytes);
      assert.deepEqual(Buffer.from(clean), inBytes);
      assert.equal(Buffer.from(rendered.bytes).includes('张伟'), false);
      assert.deepEqual(input, original);
    } finally { await prepared.images!.dispose(); }
  } finally { await engine.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test('票32-2b: jpeg 嵌图确认后按原格式重编码替换部件，遮盖区为黑', async () => {
  const root = scratch();
  const input = await docxWithImages([{ name: 'word/media/image1.jpeg', bytes: await textImage('李四', 'jpeg') }], PARAGRAPHS);
  const engine = createEngine({ mode: 'alias' });
  try {
    const { prepared, session } = await detectAndReview(input, engine, 't32-jpeg', join(root, 'vault'));
    try {
      const image = prepared.images!.snapshot().images[0]!;
      assert.ok(image.boxes.some(box => box.decision === 'mask'), 'jpeg watermark should carry a mask box');
      await prepared.images!.original(0);
      await prepared.images!.preview(0, image.revision);
      prepared.images!.decision({ op: 'confirm', image: 0, revision: image.revision });
      confirmAllTextSpans(session);
      const rendered = await prepared.render(session.buildPlan());
      const planImage = rendered.imagePlan!.images[0]!;
      assert.equal(planImage.masked, true);
      assert.equal(planImage.format, 'jpeg');
      assert.equal(planImage.rescan.residuals, 0);
      const outZip = await JSZip.loadAsync(rendered.bytes);
      const delivered = await outZip.file('word/media/image1.jpeg')!.async('nodebuffer');
      const meta = await sharp(delivered).metadata();
      assert.equal(meta.format, 'jpeg', 'delivered part must stay jpeg');
      const { data, info } = await sharp(delivered).raw().toBuffer({ resolveWithObject: true });
      const box = planImage.boxes.find(b => b.decision === 'mask')!;
      const cx = Math.min(info.width - 1, Math.floor(box.x + box.width / 2)), cy = Math.min(info.height - 1, Math.floor(box.y + box.height / 2));
      const at = (cy * info.width + cx) * 3;
      assert.ok(data[at] < 12 && data[at + 1] < 12 && data[at + 2] < 12, 'mask center must be black, got ' + [data[at], data[at + 1], data[at + 2]].join(','));
      assert.equal(Buffer.from(rendered.bytes).includes('李四'), false);
    } finally { await prepared.images!.dispose(); }
  } finally { await engine.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test('票32-3: scrub 路径遇嵌图具名拒绝（函数级 + CLI 级），纯文本 docx 不受影响', async () => {
  const root = scratch();
  try {
    const vault = join(root, 'vault'); mkdirSync(vault, { recursive: true });
    const imageDocx = await docxWithImages([{ name: 'word/media/image1.png', bytes: await textImage('张三') }], PARAGRAPHS);
    await assert.rejects(assertDocxScrubPayloadBlocked(imageDocx), /^Error: docx_payload_visual_review_required$/);
    // WMF/EMF 已知边界：具名拒绝，不扩
    const wmfDocx = await docxWithImages([{ name: 'word/media/image1.wmf', bytes: Buffer.from('d7cdc69a00000000', 'hex') }], PARAGRAPHS);
    await assert.rejects(assertDocxScrubPayloadBlocked(wmfDocx), /docx_payload_visual_review_required/);
    await assert.rejects(prepareDocumentReview(wmfDocx, createEngine({ mode: 'alias', ner: false }), new CodeLedger('t32-wmf'), 'docx'), /docx_payload_visual_review_required/);
    // 纯文本 docx 不被堵漏误伤
    const textDocx = await docxWithImages([], PARAGRAPHS);
    await assert.doesNotReject(assertDocxScrubPayloadBlocked(textDocx));
    // CLI 级：scrub --in 嵌图 docx → exit 1，具名码，无输出文件，输入不变
    const cli = join(import.meta.dirname, '../src/cli/lca.ts');
    const inputPath = join(root, 'image.docx');
    writeFileSync(inputPath, imageDocx);
    const before = readFileSync(inputPath);
    const outPath = join(root, 'out.docx');
    const r = spawnSync(process.execPath, [cli, 'scrub', '--in', inputPath, '--out', outPath, '--matter', 't32-cli', '--no-ner'], { encoding: 'utf8', env: { ...process.env, LCA_VAULT_ROOT: vault }, timeout: 120000 });
    assert.equal(r.status, 1, 'scrub must exit 1, stderr: ' + r.stderr);
    assert.equal(existsSync(outPath), false);
    assert.deepEqual(readFileSync(inputPath), before);
    assert.ok(r.stderr.includes('docx_payload_visual_review_required'), 'stderr must carry the named code, got: ' + r.stderr);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('票32 决定接口: 修订门、增删框、确认失效（照搬视觉轨规则）', async () => {
  const root = scratch();
  const input = await docxWithImages([{ name: 'word/media/image1.png', bytes: await textImage('张三') }], PARAGRAPHS);
  const engine = createEngine({ mode: 'alias' });
  try {
    const { prepared } = await detectAndReview(input, engine, 't32-decisions', join(root, 'vault'));
    try {
      const images = prepared.images!;
      const r0 = images.snapshot().images[0]!.revision;
      assert.throws(() => images.decision({ op: 'confirm', image: 9, revision: r0 }), /visual_page_invalid/);
      assert.throws(() => images.decision({ op: 'confirm', image: 0, revision: r0 + 7 }), /visual_revision_stale/);
      assert.throws(() => images.decision({ op: 'add', image: 0, revision: r0, box: { x: -1, y: 0, width: 5, height: 5, shape: 'rect' } }), /visual_box_invalid/);
      assert.throws(() => images.decision({ op: 'bogus', image: 0, revision: r0 }), /visual_operation_invalid/);
      // 手工加框 → 修订+1、确认清空
      await images.original(0); await images.preview(0, r0);
      images.decision({ op: 'confirm', image: 0, revision: r0 });
      images.decision({ op: 'add', image: 0, revision: r0, box: { x: 10, y: 10, width: 20, height: 20, shape: 'rect' } });
      const s1 = images.snapshot().images[0]!;
      assert.equal(s1.revision, r0 + 1);
      assert.equal(s1.confirmed, false);
      const manual = s1.boxes.find(box => box.kind === 'manual');
      assert.ok(manual, 'manual box must exist');
      // 移除 → 明确保留；恢复 → 回到遮盖
      images.decision({ op: 'remove', image: 0, revision: s1.revision, id: manual!.id });
      const s2 = images.snapshot().images[0]!;
      assert.equal(s2.boxes.find(box => box.id === manual!.id)!.decision, 'keep');
      assert.throws(() => images.decision({ op: 'restore', image: 0, revision: s1.revision, id: manual!.id }), /visual_revision_stale/);
      images.decision({ op: 'restore', image: 0, revision: s2.revision, id: manual!.id });
      assert.equal(images.snapshot().images[0]!.boxes.find(box => box.id === manual!.id)!.decision, 'mask');
      assert.throws(() => images.decision({ op: 'remove', image: 0, revision: images.snapshot().images[0]!.revision, id: 99999 }), /visual_box_missing/);
    } finally { await prepared.images!.dispose(); }
  } finally { await engine.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test('票32 HTTP: state.images、/api/image、未确认图拦截 apply、确认后导出且收执含图片计划', async () => {
  const root = scratch();
  const clean = await plainImage('#f6f6f6');
  const input = await docxWithImages([{ name: 'word/media/image1.png', bytes: clean }], PARAGRAPHS);
  const engine = createEngine({ mode: 'alias' });
  try {
    const vault = join(root, 'vault');
    const { prepared, session } = await detectAndReview(input, engine, 't32-http', vault);
    confirmAllTextSpans(session);
    const outPath = join(root, 'out.docx');
    const server = await startReviewServer({
      inputBytes: input, renderDocument: prepared.render, images: prepared.images,
      vaultRoot: vault, session, engine, outPath,
    });
    const base = server.url.replace(/\/$/, '');
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-lca-review': '1', origin: base }, body: JSON.stringify(body) });
    try {
      const state = await (await fetch(`${base}/api/state`)).json() as { images?: { index: number; part: string; revision: number; confirmed: boolean; boxes: unknown[] }[] };
      assert.equal(state.images?.length, 1);
      assert.equal(state.images![0]!.part, 'word/media/image1.png');
      assert.equal(state.images![0]!.confirmed, false);
      // 未看原图/预览时确认被拒
      const early = await post('/api/decision', { op: 'confirm', image: 0, revision: state.images![0]!.revision });
      assert.equal(early.status, 422);
      assert.equal(((await early.json()) as { error: string }).error, 'visual_actual_preview_required');
      // apply 在图片未确认时被具名拦截，不产出文件
      const blocked = await post('/api/apply', {});
      assert.equal(blocked.status, 422);
      assert.equal(((await blocked.json()) as { error: string }).error, 'visual_all_pages_must_be_confirmed');
      assert.equal(existsSync(outPath), false);
      // 看原图、看预览、确认
      const original = await fetch(`${base}/api/image?image=0&view=original`);
      assert.equal(original.status, 200);
      assert.equal(original.headers.get('content-type'), 'image/png');
      assert.equal(((await original.arrayBuffer()).byteLength) > 0, true);
      const stale = await fetch(`${base}/api/image?image=0&revision=99`);
      assert.equal(stale.status, 422);
      const preview = await fetch(`${base}/api/image?image=0&revision=${state.images![0]!.revision}`);
      assert.equal(preview.status, 200);
      const ok = await post('/api/decision', { op: 'confirm', image: 0, revision: state.images![0]!.revision });
      assert.equal(ok.status, 200);
      assert.equal(((await ok.json()) as { images: { confirmed: boolean }[] }).images[0]!.confirmed, true);
      const applied = await post('/api/apply', {});
      assert.equal(applied.status, 200, 'apply must pass after image confirmation');
      const receipt = await applied.json() as { imagePlan?: { images: { masked: boolean }[] }; output: string };
      assert.equal(receipt.imagePlan?.images[0]!.masked, false);
      assert.equal(existsSync(outPath), true);
      const outZip = await JSZip.loadAsync(readFileSync(outPath));
      const inZip = await JSZip.loadAsync(input);
      assert.deepEqual(await outZip.file('word/media/image1.png')!.async('nodebuffer'), await inZip.file('word/media/image1.png')!.async('nodebuffer'));
      assert.equal(readFileSync(outPath).includes('张伟'), false);
      // 定稿后图片决定被封（与文本决定同一 applied 门）
      const after = await post('/api/decision', { op: 'add', image: 0, revision: state.images![0]!.revision, box: { x: 1, y: 1, width: 3, height: 3, shape: 'rect' } });
      assert.equal(after.status, 422);
      assert.equal(((await after.json()) as { error: string }).error, 'review_applied');
    } finally {
      post('/api/shutdown', {}).catch(() => {});
      await server.closed;
      await prepared.images!.dispose();
    }
  } finally { await engine.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test('票32 真件形态: docProps 缩略图不挡门——写出时整部件移除，word/media 的 wmf 仍具名拒绝', async () => {
  const root = scratch();
  const engine = createEngine({ mode: 'alias' });
  try {
    // 真件六份里五份只有 docProps/thumbnail（jpeg 或 wmf）：写回时 docProps/*
    // 全部件移除，字节不可能出行——两条路径都不因它拒。
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="wmf" ContentType="image/x-wmf"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/thumbnail.jpeg" ContentType="image/jpeg"/></Types>');
    zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="office" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('docProps/thumbnail.jpeg', await plainImage('#dddddd', 'jpeg'));
    zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>合成缩略图正文。</w:t></w:r></w:p></w:body></w:document>');
    const thumbnailDocx = await zip.generateAsync({ type: 'nodebuffer' });
    await assert.doesNotReject(assertDocxScrubPayloadBlocked(thumbnailDocx));
    const ledger = new CodeLedger('t32-thumb'), archive = ReviewArchive.loadOrCreate(null, 't32-thumb');
    const prepared = await prepareDocumentReview(thumbnailDocx, engine, ledger, 'docx');
    assert.equal(prepared.images, undefined, 'thumbnail-only docx carries no image review');
    assert.ok(prepared.text.includes('合成缩略图正文'));
    const detection = await engine.detectText(prepared.text);
    const session = new ReviewSession({ text: prepared.text, detection, mode: 'alias', ledger, archive });
    for (const view of session.spansView().filter(v => v.status === 'active')) session.confirm(view.index);
    const rendered = await prepared.render(session.buildPlan());
    const outZip = await JSZip.loadAsync(rendered.bytes);
    assert.deepEqual(Object.keys(outZip.files).filter(n => /^docProps\//.test(n) && !outZip.files[n]!.dir), [], 'docProps parts must be stripped from the output');
    // word/media 里的 wmf：已知边界（不扩），两条路径仍具名拒绝
    const wmfInMedia = await docxWithImages([{ name: 'word/media/image1.wmf', bytes: Buffer.from('d7cdc69a00000000', 'hex') }], PARAGRAPHS);
    await assert.rejects(assertDocxScrubPayloadBlocked(wmfInMedia), /docx_payload_visual_review_required/);
  } finally { await engine.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test('票32 面板: 图片区 UI 齐备（原图/预览/框/确认）', () => {
  for (const marker of ['id="images-panel"', '看原图', '看预览', '确认本图', '恢复遮盖', '/api/image?image=']) {
    assert.ok(PANEL_HTML.includes(marker), 'panel must carry ' + marker);
  }
});
