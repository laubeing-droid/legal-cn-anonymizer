// Signature comparison fixture set (ticket 18, ledger A5 "视觉：手写签名").
// Deterministic procedural document pages drawn on @napi-rs/canvas — zero
// real-signature pixels (same synthetic-only rule as the ticket-17 face
// fixtures). Both comparison candidates (vendor rtdetr vs the Apache-2.0
// YOLOS-tiny export) run over this one shared set; the ground-truth boxes are
// exact stroke bounds recorded at draw time, so the detection-rate numbers in
// eval/results/signature-comparison.json are reproducible from this file.
//
// Positives cover the vendor model's own training variability axes (name
// overlap, faint/dry ink, seal co-presence, 骑缝-style small scrawl, rotated
// strokes, dense document), negatives cover text-only / seal-only / blank /
// noise pages (a seal must NOT count as a signature — classes stay separate).

import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";

export interface SignatureFixture {
  name: string;
  kind: "positive" | "negative";
  png: Uint8Array;
  /** Ground-truth signature boxes in original-image pixels (positives only). */
  gt: { x0: number; y0: number; x1: number; y1: number }[];
  note: string;
}

/** One handwriting stroke: normalized [0..1] waypoints inside a rect. */
type NormPath = [number, number][];

/** Cursive run + underline flourish (baseline fixture shape). */
const S1: NormPath[] = [
  [
    [0.0, 0.55], [0.04, 0.3], [0.08, 0.62], [0.13, 0.22], [0.18, 0.58],
    [0.24, 0.3], [0.3, 0.62], [0.35, 0.28], [0.41, 0.55], [0.47, 0.3],
    [0.53, 0.58], [0.6, 0.25], [0.66, 0.52], [0.72, 0.28], [0.79, 0.5],
    [0.86, 0.26], [0.93, 0.45], [1.0, 0.3],
  ],
  [[0.02, 0.8], [0.2, 0.74], [0.4, 0.78], [0.62, 0.72], [0.85, 0.76], [1.0, 0.7]],
];

/** Tight-loop scrawl with descender tail (small/compact fixture shape). */
const S2: NormPath[] = [
  [
    [0.05, 0.6], [0.1, 0.35], [0.05, 0.15], [0.12, 0.1], [0.18, 0.45],
    [0.14, 0.7], [0.2, 0.75], [0.26, 0.4], [0.22, 0.15], [0.3, 0.12],
    [0.36, 0.42], [0.32, 0.68], [0.38, 0.72], [0.44, 0.38], [0.4, 0.16],
    [0.48, 0.1], [0.55, 0.35], [0.52, 0.62], [0.58, 0.7], [0.66, 0.35],
    [0.62, 0.14], [0.7, 0.12], [0.78, 0.38], [0.74, 0.62], [0.82, 0.7],
    [0.9, 0.4], [0.95, 0.2], [1.0, 0.45],
  ],
  [[0.3, 0.85], [0.6, 0.82], [0.92, 0.86]],
];

/** Big sweeping scrawl (large fixture shape). */
const S3: NormPath[] = [
  [
    [0.02, 0.7], [0.1, 0.2], [0.06, 0.05], [0.16, 0.02], [0.22, 0.45],
    [0.3, 0.8], [0.38, 0.3], [0.46, 0.05], [0.54, 0.5], [0.62, 0.85],
    [0.7, 0.25], [0.78, 0.05], [0.86, 0.55], [0.94, 0.75], [1.0, 0.35],
  ],
];

interface DrawOptions {
  x: number;
  y: number;
  w: number;
  h: number;
  paths: NormPath[];
  ink?: string;
  width?: number;
  /** Rotation of the signature block around its own center (radians). */
  rotate?: number;
}

/** Draw one pen stroke as three overlapping passes (feathered edge + darker
 *  core → pen-pressure look). Returns the exact pixel bbox of the ink. */
