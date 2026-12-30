// Seal fixture set (ticket 19, ledger A6 "视觉：印章"). Deterministic
// procedural document pages drawn on @napi-rs/canvas — zero real-seal pixels
// (same synthetic-only rule as the ticket-17/18 perception fixtures). The
// ground-truth seal discs are exact circle bounds recorded at draw time, so
// the acceptance numbers are reproducible from this file.
//
// Positives cover the shape axes a legal-document seal takes (double-ring
// company seal with text, ring-only round stamp, two seals on one page,
// seal over printed text); negatives cover text-only / blank / seeded noise
// (a printed-text page must NOT count as a seal).

import { fileURLToPath } from "node:url";
import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";

// Use the shipped Chinese glyphs even on a fresh host without CJK fonts.
// Otherwise missing-glyph boxes change both the ink geometry and OCR input.
const fixtureFont = fileURLToPath(new URL("../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", import.meta.url));
if (!GlobalFonts.registerFromPath(fixtureFont, "NotoSansSC")) throw new Error("seal_fixture_font_missing");

export interface SealFixture {
  name: string;
  kind: "positive" | "negative";
  png: Uint8Array;
  /** Ground-truth seal bounding boxes in original-image pixels (positives). */
  gt: { x0: number; y0: number; x1: number; y1: number }[];
  note: string;
}

interface SealSpec {
  cx: number;
  cy: number;
  r: number;
  color?: string;
  text?: boolean;
  star?: boolean;
  inner?: boolean;
}

/** Draw one seal; returns the exact outer bounds (stroke inclusive). */
function drawSeal(ctx: SKRSContext2D, spec: SealSpec): { x0: number; y0: number; x1: number; y1: number } {
  const color = spec.color ?? "#c8202a";
  ctx.strokeStyle = color;
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(spec.cx, spec.cy, spec.r, 0, Math.PI * 2);
  ctx.stroke();
  if (spec.inner) {
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(spec.cx, spec.cy, spec.r - 12, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  if (spec.text) {
    ctx.font = "26px NotoSansSC";
    ctx.textAlign = "center";
    ctx.fillText("某某股份有限公司", spec.cx, spec.cy - 40);
    ctx.fillText("合同专用章", spec.cx, spec.cy + 60);
  }
  if (spec.star) {
    ctx.font = "40px NotoSansSC";
    ctx.textAlign = "center";
    ctx.fillText("★", spec.cx, spec.cy + 15);
  }
  const half = spec.r + 4; // stroke width / 2
  return {
    x0: spec.cx - half,
    y0: spec.cy - half,
    x1: spec.cx + half,
    y1: spec.cy + half,
  };
}

function page(): { canvas: ReturnType<typeof createCanvas>; ctx: SKRSContext2D } {
  const canvas = createCanvas(900, 1200);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 900, 1200);
  return { canvas, ctx };
}

function docText(ctx: SKRSContext2D, lines: readonly string[]): void {
  ctx.fillStyle = "#111418";
  ctx.font = "22px NotoSansSC";
  ctx.textAlign = "left";
  lines.forEach((line, i) => {
    ctx.fillText(line, 60, 120 + i * 44);
  });
}

/** Seeded PRNG (mulberry32) — the noise fixture must stay deterministic. */
function seededNoise(ctx: SKRSContext2D, w: number, h: number): void {
  let seed = 0x19_73_92_9d;
  const next = (): number => {
    seed |= 0;
    seed = (seed + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < 4000; i += 1) {
    const v = Math.floor(next() * 160 + 40);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(Math.floor(next() * w), Math.floor(next() * h), 2, 2);
  }
}

export async function buildSealFixtures(): Promise<SealFixture[]> {
  const fixtures: SealFixture[] = [];

  {
    const { canvas, ctx } = page();
    docText(ctx, ["房屋租赁合同", "甲方：某某置业有限公司", "乙方：张三"]);
    const gt = drawSeal(ctx, { cx: 650, cy: 300, r: 110, text: true, star: true, inner: true });
    fixtures.push({
      name: "p1-baseline",
      kind: "positive",
      png: new Uint8Array(await canvas.encode("png")),
      gt: [gt],
      note: "double-ring red company seal (name + star + title) over a text page",
    });
  }
  {
    const { canvas, ctx } = page();
    const gt = drawSeal(ctx, { cx: 650, cy: 300, r: 110 });
    fixtures.push({
      name: "p2-ring-only",
      kind: "positive",
      png: new Uint8Array(await canvas.encode("png")),
      gt: [gt],
      note: "single red ring, no text",
    });
  }
  {
    const { canvas, ctx } = page();
    docText(ctx, ["收据", "今收到租金人民币贰仟元整。"]);
    const gtA = drawSeal(ctx, { cx: 650, cy: 300, r: 110, text: true, star: true, inner: true });
    const gtB = drawSeal(ctx, { cx: 250, cy: 850, r: 90, text: true, star: true });
    fixtures.push({
      name: "p3-two-seals",
      kind: "positive",
      png: new Uint8Array(await canvas.encode("png")),
      gt: [gtA, gtB],
      note: "two seals on one page (both must be matched)",
    });
  }
  {
    const { canvas, ctx } = page();
    docText(ctx, ["合同专用章使用登记表", "编号：HT-2024-011"]);
    const gt = drawSeal(ctx, { cx: 430, cy: 620, r: 110, text: true, star: true, inner: true });
    ctx.fillStyle = "#111418";
    ctx.font = "22px NotoSansSC";
    ctx.fillText("经办人：李四", 100, 640);
    ctx.fillText("日期：2024-11-20", 100, 680);
    fixtures.push({
      name: "p4-seal-over-text",
      kind: "positive",
      png: new Uint8Array(await canvas.encode("png")),
      gt: [gt],
      note: "seal beside printed text lines (page must yield the seal region)",
    });
  }
  {
    const { canvas, ctx } = page();
    docText(ctx, [
      "甲方：某某置业有限公司",
      "统一社会信用代码：91110108MA01T7G88X",
      "联系电话：13800138000",
      "身份证号：110105199003074210",
    ]);
    fixtures.push({
      name: "n1-text-only",
      kind: "negative",
      png: new Uint8Array(await canvas.encode("png")),
      gt: [],
      note: "printed-text page, no seal",
    });
  }
  {
    const { canvas, ctx } = page();
    void ctx;
    fixtures.push({
      name: "n2-blank",
      kind: "negative",
      png: new Uint8Array(await canvas.encode("png")),
      gt: [],
      note: "blank white page",
    });
  }
  {
    const { canvas, ctx } = page();
    seededNoise(ctx, 900, 1200);
    fixtures.push({
      name: "n3-noise",
      kind: "negative",
      png: new Uint8Array(await canvas.encode("png")),
      gt: [],
      note: "seeded speckle noise page",
    });
  }
  return fixtures;
}
