// Seal detection over the official PaddleOCR PP-OCRv4_mobile_seal_det ONNX
// (ticket 19, ledger A6 "视觉：印章"; upstream Apache-2.0, converted once on
// the model line Paddle-inference → ONNX via paddle2onnx). No vendor code.
//
// Inference contract — pinned from the model's own inference.yml plus the
// upstream PaddleX 3.7 seal_text_detection runner (staged upstream refs):
//   preprocess = resize_image_type2 (the resize_long branch the seal module
//                actually constructs in PaddleX): long side → 736, round up
//                to the /128 stride; channels BGR (DecodeImage img_mode=BGR),
//                scale 1/255, ImageNet mean/std positionally, CHW;
//   postprocess = DBPostProcess box_type=poly 口径: binarize prob map at
//                thresh 0.2 → boundary loops → approxPolyDP (epsilon =
//                0.002 × arcLength) → per-loop mean prob inside the filled
//                polygon (box_score_fast 口径, gate box_thresh 0.6) →
//                polygon unclip offset d = area × unclip_ratio / perimeter
//                (round joins; hole loops offset toward their interior per
//                the Clipper orientation rule) → minAreaRect min side ≥
//                min_size + 2 → map back to source pixels.
//
// Geometry notes (declared honestly): outer loops are traced over foreground
// pixel centers (8-connected, Moore tracing) and hole loops over the enclosed
// background region's pixel centers — the hole loop sits ≤1px inside cv2's
// fg-side hole contour, which does not move gates or masks materially. The
// unclip offset is a direct round-join polygon offset; a self-intersecting
// offset result drops the contour (the upstream branch where Clipper returns
// >1 polygon is skipped there too).

import sharp from "sharp";
import type * as OrtTypes from "onnxruntime-node";
import { loadOrt } from "../ner/inference.ts";
import { resolveSealModel, SealModelUnavailableError, type SealModelSource } from "./models.ts";

export { SealModelUnavailableError };

export type Point = { x: number; y: number };

/** One decoded seal region: expanded polygon + its axis-aligned box, in
 *  original-image pixels. */
export interface SealRegion {
  polygon: Point[];
  bbox: { x0: number; y0: number; x1: number; y1: number };
  /** Mean prob inside the pre-unclip polygon (DB box_score_fast 口径). */
  score: number;
  /** Effective unclip delta actually applied, in source pixels (the
   *  configured delta halves down when a noisy contour makes the full
   *  round-join offset self-intersect; 0 = fallback to the plain polygon). */
  unclipDelta: number;
}

export interface SealDetectOptions {
  /** Prob-map binarization threshold (model inference.yml PostProcess). */
  thresh: number;
  /** Per-loop mean-prob gate (model inference.yml PostProcess). */
  boxThresh: number;
  /** Polygon expansion coefficient (model inference.yml PostProcess). */
  unclipRatio: number;
  maxCandidates: number;
  /** Long-side resize target (upstream resize_long for the seal module). */
  limitSideLen: number;
}

export const SEAL_DETECT_DEFAULTS: SealDetectOptions = {
  thresh: 0.2,
  boxThresh: 0.6,
  unclipRatio: 0.5,
  maxCandidates: 1000,
  limitSideLen: 736,
};

const SEAL_MEAN = [0.485, 0.456, 0.406];
const SEAL_STD = [0.229, 0.224, 0.225];
const STRIDE = 128; // upstream resize_image_type2 max_stride
const MIN_SIZE = 3; // upstream DBPostProcess.min_size

export interface SealDetectResult {
  width: number;
  height: number;
  regions: SealRegion[];
  timings: { decodeMs: number; inferMs: number };
}

export class SealSession {
  private readonly source: SealModelSource;
  private readonly session: OrtTypes.InferenceSession;

  private constructor(source: SealModelSource, session: OrtTypes.InferenceSession) {
    this.source = source;
    this.session = session;
  }

  static async create(options: { modelsDir?: string } = {}): Promise<SealSession> {
    const source = await resolveSealModel(options);
    const ort = await loadOrt();
    const session = await ort.InferenceSession.create(source.files.model, { intraOpNumThreads: 1, interOpNumThreads: 1 });
    return new SealSession(source, session);
  }

