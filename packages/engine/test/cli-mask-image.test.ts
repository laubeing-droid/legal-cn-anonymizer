// Ticket F12: the `lca mask-image` command — CLI wiring over the ticket-9
// pixel masker (scrubImageBuffer; zero new masking implementation). The ticket
// names three test faces:
//   参数解析 — flag/tuple/boxes-file parsing (usage exits are 2 and named;
//              missing files are named runtime failures, exit 1);
//   往返     — image file in → masked file out, pixel-verified roundtrips:
//              PNG interior carries the exact color and the outside stays
//              byte-identical (lossless), JPEG interior color inside the q85
//              band with ellipse corners untouched;
//   回执     — the writeback receipt is stderr's last line, parses as JSON
//              and matches the pixel truth (boxes, pixels, color, format,
//              the type-level reversible=false declaration).
// The --boxes-file wire contract is the perception-product hand-off: corner
// boxes {x0,y0,x1,y1} (what OCR/face/signature/seal/barcode detectors emit),
// ticket-9 {x,y,width,height} entries, and the receipt span wrappers
// {"box":{...}} / {"boxes":[...]} — exercised below with score/landmark-style
// extra fields present. Synthetic fixtures only (sharp-composed sheets), temp
// dirs under the OS temp dir — never real case data.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import sharp from "sharp";

const here = import.meta.dirname;
const cliPath = join(here, "..", "src", "cli", "lca.ts");

const WHITE = { r: 255, g: 255, b: 255 };
const DARK = { r: 30, g: 34, b: 40 };