function drawStrokes(
  ctx: SKRSContext2D,
  opts: DrawOptions,
): { x0: number; y0: number; x1: number; y1: number } {
  const ink = opts.ink ?? "#1a1f26";
  const width = opts.width ?? 5;
  const rot = opts.rotate ?? 0;
  const pts = opts.paths.map((path) =>
    path.map(([px, py]) => {
      const lx = px * opts.w - opts.w / 2;
      const ly = py * opts.h - opts.h / 2;
      const cx = opts.x + opts.w / 2;
      const cy = opts.y + opts.h / 2;
      if (rot === 0) return [cx + lx, cy + ly] as [number, number];
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      return [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos] as [number, number];
    }),
  );

  const passes: Array<[number, number]> = [
    [width, 0.55],
    [width * 0.72, 0.75],
    [width * 0.45, 0.95],
  ];
  for (const path of pts) {
    for (const [w, a] of passes) {
      ctx.save();
      ctx.globalAlpha = a;
      ctx.strokeStyle = ink;
      ctx.lineWidth = w;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(path[0]![0], path[0]![1]);
      for (let i = 1; i < path.length - 1; i += 1) {
        const mx = (path[i]![0] + path[i + 1]![0]) / 2;
        const my = (path[i]![1] + path[i + 1]![1]) / 2;
        ctx.quadraticCurveTo(path[i]![0], path[i]![1], mx, my);
      }
      const last = path[path.length - 1]!;
      ctx.lineTo(last[0], last[1]);
      ctx.stroke();
      ctx.restore();
    }
  }
  const xs = pts.flat().map((p) => p[0]);
  const ys = pts.flat().map((p) => p[1]);
  const pad = width * 0.75 + 2;
  return {
    x0: Math.round(Math.min(...xs) - pad),
    y0: Math.round(Math.min(...ys) - pad),
    x1: Math.round(Math.max(...xs) + pad),
    y1: Math.round(Math.max(...ys) + pad),
  };
}

function page(w: number, h: number, bg: string): { ctx: SKRSContext2D; png: () => Uint8Array } {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  return { ctx, png: () => new Uint8Array(canvas.toBuffer("image/png")) };
}

function textLines(
  ctx: SKRSContext2D,
  rows: Array<[string, number]>,
): void {
  ctx.fillStyle = "#2a2a2a";
  ctx.font = "28px sans-serif";
  for (const [text, y] of rows) ctx.fillText(text, 56, y);
}

/** Abstract seal: red ring + inner star + short red bars (no glyph fonts). */
function drawSeal(
  ctx: SKRSContext2D,
  cx: number,
  cy: number,
  r: number,
): void {
  ctx.save();
  ctx.strokeStyle = "#b02a2a";
  ctx.fillStyle = "#b02a2a";
  ctx.lineWidth = 7;
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  for (let i = 0; i < 5; i += 1) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
    const b = a + Math.PI / 5;
    const ax = cx + Math.cos(a) * r * 0.55;
    const ay = cy + Math.sin(a) * r * 0.55;
    const bx = cx + Math.cos(b) * r * 0.24;
    const by = cy + Math.sin(b) * r * 0.24;
    if (i === 0) ctx.moveTo(ax, ay);
    else ctx.lineTo(ax, ay);
    ctx.lineTo(bx, by);
  }
  ctx.closePath();
  ctx.fill();
  for (let i = 0; i < 3; i += 1) {
    ctx.fillRect(cx - r * 0.5, cy + r * 0.1 + i * 10, r * 1.0, 4);
  }
  ctx.restore();
}

/** The shared fixture set. Deterministic: no randomness, no clock, no fonts
 *  beyond system sans-serif for the synthetic text rows. */
