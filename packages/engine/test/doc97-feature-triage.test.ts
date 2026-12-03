// Ticket 31 targeted checks (老 doc 允许表逐项裁并，报错具名).
// Synthetic fixtures only. The classification fixtures mirror
// 《票31-老doc功能项裁并表》(workspace root, outside this repo):
//   ① 60/73/74 — position-independent items, allowed through, payload bytes
//     retained byte-exact across the rebuild;
//   ② 72/91 — Sttb string tables routed through the identity-string cleaning
//     loop (same-length filler, original strings absent from the output);
//   ③ everything else — named stable public code legacy_doc_feature_unsupported.
// Run: node --test test/doc97-feature-triage.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseCfb,
  rootStream,
  writeCfb,
  type CfbNode,
} from "../src/writeback/cfb.ts";
import { parseFib, scrubDoc97Buffer } from "../src/writeback/word97.ts";
import { createEngine } from "../src/engine.ts";
import { buildDoc97Sample } from "../tools/legacy-samples.ts";

const PARAGRAPHS = ["委托人赵某，电话13812345678，案涉金额100元。"];

interface FcLcb {
  fc: number;
  lcb: number;
}

function tableOf(doc: Uint8Array): Uint8Array {
  return rootStream(parseCfb(doc).root, "0Table")!;
}

function plantedRange(doc: Uint8Array, pair: number): FcLcb {
  const wd = rootStream(parseCfb(doc).root, "WordDocument")!;
  const fib = parseFib(wd, tableOf(doc).length);
  const at = fib.fcLcbOffset + pair * 8;
  return {
    fc: wd[at]! | (wd[at + 1]! << 8) | (wd[at + 2]! << 16) | (wd[at + 3]! << 24),
    lcb:
      wd[at + 4]! | (wd[at + 5]! << 8) | (wd[at + 6]! << 16) | (wd[at + 7]! << 24),
  };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

test("31-1 裁并表①：60/73/74 进门且载荷逐字节保留（31-3 非目标结构不变的一半）", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const doc = buildDoc97Sample({
      paragraphs: PARAGRAPHS,
      tablePairs: [
        { pair: 60, blobLen: 154 },
        { pair: 73, blobLen: 310 },
        { pair: 74, blobLen: 224 },
      ],
    });
    const inTable = tableOf(doc);
    const ranges = [60, 73, 74].map((p) => plantedRange(doc, p));
    const result = await scrubDoc97Buffer(doc, engine, {});
    // The scrub changed the text (phone → code), so the rebuild/relocation
    // path ran; the ① payloads must nevertheless survive byte-exact.
    assert.equal(result.writeback.strategy, "text_region_rebuild");
    assert.ok(result.writeback.changesApplied > 0);
    const outTable = tableOf(result.doc);
    for (const [i, r] of ranges.entries()) {
      assert.ok(
        bytesEqual(
          inTable.subarray(r.fc, r.fc + r.lcb),
          outTable.subarray(r.fc, r.fc + r.lcb),
        ),
        `pair ${[60, 73, 74][i]} payload byte-exact across rebuild`,
      );
    }
  } finally {
    await engine.dispose();
  }
});