  get modelOrigin(): SealModelSource["origin"] {
    return this.source.origin;
  }

  /** Detect seal regions in one image. Polygons in original pixels. */
  async detect(
    input: Uint8Array,
    options: Partial<SealDetectOptions> = {},
  ): Promise<SealDetectResult> {
    const opts = { ...SEAL_DETECT_DEFAULTS, ...options };
    const decodeStart = performance.now();
    const meta = await sharp(input).metadata();
    const width = meta.width;
    const height = meta.height;
    if (width === undefined || height === undefined) {
      throw new Error("seal_image_unreadable");
    }
    if (meta.depth !== undefined && meta.depth !== "uchar") {
      throw new Error(`seal_image_unsupported_depth:${String(meta.depth)}`);
    }

    // resize_image_type2: long side → limitSideLen, round up to /128.
    const ratio = opts.limitSideLen / Math.max(width, height);
    let rh = Math.round(height * ratio);
    let rw = Math.round(width * ratio);
    if (rh === height && rw === width) {
      rh = height;
      rw = width;
    }
    rh = Math.max(STRIDE, Math.ceil(rh / STRIDE) * STRIDE);
    rw = Math.max(STRIDE, Math.ceil(rw / STRIDE) * STRIDE);

    const { data, info } = await sharp(input)
      .removeAlpha()
      .toColourspace("srgb")
      .resize(rw, rh, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) throw new Error("seal_image_unsupported_channels");
    // DecodeImage img_mode=BGR: swap RGB → BGR, normalize positionally.
    const plane = rh * rw;
    const chw = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i += 1) {
      const b = data[i * 3 + 2]! / 255;
      const g = data[i * 3 + 1]! / 255;
      const r = data[i * 3]! / 255;
      chw[i] = (b - SEAL_MEAN[0]!) / SEAL_STD[0]!;
      chw[plane + i] = (g - SEAL_MEAN[1]!) / SEAL_STD[1]!;
      chw[2 * plane + i] = (r - SEAL_MEAN[2]!) / SEAL_STD[2]!;
    }
    const decodeMs = performance.now() - decodeStart;

    const inferStart = performance.now();
    const ort = await loadOrt();
    const out = await this.session.run({
      [this.session.inputNames[0]!]: new ort.Tensor("float32", chw, [1, 3, rh, rw]),
    });
    const inferMs = performance.now() - inferStart;

    const probName = this.session.outputNames[0]!;
    const prob = out[probName]!;
    const dims = prob.dims as number[];
    if (dims.length !== 4 || dims[1] !== 1) {
      throw new Error(`seal_model_bad_output:${probName}`);
    }
    const pmH = dims[2]!;
    const pmW = dims[3]!;
    const regions = decodePolygons(
      prob.data as Float32Array,
      pmH,
      pmW,
      width,
      height,
      opts,
    );
    return { width, height, regions, timings: { decodeMs, inferMs } };
  }

  async dispose(): Promise<void> {
    await this.session.release();
  }
}

// ---------------------------------------------------------------------------
// Loop tracing: outer loops over fg pixel centers (Moore, 8-conn) + hole
// loops over enclosed bg regions (flood fill from the canvas border misses
// them; their pixel-center outlines are the hole loops).
// ---------------------------------------------------------------------------

/** Moore-neighbor boundary trace of one connected region (8-conn, clockwise
 *  in image coords), returning pixel centers. Guards with a step cap. */