export function buildSignatureFixtures(): SignatureFixture[] {
  const out: SignatureFixture[] = [];

  // P1 baseline: cursive signature bottom-right over a signature rule line.
  {
    const { ctx, png } = page(900, 1200, "#ffffff");
    textLines(
      ctx,
      [
        ["甲方：某某科技有限公司（以下简称甲方）", 90],
        ["乙方：某某建设集团有限公司", 150],
        ["经双方协商一致，就某某项目服务事宜达成如下条款。", 210],
        ["第一条 服务范围与期限：自协议签署之日起十二个月。", 270],
        ["第二条 费用与结算方式：按季度支付，逾期按日计息。", 330],
        ["第三条 保密义务：双方对履行过程中知悉的信息予以保密。", 390],
        ["第四条 违约责任：任何一方违约应赔偿对方直接损失。", 450],
        ["第五条 争议解决：协商不成，提交协议签署地人民法院。", 510],
        ["本协议一式两份，具有同等法律效力。", 570],
      ],
    );
    ctx.strokeStyle = "#555555";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(430, 1005);
    ctx.lineTo(810, 1005);
    ctx.stroke();
    ctx.fillStyle = "#2a2a2a";
    ctx.font = "22px sans-serif";
    ctx.fillText("甲方（签章）：", 430, 1060);
    ctx.fillText("2026年11月26日", 430, 1120);
    const gt = drawStrokes(ctx, { x: 430, y: 870, w: 380, h: 130, paths: S1 });
    out.push({ name: "p1-baseline", kind: "positive", png: png(), gt: [gt], note: "cursive + rule line" });
  }

  // P2 printed-name overlap (签名叠压).
  {
    const { ctx, png } = page(900, 1200, "#fbfbfb");
    textLines(ctx, [["委托人：张某（身份证略）", 90], ["受托人：某某律师事务所", 150], ["授权事项：代为签收法律文书。", 210], ["委托期限：至本案审结之日止。", 270]]);
    const gt = drawStrokes(ctx, { x: 480, y: 880, w: 340, h: 120, paths: S1 });
    ctx.fillStyle = "#101010";
    ctx.font = "34px sans-serif";
    ctx.fillText("张某某", 560, 970); // printed over the ink
    out.push({ name: "p2-name-overlap", kind: "positive", png: png(), gt: [gt], note: "printed name overlaps ink" });
  }

  // P3 faint dry-ink on a smaller page.
  {
    const { ctx, png } = page(720, 960, "#f5f4f1");
    textLines(ctx, [["回执编号：2026-1126-01", 80], ["领取人签字：", 860]]);
    const gt = drawStrokes(ctx, { x: 240, y: 820, w: 300, h: 100, paths: S1, ink: "#7d8894", width: 4 });
    out.push({ name: "p3-faint-ink", kind: "positive", png: png(), gt: [gt], note: "faint gray-blue ink" });
  }

  // P4 small compact scrawl (骑缝/小签名).
  {
    const { ctx, png } = page(900, 1200, "#ffffff");
    textLines(ctx, [["编号：HT-2026-0331", 90], ["确认栏（签字）：", 1000]]);
    const gt = drawStrokes(ctx, { x: 600, y: 950, w: 150, h: 72, paths: S2, width: 4 });
    out.push({ name: "p4-small-scrawl", kind: "positive", png: png(), gt: [gt], note: "small compact scrawl" });
  }

  // P5 large sweeping scrawl on an A4-ish page.
  {
    const { ctx, png } = page(1240, 1754, "#ffffff");
    for (let y = 100; y < 1500; y += 64) {
      ctx.fillStyle = "#333333";
      ctx.font = "30px sans-serif";
      ctx.fillText("……合同条款……双方权利义务……签署页……", 70, y);
    }
    const gt = drawStrokes(ctx, { x: 300, y: 1520, w: 560, h: 170, paths: S3, width: 7 });
    out.push({ name: "p5-large-scrawl", kind: "positive", png: png(), gt: [gt], note: "large sweep, A4 page" });
  }

  // P6 gray scan look with vertical streaks.
  {
    const { ctx, png } = page(1000, 1400, "#d6d6d6");
    for (let x = 0; x < 1000; x += 7) {
      ctx.fillStyle = x % 14 === 0 ? "#cfcfcf" : "#dedede";
      ctx.fillRect(x, 0, 4, 1400);
    }
    textLines(ctx, [["收件登记表", 90], ["经办人：", 1300]]);
    const gt = drawStrokes(ctx, { x: 260, y: 1240, w: 360, h: 120, paths: S1, ink: "#14181f" });
    out.push({ name: "p6-gray-scan", kind: "positive", png: png(), gt: [gt], note: "gray scan background" });
  }

  // P7 seal co-present — GT covers ONLY the signature (seal is a different class).
  {
    const { ctx, png } = page(900, 1200, "#ffffff");
    textLines(ctx, [["某某公司合同专用章（示例）", 90], ["签署栏：", 570]]);
    drawSeal(ctx, 210, 950, 88);
    const gt = drawStrokes(ctx, { x: 430, y: 880, w: 370, h: 125, paths: S1 });
    out.push({ name: "p7-seal-plus-signature", kind: "positive", png: png(), gt: [gt], note: "seal left, signature right; GT = signature only" });
  }

  // P8 rotated signature block.
  {
    const { ctx, png } = page(900, 1200, "#fdfdfd");
    textLines(ctx, [["附件一：送达回证", 90], ["受送达人签名：", 1070]]);
    const gt = drawStrokes(ctx, { x: 300, y: 900, w: 360, h: 120, paths: S1, rotate: (4 * Math.PI) / 180 });
    out.push({ name: "p8-rotated", kind: "positive", png: png(), gt: [gt], note: "signature rotated 4°" });
  }

  // P9 two signing spots on one page (GT ×2).
  {
    const { ctx, png } = page(1100, 1400, "#ffffff");
    textLines(ctx, [["甲方（签字）：", 400], ["乙方（签字）：", 1240]]);
    const gt1 = drawStrokes(ctx, { x: 300, y: 260, w: 380, h: 120, paths: S1 });
    const gt2 = drawStrokes(ctx, { x: 480, y: 1100, w: 380, h: 120, paths: S2, width: 5 });
    out.push({ name: "p9-two-signatures", kind: "positive", png: png(), gt: [gt1, gt2], note: "two signing spots" });
  }

  // P10 dense document with a table grid.
  {
    const { ctx, png } = page(900, 1200, "#ffffff");
    textLines(ctx, [["费用明细表", 90]]);
    ctx.strokeStyle = "#444444";
    ctx.lineWidth = 1.5;
    for (let r = 0; r <= 6; r += 1) {
      const y = 130 + r * 70;
      ctx.beginPath();
      ctx.moveTo(60, y);
      ctx.lineTo(840, y);
      ctx.stroke();
    }
    for (let c = 0; c <= 4; c += 1) {
      const x = 60 + c * 195;
      ctx.beginPath();
      ctx.moveTo(x, 130);
      ctx.lineTo(x, 550);
      ctx.stroke();
    }
    ctx.fillStyle = "#2a2a2a";
    ctx.font = "24px sans-serif";
    for (let r = 0; r < 6; r += 1) {
      for (let c = 0; c < 4; c += 1) {
        ctx.fillText("项目", 80 + c * 195, 170 + r * 70);
      }
    }
    const gt = drawStrokes(ctx, { x: 520, y: 980, w: 320, h: 110, paths: S2, width: 5 });
    out.push({ name: "p10-dense-table", kind: "positive", png: png(), gt: [gt], note: "table grid + compact scrawl" });
  }

  // N1 text-only page.
  {
    const { ctx, png } = page(900, 1200, "#ffffff");
    textLines(ctx, [
      ["通知：请于收到本函之日起十五日内提出异议。", 120],
      ["逾期未提出的，视为同意上述安排。", 200],
      ["特此通知。", 280],
      ["某某单位  2026年11月26日", 360],
      ["地址：某某市某某区某某路某某号", 440],
      ["联系电话：000-0000-0000", 520],
    ]);
    out.push({ name: "n1-text-only", kind: "negative", png: png(), gt: [], note: "text page, no ink, no seal" });
  }

  // N2 seal-only page (seal must not count as a signature).
  {
    const { ctx, png } = page(900, 1200, "#ffffff");
    textLines(ctx, [["某某公司合同专用章（示例）", 90], ["（本页无手写签名）", 570]]);
    drawSeal(ctx, 450, 950, 100);
    out.push({ name: "n2-seal-only", kind: "negative", png: png(), gt: [], note: "seal present, signature absent" });
  }

  // N3 blank page.
  {
    const { png } = page(800, 600, "#ffffff");
    out.push({ name: "n3-blank", kind: "negative", png: png(), gt: [], note: "blank" });
  }

  // N4 seeded noise texture.
  {
    const canvas = createCanvas(640, 480);
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(640, 480);
    let seed = 20261126;
    for (let i = 0; i < img.data.length; i += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      img.data[i] = (seed >> 16) & 0xff;
    }
    ctx.putImageData(img, 0, 0);
    out.push({
      name: "n4-noise",
      kind: "negative",
      png: new Uint8Array(canvas.toBuffer("image/png")),
      gt: [],
      note: "seeded noise",
    });
  }

  return out;
}

// Dump entry (fixture review / external probes):
//   node eval/signature-fixtures.ts --dump <dir>
{
  const dirIdx = process.argv.indexOf("--dump");
  if (dirIdx !== -1 && process.argv[dirIdx + 1]) {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = process.argv[dirIdx + 1]!;
    mkdirSync(dir, { recursive: true });
    for (const f of buildSignatureFixtures()) {
      writeFileSync(`${dir}/${f.name}.png`, f.png);
      const gts = f.gt.map((g) => `${g.x0},${g.y0},${g.x1},${g.y1}`).join(" ");
      console.log(`${f.name}\t${f.kind}\t${gts || "-"}`);
    }
  }
}