test("31-1 裁并表②：72/91 进门并按同长掩清洗（31-2 原字串不出现在输出）", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const fileName = "Z:\\样例目录\\样例附件.doc"; // synthetic, invented
    const entry91 = "样例条目甲"; // synthetic, invented
    const doc = buildDoc97Sample({
      paragraphs: PARAGRAPHS,
      tablePairs: [
        { pair: 72, sttb: [fileName] },
        { pair: 91, sttb: ["", entry91, ""] },
      ],
    });
    const r72 = plantedRange(doc, 72);
    const r91 = plantedRange(doc, 91);
    const nameChars = fileName.length;
    const nameBytes = nameChars * 2;
    const entryBytes = entry91.length * 2;
    assert.equal(r72.lcb, 6 + 2 + nameBytes);
    assert.equal(r91.lcb, 6 + 6 + entryBytes);
    const result = await scrubDoc97Buffer(doc, engine, {});
    assert.equal(result.writeback.strategy, "text_region_rebuild");
    const out = Buffer.from(tableOf(result.doc));
    assert.equal(out.includes(Buffer.from(fileName, "utf16le")), false, "72 原文件名不在输出");
    assert.equal(out.includes(Buffer.from(entry91, "utf16le")), false, "91 原条目不在输出");
    // Same-length space filler keeps the Sttb size and offsets stable
    // (the Sttb len field counts UTF-16 code units).
    assert.ok(
      bytesEqual(
        out.subarray(r72.fc, r72.fc + 8),
        Buffer.from([
          0xff, 0xff, 0x01, 0x00, 0x00, 0x00, nameChars & 0xff, nameChars >> 8,
        ]),
      ),
      "72 Sttb 头与串长字段不变",
    );
    assert.ok(
      out.subarray(r72.fc + 8, r72.fc + 8 + nameBytes).every((b) => b === 0x20 || b === 0),
      "72 串体为同长空格填充",
    );
    assert.ok(
      out
        .subarray(r91.fc + 6 + 6, r91.fc + 6 + 6 + entryBytes)
        .every((b) => b === 0x20 || b === 0),
      "91 非空条目为同长掩",
    );
    assert.equal(
      result.writeback.metadataRemoved.strings >= 2,
      true,
      "清洗计数入回执",
    );
  } finally {
    await engine.dispose();
  }
});

test("31-1 裁并表②：91 实测空串表为零操作（尺寸/字节保持）", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    const doc = buildDoc97Sample({
      paragraphs: PARAGRAPHS,
      tablePairs: [{ pair: 91, sttb: new Array<string>(11).fill("") }],
    });
    const r91 = plantedRange(doc, 91);
    assert.equal(r91.lcb, 6 + 22);
    const result = await scrubDoc97Buffer(doc, engine, {});
    const outTable = tableOf(result.doc);
    assert.ok(
      bytesEqual(
        tableOf(doc).subarray(r91.fc, r91.fc + r91.lcb),
        outTable.subarray(r91.fc, r91.fc + r91.lcb),
      ),
      "空串 Sttb 原字节保持",
    );
  } finally {
    await engine.dispose();
  }
});

test("31-1 裁并表③：允许表外非零项具名拒绝 legacy_doc_feature_unsupported:<项>", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    for (const pair of [61, 92]) {
      const doc = buildDoc97Sample({
        paragraphs: PARAGRAPHS,
        tablePairs: [{ pair, blobLen: 16 }],
      });
      await assert.rejects(
        () => scrubDoc97Buffer(doc, engine, {}),
        new RegExp(`legacy_doc_feature_unsupported:${pair}`),
      );
    }
  } finally {
    await engine.dispose();
  }
});

test("31 裁并表②防线：91 结构坏损仍具名拒绝（fail-closed，不放行）", async () => {
  const engine = createEngine({ ner: false, mode: "alias" });
  try {
    // flags ≠ 0 at the Sttb header → the cleaning loop refuses (fail-closed).
    const doc = buildDoc97Sample({
      paragraphs: PARAGRAPHS,
      tablePairs: [{ pair: 91, blobLen: 10 }],
    });
    const r91 = plantedRange(doc, 91);
    const cfb = parseCfb(doc);
    const table = Buffer.from(tableOf(doc));
    table[r91.fc + 4] = 1; // flags word nonzero
    const root: CfbNode = {
      ...cfb.root,
      children: cfb.root.children!.map((n) =>
        n.name === "0Table" ? { ...n, data: new Uint8Array(table) } : n,
      ),
    };
    await assert.rejects(
      () => scrubDoc97Buffer(writeCfb(root), engine, {}),
      /doc97_metadata_sttb_invalid:91/,
    );
  } finally {
    await engine.dispose();
  }
});