function traceOuterLoop(bin: Uint8Array, w: number, h: number, startIdx: number, visited: Uint8Array): Point[] {
  const isFg = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < w && y < h && bin[y * w + x] === 1;
  // Clockwise neighbor order starting from W (backtrack enters going E).
  const NB: [number, number][] = [
    [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1],
  ];
  const sx = startIdx % w;
  const sy = Math.floor(startIdx / w);
  const loop: Point[] = [];
  let cx = sx;
  let cy = sy;
  // backtrack = west neighbor of start
  let bx = sx - 1;
  let by = sy;
  let steps = 0;
  const cap = 4 * w * h + 8;
  do {
    visited[cy * w + cx] = 1;
    loop.push({ x: cx, y: cy });
    // find the neighbor index of (bx,by) around (cx,cy), scan clockwise from it
    let dir = NB.findIndex(([dx, dy]) => dx === bx - cx && dy === by - cy);
    if (dir < 0) dir = 0;
    let found = false;
    for (let k = 1; k <= 8; k += 1) {
      const [dx, dy] = NB[(dir + k) % 8]!;
      const nx = cx + dx;
      const ny = cy + dy;
      if (isFg(nx, ny)) {
        bx = cx + NB[(dir + k - 1) % 8]![0]!;
        by = cy + NB[(dir + k - 1) % 8]![1]!;
        cx = nx;
        cy = ny;
        found = true;
        break;
      }
    }
    if (!found) break; // isolated pixel
    steps += 1;
  } while (!(cx === sx && cy === sy) && steps < cap);
  return loop;
}

interface TracedLoop {
  points: Point[];
  area: number; // signed area in prob-map coords
}

/** All boundary loops of the binarized prob map: one outer loop per
 *  8-connected fg component + one loop per enclosed background region. */
function traceLoops(bin: Uint8Array, w: number, h: number): TracedLoop[] {
  const loops: TracedLoop[] = [];
  const comp = new Int32Array(w * h).fill(-1);
  const find = (a: number): number => {
    while (comp[a] !== a) {
      comp[a] = comp[comp[a]!]!;
      a = comp[a]!;
    }
    return a;
  };
  const comps: number[][] = [];
  for (let i = 0; i < w * h; i += 1) {
    if (bin[i] !== 1) continue;
    comp[i] = i;
    const x = i % w;
    const y = Math.floor(i / w);
    for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0]] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (bin[j] !== 1) continue;
      const ra = find(i);
      const rb = find(j);
      if (ra !== rb) comp[rb] = ra;
    }
  }
  const byRoot = new Map<number, number[]>();
  for (let i = 0; i < w * h; i += 1) {
    if (bin[i] !== 1) continue;
    const root = find(i);
    const arr = byRoot.get(root);
    if (arr === undefined) byRoot.set(root, [i]);
    else arr.push(i);
  }
  const traced = new Uint8Array(w * h);
  for (const pixels of byRoot.values()) {
    const start = pixels[0]!;
    const loop = traceOuterLoop(bin, w, h, start, traced);
    if (loop.length >= 3) loops.push({ points: loop, area: signedArea(loop) });
  }

  // Hole loops: background regions not reachable from the canvas border
  // (4-connected bg flood fill), traced over their own pixel centers.
  const bgComp = new Int32Array(w * h).fill(-1);
  const bgFind = (a: number): number => {
    while (bgComp[a] !== a) {
      bgComp[a] = bgComp[bgComp[a]!]!;
      a = bgComp[a]!;
    }
    return a;
  };
  const borderRoots = new Set<number>();
  for (let i = 0; i < w * h; i += 1) {
    if (bin[i] === 1) continue;
    bgComp[i] = i;
    const x = i % w;
    const y = Math.floor(i / w);
    for (const [dx, dy] of [[0, -1], [-1, 0]] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0) {
        borderRoots.add(bgFind(i));
        continue;
      }
      const j = ny * w + nx;
      if (bin[j] === 1) continue;
      const ra = bgFind(i);
      const rb = bgFind(j);
      if (ra !== rb) {
        bgComp[rb] = ra;
        if (borderRoots.has(rb)) {
          borderRoots.delete(rb);
          borderRoots.add(ra);
        }
      }
    }
    if (x === w - 1 || y === h - 1) borderRoots.add(bgFind(i));
  }
  const bgByRoot = new Map<number, number[]>();
  for (let i = 0; i < w * h; i += 1) {
    if (bin[i] === 1) continue;
    const root = bgFind(i);
    if (borderRoots.has(root)) continue;
    const arr = bgByRoot.get(root);
    if (arr === undefined) bgByRoot.set(root, [i]);
    else arr.push(i);
  }
  // Trace each hole region's outline with the same Moore tracer by inverting
  // the roles: hole cells act as the traced region (visited bookkeeping must
  // not collide with the fg pass — separate flag array).
  for (const pixels of bgByRoot.values()) {
    const holeBin = new Uint8Array(w * h);
    for (const i of pixels) holeBin[i] = 1;
    const holeVisited = new Uint8Array(w * h);
    const loop = traceOuterLoop(holeBin, w, h, pixels[0]!, holeVisited);
    if (loop.length >= 3) loops.push({ points: loop, area: signedArea(loop) });
  }
  return loops;
}

