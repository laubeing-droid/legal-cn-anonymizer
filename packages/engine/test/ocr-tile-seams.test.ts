import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { runDet } from "../src/ocr/det.ts";
import type { InferenceSession } from "onnxruntime-node";

// Return two known DB probability maps, leaving the real resize, component
// expansion, coordinate mapping, candidate limit and tile merge in the path.
async function strip(options: { horizontal?: boolean; first?: boolean; start?: number;
  offset?: number; length?: number; limit?: number } = {}) {
  const { horizontal = false, first = true, start = 4, offset = 0, length = 5, limit = 10 } = options;
  const width = horizontal ? 224 : 64, height = horizontal ? 64 : 224;
  const input = await sharp({ create: { width, height, channels: 3, background: "white" } }).png().toBuffer();
  let call = 0;
  const session = {
    outputNames: ["prob"],
    async run() {
      const initial = call++ === 0;
      const size = initial ? 128 : 96;
      const data = new Float32Array(size * 64);
      const top = initial ? 97 : start;
      const left = initial ? 20 : 20 + offset;
      if (!initial || first) {
        for (let y = top; y < top + (initial ? 10 : length); y++)
          for (let x = left; x < left + 24; x++)
            data[horizontal ? x * size + y : y * 64 + x] = initial ? 0.85 : 0.97;
      }
      return { prob: { dims: horizontal ? [1, 1, 64, size] : [1, 1, size, 64], data } };
    },
  } as unknown as InferenceSession;
  return runDet(session, input, { minSideLen: 64, maxSideLen: 128, maxCandidates: limit });
}

test("one-pixel inset seam fragment reuses its fully covering line crop in both axes", async () => {
  for (const horizontal of [false, true]) {
    const { boxes, tiles } = await strip({ horizontal, limit: 1 });
    assert.equal(tiles, 2);
    assert.equal(boxes.length, 1);
    const { x0, y0, x1, y1 } = boxes[0]!;
    assert.deepEqual([x0, y0, x1, y1], horizontal ? [115, 15, 140, 49] : [15, 115, 49, 140]);
  }
});

test("isolated, displaced, interior and protruding detections remain independent", async () => {
  const alone = await strip({ first: false });
  assert.equal(alone.boxes.length, 1);
  assert.equal(alone.boxes[0]!.y0, 129);
  assert.equal(alone.boxes[0]!.y1, 140);
  assert.equal((await strip({ offset: 4 })).boxes.length, 2);
  assert.equal((await strip({ start: 5 })).boxes.length, 2);
  assert.equal((await strip({ start: 3, length: 3 })).boxes.length, 2);
  await assert.rejects(strip({ start: 5, limit: 1 }), /ocr_candidate_limit_exceeded/);
});