const tempRoots: string[] = [];
after(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

function freshDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

/** Synthetic "document photo": white sheet + one dark content block. */
async function makeFixture(
  path: string,
  width: number,
  height: number,
  format: "png" | "jpeg",
  block: { left: number; top: number; width: number; height: number },
): Promise<void> {
  const overlay = await sharp({
    create: { width: block.width, height: block.height, channels: 3, background: DARK },
  }).png().toBuffer();
  const composed = sharp({
    create: { width, height, channels: 3, background: WHITE },
  }).composite([{ input: overlay, left: block.left, top: block.top }]);
  const bytes =
    format === "png"
      ? await composed.removeAlpha().png().toBuffer()
      : await composed.removeAlpha().jpeg({ quality: 85 }).toBuffer();
  writeFileSync(path, bytes);
}

async function decodeRaw(
  image: Uint8Array,
): Promise<{ data: Buffer; width: number; height: number; channels: number }> {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

function pixelAt(
  raw: { data: Buffer; width: number; channels: number },
  x: number,
  y: number,
): [number, number, number] {
  const index = (y * raw.width + x) * raw.channels;
  return [raw.data[index]!, raw.data[index + 1]!, raw.data[index + 2]!];
}

interface CliRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: readonly string[]): CliRun {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    input: "",
    encoding: "utf8",
    timeout: 180_000,
    env: process.env,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** The writeback receipt is stderr's last line (pdf scrub parity). */
function receiptOf(run: CliRun): Record<string, unknown> {
  const last = run.stderr.trim().split("\n").at(-1)!;
  return JSON.parse(last) as Record<string, unknown>;
}

// ─── 参数解析：usage 退出码 2 + 具名 ─────────────────────────────────────────

test("mask-image argument parsing: usage errors are exit 2 and named", async () => {
  const dir = freshDir("lca-mask-usage-");
  const png = join(dir, "sheet.png");
  await makeFixture(png, 60, 40, "png", { left: 10, top: 10, width: 20, height: 10 });

  // Missing --in / --out / any box source → usage errors.
  assert.equal(runCli(["mask-image"]).status, 2);
  assert.equal(runCli(["mask-image", "--in", png]).status, 2);
  const noBox = runCli(["mask-image", "--in", png, "--out", join(dir, "out.png")]);
  assert.equal(noBox.status, 2);
  assert.match(noBox.stderr, /at least one box/);

  // Bad tuples: wrong arity / empty element / non-numeric.
  for (const bad of ["10,10,20", "10,,20,10", "10,10,20,abc", ""]) {
    const run = runCli(["mask-image", "--in", png, "--out", join(dir, "out.png"), "--rect", bad]);
    assert.equal(run.status, 2, `tuple "${bad}" must be a usage error`);
    assert.match(run.stderr, /--rect expects/);
  }
  const badEllipse = runCli([
    "mask-image", "--in", png, "--out", join(dir, "out.png"), "--ellipse", "10,10,20",
  ]);
  assert.equal(badEllipse.status, 2);
  assert.match(badEllipse.stderr, /--ellipse expects/);

  // --boxes-file: not valid JSON → usage error; unrecognized entry → usage
  // error; bad shape value → usage error.
  const notJson = join(dir, "not-json.json");
  writeFileSync(notJson, "{oops", "utf8");
  const runNotJson = runCli([
    "mask-image", "--in", png, "--out", join(dir, "out.png"), "--boxes-file", notJson,
  ]);
  assert.equal(runNotJson.status, 2);
  assert.match(runNotJson.stderr, /not valid JSON/);

  const badEntry = join(dir, "bad-entry.json");
  writeFileSync(badEntry, JSON.stringify([{ foo: 1 }]), "utf8");
  const runBadEntry = runCli([
    "mask-image", "--in", png, "--out", join(dir, "out.png"), "--boxes-file", badEntry,
  ]);
  assert.equal(runBadEntry.status, 2);
  assert.match(runBadEntry.stderr, /neither \{x0,y0,x1,y1\} nor \{x,y,width,height\}/);

  const badShape = join(dir, "bad-shape.json");
  writeFileSync(badShape, JSON.stringify([{ x0: 1, y0: 1, x1: 5, y1: 5, shape: "circle" }]), "utf8");
  const runBadShape = runCli([
    "mask-image", "--in", png, "--out", join(dir, "out.png"), "--boxes-file", badShape,
  ]);
  assert.equal(runBadShape.status, 2);
  assert.match(runBadShape.stderr, /"shape" must be "rect" or "ellipse"/);

  // Non-numeric coordinates in a boxes-file entry → usage error.
  const stringCoord = join(dir, "string-coord.json");
  writeFileSync(stringCoord, JSON.stringify([{ x0: "10", y0: 1, x1: 5, y1: 5 }]), "utf8");
  const runStringCoord = runCli([
    "mask-image", "--in", png, "--out", join(dir, "out.png"), "--boxes-file", stringCoord,
  ]);
  assert.equal(runStringCoord.status, 2);

  // Missing files are named runtime failures (exit 1), not crashes.
  const missingIn = runCli([
    "mask-image", "--in", join(dir, "absent.png"), "--out", join(dir, "out.png"),
    "--rect", "0,0,5,5",
  ]);
  assert.equal(missingIn.status, 1);
  assert.match(missingIn.stderr, /input_not_found/);
  const missingBoxes = join(dir, "absent-boxes.json");
  const runMissingBoxes = runCli([
    "mask-image", "--in", png, "--out", join(dir, "out.png"), "--boxes-file", missingBoxes,
  ]);
  assert.equal(runMissingBoxes.status, 1);
  assert.match(runMissingBoxes.stderr, /boxes_file_not_found/);

  // Engine-level named failures ride the runtime tier (exit 1): bad color,
  // unsupported format, out-of-canvas box.
  const badColor = runCli([
    "mask-image", "--in", png, "--out", join(dir, "out.png"), "--rect", "0,0,5,5",
    "--color", "#fff",
  ]);
  assert.equal(badColor.status, 1);
  assert.match(badColor.stderr, /image_bad_color/);

  const webp = join(dir, "sheet.webp");
  writeFileSync(webp, await sharp(png).webp().toBuffer());
  const badFormat = runCli([
    "mask-image", "--in", webp, "--out", join(dir, "out.png"), "--rect", "0,0,5,5",
  ]);
  assert.equal(badFormat.status, 1);
  assert.match(badFormat.stderr, /image_unsupported_format/);

  const outsideBox = runCli([
    "mask-image", "--in", png, "--out", join(dir, "out.png"), "--rect", "500,500,5,5",
  ]);
  assert.equal(outsideBox.status, 1);
  assert.match(outsideBox.stderr, /image_bad_box:outside-canvas/);
});

// ─── 往返（PNG rect via --rect）：框内精确色值 + 框外逐字节不变 ───────────────

test("mask-image PNG rect roundtrip: exact interior, outside byte-identical, stdout silent", async () => {
  const dir = freshDir("lca-mask-png-");
  const input = join(dir, "sheet.png");
  const output = join(dir, "masked.png");
  const BLOCK = { left: 40, top: 30, width: 120, height: 40 };
  await makeFixture(input, 200, 150, "png", BLOCK);

  const run = runCli([
    "mask-image", "--in", input, "--out", output,
    "--rect", `${BLOCK.left},${BLOCK.top},${BLOCK.width},${BLOCK.height}`,
    "--color", "#204080",
  ]);
  assert.equal(run.status, 0, `stderr: ${run.stderr}`);
  assert.equal(run.stdout, "", "binary face: stdout stays empty");

  const source = await decodeRaw(await sharp(input).png().toBuffer());
  const out = await decodeRaw(new Uint8Array(readFileSync(output)));

  assert.equal(out.width, 200);
  assert.equal(out.height, 150);
  // 框内全部像素 = #204080 = (32, 64, 128)。
  for (let y = 30; y < 70; y += 1) {
    for (let x = 40; x < 160; x += 1) {
      assert.deepEqual(pixelAt(out, x, y), [32, 64, 128], `masked pixel (${x},${y})`);
    }
  }
  // 框外全部像素与源逐字节相等（PNG 无损往返）。
  for (let y = 0; y < 150; y += 1) {
    for (let x = 0; x < 200; x += 1) {
      if (x >= 40 && x < 160 && y >= 30 && y < 70) continue;
      assert.deepEqual(pixelAt(out, x, y), pixelAt(source, x, y), `outside (${x},${y})`);
    }
  }

  // 回执（stderr 最后一行 JSON）逐字段对上像素真相。
  const receipt = receiptOf(run);
  assert.equal(receipt.format, "png");
  assert.equal(receipt.width, 200);
  assert.equal(receipt.height, 150);
  assert.equal(receipt.channels, 3);
  assert.equal(receipt.space, "srgb");
  assert.equal(receipt.color, "#204080");
  assert.equal(receipt.boxesApplied, 1);
  assert.deepEqual(receipt.boxesByShape, { rect: 1, ellipse: 0 });
  assert.equal(receipt.maskedPixels, 120 * 40);
  assert.equal(receipt.jpegQuality, null);
  assert.equal(receipt.metadataStripped, true);
  assert.equal(receipt.reversible, false); // 类型级不可逆声明
});

// ─── 往返（JPEG ellipse via --ellipse）：内区带内色值 + 角不被盖 ─────────────

test("mask-image JPEG ellipse roundtrip: interior in q85 band, corners untouched", async () => {
  const dir = freshDir("lca-mask-jpg-");
  const input = join(dir, "sheet.jpg");
  const output = join(dir, "masked.jpg");
  await makeFixture(input, 240, 160, "jpeg", { left: 70, top: 50, width: 100, height: 60 });

  const run = runCli([
    "mask-image", "--in", input, "--out", output,
    "--ellipse", "60,40,120,80",
    "--color", "#FF8000", // 大写输入 → 回执归一化小写
  ]);
  assert.equal(run.status, 0, `stderr: ${run.stderr}`);

  const out = await decodeRaw(new Uint8Array(readFileSync(output)));
  const cx = 120;
  const cy = 80;
  const rx = 60;
  const ry = 40;
  // 内区（|d|≤0.6，距填充边界 ≥0.4r > 一个 DCT 块）色值落在 q85 量化带内。
  let interiorMaxDelta = 0;
  for (let y = cy - 24; y <= cy + 24; y += 1) {
    for (let x = cx - 36; x <= cx + 36; x += 1) {
      const [r, g, b] = pixelAt(out, x, y);
      interiorMaxDelta = Math.max(
        interiorMaxDelta, Math.abs(r - 255), Math.abs(g - 128), Math.abs(b - 0),
      );
    }
  }
  assert.ok(interiorMaxDelta <= 8, `ellipse interior delta ${interiorMaxDelta} exceeds q85 band`);

  // 椭圆几何：外接框角保持源像素样貌（不被矩形化覆盖）。
  const source = await decodeRaw(await sharp(input).jpeg().toBuffer());
  for (const [x, y] of [[60, 40], [179, 40], [60, 119], [179, 119]] as const) {
    const [r, g, b] = pixelAt(out, x, y);
    const [sr, sg, sb] = pixelAt(source, x, y);
    assert.ok(
      Math.abs(r - sr) <= 10 && Math.abs(g - sg) <= 10 && Math.abs(b - sb) <= 10,
      `corner (${x},${y}) must stay source-like`,
    );
  }

  const receipt = receiptOf(run);
  assert.equal(receipt.format, "jpeg");
  assert.equal(receipt.color, "#ff8000"); // 归一化小写
  assert.deepEqual(receipt.boxesByShape, { rect: 0, ellipse: 1 });
  assert.equal(receipt.jpegQuality, 85);
  assert.equal(receipt.reversible, false);
  const expected = (Math.PI / 4) * 120 * 80;
  assert.ok(
    Math.abs((receipt.maskedPixels as number) - expected) <= expected * 0.03,
    `maskedPixels ${receipt.maskedPixels} vs ellipse area ${expected.toFixed(0)}`,
  );
});

// ─── --boxes-file：感知产物对接形态（角框/票9框/回执 span 包装）驱动遮罩 ─────

test("mask-image --boxes-file: perception corner boxes, ticket-9 form, receipt span wrappers", async () => {
  const dir = freshDir("lca-mask-boxes-");
  const input = join(dir, "sheet.png");
  const output = join(dir, "masked.png");
  await makeFixture(input, 200, 160, "png", { left: 0, top: 0, width: 1, height: 1 });

  // 感知产物对接形态：一张混合框清单——
  //   角框（OCR/seal/barcode 检出原样）+ 角框椭圆 + 票9 xywh 框
  //   + face 回执 span（{box:{…}, score, landmarks}）+ OCR 回执 span（{boxes:[…]}）。
  const boxesFile = join(dir, "boxes.json");
  writeFileSync(
    boxesFile,
    JSON.stringify([
      { x0: 20, y0: 20, x1: 80, y1: 50 }, // corner rect
      { x0: 100, y0: 20, x1: 160, y1: 50, shape: "ellipse" }, // corner ellipse
      { x: 20, y: 80, width: 60, height: 30 }, // ticket-9 form
      { box: { x0: 100, y0: 80, x1: 160, y1: 110 }, score: 0.97, reversible: false }, // face span
      { boxes: [{ x0: 20, y0: 130, x1: 80, y1: 145 }], score: 0.9, start: 0, end: 12 }, // OCR span
    ]),
    "utf8",
  );

  const run = runCli([
    "mask-image", "--in", input, "--out", output, "--boxes-file", boxesFile,
  ]);
  assert.equal(run.status, 0, `stderr: ${run.stderr}`);

  const out = await decodeRaw(new Uint8Array(readFileSync(output)));
  // 五个框全部落色（各取中心像素，椭圆取内点）。
  assert.deepEqual(pixelAt(out, 50, 35), [0, 0, 0]); // corner rect（缺省黑）
  assert.deepEqual(pixelAt(out, 130, 35), [0, 0, 0]); // ellipse 内点
  assert.deepEqual(pixelAt(out, 50, 95), [0, 0, 0]); // xywh
  assert.deepEqual(pixelAt(out, 130, 95), [0, 0, 0]); // face span wrapper
  assert.deepEqual(pixelAt(out, 50, 137), [0, 0, 0]); // OCR span wrapper
  // 椭圆角不被盖（rect 化即失败）。
  assert.deepEqual(pixelAt(out, 101, 21), [255, 255, 255]);

  const receipt = receiptOf(run);
  assert.equal(receipt.boxesApplied, 5);
  assert.deepEqual(receipt.boxesByShape, { rect: 4, ellipse: 1 });
  assert.equal(receipt.color, "#000000");

  // 混排：--rect/--ellipse 与 --boxes-file 累加。
  const output2 = join(dir, "masked2.png");
  const run2 = runCli([
    "mask-image", "--in", input, "--out", output2,
    "--rect", "0,150,200,10", "--ellipse", "180,0,20,20",
    "--boxes-file", boxesFile,
  ]);
  assert.equal(run2.status, 0, `stderr: ${run2.stderr}`);
  const receipt2 = receiptOf(run2);
  assert.equal(receipt2.boxesApplied, 7);
  assert.deepEqual(receipt2.boxesByShape, { rect: 5, ellipse: 2 });
  const out2 = await decodeRaw(new Uint8Array(readFileSync(output2)));
  assert.deepEqual(pixelAt(out2, 100, 155), [0, 0, 0]); // --rect 落色
});