// ---------------------------------------------------------------------------
// Polygon math (approxPolyDP / box_score_fast / unclip / minAreaRect 口径)
// ---------------------------------------------------------------------------

function signedArea(poly: readonly Point[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function perimeter(poly: readonly Point[]): number {
  let len = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    len += Math.hypot(q.x - p.x, q.y - p.y);
  }
  return len;
}

/** Even-odd point-in-polygon test for one pixel center. */
function pointInPolygon(px: number, py: number, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > py !== b.y > py) {
      const t = (py - a.y) / (b.y - a.y);
      const cx = a.x + t * (b.x - a.x);
      if (px < cx) inside = !inside;
    }
  }
  return inside;
}

/** Mean prob inside the filled polygon (DBPostProcess.box_score_fast 口径). */
function boxScore(prob: Float32Array, pmW: number, pmH: number, poly: readonly Point[]): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const x0 = Math.max(0, Math.floor(minX));
  const x1 = Math.min(pmW - 1, Math.ceil(maxX));
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(pmH - 1, Math.ceil(maxY));
  let sum = 0;
  let count = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (!pointInPolygon(x + 0.5, y + 0.5, poly)) continue;
      sum += prob[y * pmW + x]!;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

/** Douglas–Peucker simplification of a closed loop (approxPolyDP 口径). */
function approxPolyDp(loop: readonly Point[], epsilon: number): Point[] {
  if (loop.length < 4) return [...loop];
  // Anchor on the point farthest from loop[0] (perimeter split like cv2's
  // closed handling), then DP each chain and join.
  let a = 1;
  let maxD = -1;
  for (let i = 1; i < loop.length; i += 1) {
    const d = Math.hypot(loop[i]!.x - loop[0]!.x, loop[i]!.y - loop[0]!.y);
    if (d > maxD) {
      maxD = d;
      a = i;
    }
  }
  let b = (a + Math.floor(loop.length / 2)) % loop.length;
  if (b === a) b = (a + 1) % loop.length;
  const first = dpChain(loop, a, b, epsilon);
  const second = dpChain(loop, b, a, epsilon);
  return [loop[a]!, ...first, loop[b]!, ...second];
}

function dpChain(loop: readonly Point[], from: number, to: number, epsilon: number): Point[] {
  // Build the index chain from→to (wrapping), then recurse.
  const idx: number[] = [];
  let i = from;
  while (i !== to) {
    idx.push(i);
    i = (i + 1) % loop.length;
  }
  idx.push(to);
  const out: Point[] = [];
  const rec = (lo: number, hi: number): void => {
    if (hi <= lo + 1) return;
    const s = loop[idx[lo]!]!;
    const e = loop[idx[hi]!]!;
    const ex = e.x - s.x;
    const ey = e.y - s.y;
    const len = Math.hypot(ex, ey) || 1;
    let best = -1;
    let split = -1;
    for (let k = lo + 1; k < hi; k += 1) {
      const p = loop[idx[k]!]!;
      const d = Math.abs((p.x - s.x) * ey - (p.y - s.y) * ex) / len;
      if (d > best) {
        best = d;
        split = k;
      }
    }
    if (best <= epsilon || split < 0) return;
    rec(lo, split);
    out.push(loop[idx[split]!]!);
    rec(split, hi);
  };
  rec(0, idx.length - 1);
  return out;
}

/** Round-join polygon offset. delta > 0 expands a positive-shoelace loop
 *  outward; delta < 0 offsets toward the loop interior (Clipper orientation
 *  rule). Convex corners join with an arc; concave corners trim to the
 *  intersection of the two offset lines (what Clipper's self-intersection
 *  resolution trims down to). Returns null when the result degenerates or
 *  still self-intersects (the upstream branch where Clipper returns >1
 *  polygon is skipped there too). */
function offsetPolygon(poly: readonly Point[], delta: number): Point[] | null {
  const n = poly.length;
  if (n < 3 || delta === 0) return null;
  // Outward normal per edge (positive-shoelace, image-coords 口径):
  // edge dir (dx,dy) → outward (dy,-dx)/len × delta.
  const normals: Point[] = [];
  const dirs: Point[] = [];
  for (let i = 0; i < n; i += 1) {
    const p = poly[i]!;
    const q = poly[(i + 1) % n]!;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const len = Math.hypot(dx, dy) || 1;
    normals.push({ x: (dy / len) * delta, y: (-dx / len) * delta });
    dirs.push({ x: dx / len, y: dy / len });
  }
  const out: Point[] = [];
  const arcSteps = 12;
  for (let i = 0; i < n; i += 1) {
    const prev = (i - 1 + n) % n;
    const cur = poly[i]!;
    const e1 = dirs[prev]!;
    const e2 = dirs[i]!;
    const cross = e1.x * e2.y - e1.y * e2.x;
    if (cross * delta > 0) {
      // Corner bends toward the offset side: round join arc from the previous
      // edge's offset point to the current edge's offset point around cur.
      const a1 = { x: cur.x + normals[prev]!.x, y: cur.y + normals[prev]!.y };
      const a2 = { x: cur.x + normals[i]!.x, y: cur.y + normals[i]!.y };
      const ang1 = Math.atan2(a1.y - cur.y, a1.x - cur.x);
      const ang2 = Math.atan2(a2.y - cur.y, a2.x - cur.x);
      let sweep = ang2 - ang1;
      while (sweep <= -Math.PI) sweep += 2 * Math.PI;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      const steps = Math.max(2, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * arcSteps));
      for (let s = 0; s <= steps; s += 1) {
        const t = s / steps;
        const ang = ang1 + sweep * t;
        out.push({
          x: cur.x + Math.cos(ang) * Math.abs(delta),
          y: cur.y + Math.sin(ang) * Math.abs(delta),
        });
      }
    } else {
      // Concave corner: trim to the intersection of the two offset lines.
      const a = { x: cur.x + normals[prev]!.x, y: cur.y + normals[prev]!.y };
      const b = { x: cur.x + normals[i]!.x, y: cur.y + normals[i]!.y };
      const denom = e1.x * e2.y - e1.y * e2.x;
      if (Math.abs(denom) < 1e-12) {
        out.push(b); // near-parallel offset lines: take the current edge point
      } else {
        const t = ((b.x - a.x) * e2.y - (b.y - a.y) * e2.x) / denom;
        out.push({ x: a.x + e1.x * t, y: a.y + e1.y * t });
      }
    }
  }
  if (out.length < 3) return null;
  if (selfIntersects(out)) return null;
  return out;
}

function selfIntersects(poly: readonly Point[]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue; // shared vertex neighbors
      if (segCross(poly[i]!, poly[(i + 1) % n]!, poly[j]!, poly[(j + 1) % n]!)) {
        return true;
      }
    }
  }
  return false;
}

function segCross(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  const d1 = cross3(b1, b2, a1);
  const d2 = cross3(b1, b2, a2);
  const d3 = cross3(a1, a2, b1);
  const d4 = cross3(a1, a2, b2);
  return (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  );
}

function cross3(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** Minimum-area enclosing rectangle via hull-edge projections — min side of
 *  the rotated box (minAreaRect 口径 min(w, h)). */
function minRectMinSide(poly: readonly Point[]): number {
  const pts = [...poly].sort((p, q) => p.x - q.x || p.y - q.y);
  const cross = (o: Point, a: Point, b: Point): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  if (hull.length < 3) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of poly) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    return Math.min(maxX - minX, maxY - minY);
  }
  let best = Infinity;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of hull) {
      const u = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len;
      const v = ((p.x - a.x) * -dy + (p.y - a.y) * dx) / len;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    best = Math.min(best, maxU - minU, maxV - minV);
  }
  return best;
}

// ---------------------------------------------------------------------------
// Full decode
// ---------------------------------------------------------------------------

function decodePolygons(
  prob: Float32Array,
  pmH: number,
  pmW: number,
  srcW: number,
  srcH: number,
  opts: SealDetectOptions,
): SealRegion[] {
  const n = pmH * pmW;
  const bin = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) bin[i] = prob[i]! > opts.thresh ? 1 : 0;

  const loops = traceLoops(bin, pmW, pmH);
  const widthScale = srcW / pmW;
  const heightScale = srcH / pmH;

  interface Candidate {
    polygon: Point[];
    bbox: { x0: number; y0: number; x1: number; y1: number };
    score: number;
    unclipDelta: number;
  }
  const candidates: Candidate[] = [];
  for (const loop of loops) {
    if (candidates.length >= opts.maxCandidates) break;
    const dense = loop.points;
    if (dense.length < 4) continue;
    const points = approxPolyDp(dense, 0.002 * perimeter(dense));
    if (points.length < 4) continue;
    const score = boxScore(prob, pmW, pmH, points);
    if (opts.boxThresh > score) continue;

    const area = signedArea(points);
    if (area === 0) continue;
    const delta = (Math.abs(area) * opts.unclipRatio) / perimeter(points);
    // Clipper orientation rule: positive-shoelace loops expand outward,
    // negative (hole-boundary) loops offset toward their interior. On noisy
    // contours the full delta can make the round-join offset self-intersect
    // (delta above local feature size) — halve down before falling back to
    // the plain polygon, so a detected seal is never dropped by geometry
    // noise alone.
    let effectiveDelta = area > 0 ? delta : -delta;
    let expanded = offsetPolygon(points, effectiveDelta);
    for (const factor of [0.5, 0.25, 0.125]) {
      if (expanded !== null) break;
      effectiveDelta = delta * factor * (area > 0 ? 1 : -1);
      expanded = offsetPolygon(points, effectiveDelta);
    }
    if (expanded === null) {
      expanded = [...points];
      effectiveDelta = 0;
    }
    if (minRectMinSide(expanded) < MIN_SIZE + 2) continue;

    const polygon = expanded.map((p) => ({
      x: Math.max(0, Math.min(srcW, Math.round(p.x * widthScale))),
      y: Math.max(0, Math.min(srcH, Math.round(p.y * heightScale))),
    }));
    let bx0 = Infinity;
    let by0 = Infinity;
    let bx1 = -Infinity;
    let by1 = -Infinity;
    for (const p of polygon) {
      bx0 = Math.min(bx0, p.x);
      by0 = Math.min(by0, p.y);
      bx1 = Math.max(bx1, p.x);
      by1 = Math.max(by1, p.y);
    }
    if (bx1 - bx0 < 2 || by1 - by0 < 2) continue;
    candidates.push({
      polygon,
      bbox: { x0: bx0, y0: by0, x1: bx1, y1: by1 },
      score,
      unclipDelta: Math.abs(effectiveDelta) * ((widthScale + heightScale) / 2),
    });
  }
  candidates.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  return candidates.map((c) => ({
    polygon: c.polygon,
    bbox: c.bbox,
    score: c.score,
    unclipDelta: c.unclipDelta,
  }));
}

/** Fill a polygon onto a raw RGB buffer (union over polygons; used by the
 *  seal erasure mode — same solid-coverage discipline as the ticket-9
 *  masker, no anti-aliasing). */
export function fillPolygonMask(
  data: Buffer,
  width: number,
  height: number,
  channels: number,
  rgb: { r: number; g: number; b: number },
  poly: readonly Point[],
): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const x0 = Math.max(0, Math.floor(minX));
  const x1 = Math.min(width - 1, Math.ceil(maxX));
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(height - 1, Math.ceil(maxY));
  let filled = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (!pointInPolygon(x + 0.5, y + 0.5, poly)) continue;
      const idx = (y * width + x) * channels;
      data[idx] = rgb.r;
      if (channels >= 3) {
        data[idx + 1] = rgb.g;
        data[idx + 2] = rgb.b;
      }
      filled += 1;
    }
  }
  return filled;
}
