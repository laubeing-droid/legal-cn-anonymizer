// docx in-place writeback tests (ticket 4). Synthetic fixture only — never
// real case data. The acceptance assertions follow the machine-checkable form
// of "Word opens with layout intact": XML structure counts equal pre/post,
// zip re-parseable, tracked deletions cleared, original surfaces absent from
// the sanitized package, plus the exact text round-trip. Comments follow the
// ticket-13 switch (B7): kept + scrubbed in place by default, removed on
// opt-in (the removal-path assertions pass removeComments explicitly).
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { test } from "node:test";

import JSZip from "jszip";

import {
  applyInPlace,
  cleanDocumentXml,
  expandMaskVariants,
  extractDocxText,
  locateByText,
  scrubDocxBuffer,
  spansToChanges,
} from "../src/writeback/docx.ts";
import { createEngine } from "../src/engine.ts";

// Synthetic surfaces (invented values; id carries a valid GB 11643 check
// digit because the merged canon enforces the checksum).
const PHONE = "13812345678";
const PHONE_HIDDEN = "13900139000"; // lives only inside a tracked deletion
const PHONE_TABLE = "13900011222";
const PHONE_COMMENT = "13700137000"; // lives inside a kept comment (ticket 13)
const ID = "110105199003074210";
const EMAIL = "test.user@example.com";

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

// Cross-node phone: one logical surface spread over three <w:t> nodes.
const DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W_NS}><w:body>` +
`<w:p><w:r><w:t>原告张伟，联系电话</w:t></w:r>` +
`<w:r><w:t>138</w:t></w:r><w:r><w:t>1234</w:t></w:r><w:r><w:t>5678</w:t></w:r>` +
`<w:r><w:t>，证件号</w:t></w:r><w:r><w:t>${ID}</w:t></w:r>` +
`<w:r><w:t>，地址A&amp;B路1号。</w:t></w:r></w:p>` +
`<w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="4153"/></w:tabs></w:pPr>` +
`<w:r><w:t>案号</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>（2026）海民初1024号。</w:t></w:r></w:p>` +
`<w:tbl><w:tr><w:tc><w:p><w:r><w:t>邮箱${EMAIL}</w:t></w:r></w:p></w:tc>` +
`<w:tc><w:p><w:r><w:t>备用手机${PHONE_TABLE}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
`<w:p><w:del w:id="1" w:author="审阅者" w:date="2026-01-01T00:00:00Z">` +
`<w:r><w:delText>已撤销段落：另一手机号${PHONE_HIDDEN}</w:delText></w:r></w:del>` +
`<w:r><w:t>结尾段落。</w:t></w:r></w:p>` +
`<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>批注锚定段。</w:t></w:r>` +
`<w:commentRangeEnd w:id="0"/><w:r><w:rPr><w:rStyle w:val="a3"/></w:rPr>` +
`<w:commentReference w:id="0"/></w:r></w:p>` +
`</w:body></w:document>`;

const COMMENTS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments ${W_NS}><w:comment w:id="0" w:author="审阅者" w:date="2026-01-01T00:00:00Z" w:initials="sh"><w:p><w:r><w:t>批注内容：核对张伟证件信息，联系电话${PHONE_COMMENT}</w:t></w:r></w:p></w:comment></w:comments>`;

const SETTINGS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings ${W_NS}><w:trackChanges/><w:defaultTabStop w:val="420"/></w:settings>`;

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
`<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
`<Default Extension="xml" ContentType="application/xml"/>` +
`<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
`<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>` +
`<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
`</Types>`;

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

const DOC_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
`<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>` +
`<Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>`;

async function buildFixtureDocx(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES_XML);
  zip.file("_rels/.rels", ROOT_RELS_XML);
  zip.file("word/document.xml", DOCUMENT_XML);
  zip.file("word/comments.xml", COMMENTS_XML);
  zip.file("word/settings.xml", SETTINGS_XML);
  zip.file("word/_rels/document.xml.rels", DOC_RELS_XML);
  return zip.generateAsync({ type: "uint8array" });
}

async function allZipText(zip: JSZip): Promise<string> {
  const parts: string[] = [];
  zip.forEach((_path, entry) => {
    if (entry.dir) return;
    const name = entry.name;
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      parts.push(entry.async("string"));
    }
  });
  return (await Promise.all(parts)).join("\n");
}

test("docx extract: cross-node w:t concatenation, entity decoding, run tab vs tab-stop definitions", () => {
  const extract = extractDocxText(DOCUMENT_XML);
  assert.ok(extract.text.includes(PHONE), "phone must concatenate across the three w:t nodes");
  assert.ok(extract.text.includes("A&B路1号"), "entity &amp; must decode into the document text");
  assert.ok(extract.text.includes("（2026）海民初1024号"));
  // exactly one run tab; the <w:tabs> tab-stop definition must not emit text
  assert.equal((extract.text.match(/\t/g) ?? []).length, 1);
  // delText content is not visible text: never in the extract
  assert.ok(!extract.text.includes(PHONE_HIDDEN));
  assert.ok(!extract.text.includes("张三"));
  // paragraph flow: six <w:p> (incl. two table-cell paragraphs) -> six "\n"
  assert.equal((extract.text.match(/\n/g) ?? []).length, 6);
  // structure counts read off the raw XML
  assert.deepEqual(extract.counts, { p: 6, tbl: 1, tr: 1, tc: 2 });
});

test("docx clean: tracked-deletion blocks and comment markers removed from raw XML", () => {
  const cleaned = cleanDocumentXml(DOCUMENT_XML);
  assert.equal(cleaned.removedDelTextBlocks, 1);
  assert.equal(cleaned.removedCommentMarkers, 3); // start + end + reference
  assert.ok(!cleaned.xml.includes("<w:delText"), "delText must be gone from the raw XML");
  assert.ok(!cleaned.xml.includes(PHONE_HIDDEN), "deleted PII must be purged, not masked");
  assert.ok(!cleaned.xml.includes("commentRangeStart"));
  assert.ok(!cleaned.xml.includes("commentReference"));
  // the visible text of the paragraph hosting the deletion survives
  assert.ok(cleaned.xml.includes("结尾段落"));
});

test("docx apply: span crossing three w:t nodes splices into raw XML, structure untouched", () => {
  const cleaned = cleanDocumentXml(DOCUMENT_XML);
  const extract = extractDocxText(cleaned.xml);
  const start = extract.text.indexOf(PHONE);
  assert.ok(start !== -1);
  const mask = "138****5678";
  const out = applyInPlace(cleaned.xml, extract, [
    { start, end: start + PHONE.length, replacement: mask },
  ]);
  const re = extractDocxText(out);
  assert.ok(re.text.includes(mask), "replacement must land in the document text");
  assert.ok(!re.text.includes(PHONE));
  // raw structure outside the replaced text survives byte-for-byte
  assert.equal(re.counts.p, extract.counts.p);
  assert.equal(re.counts.tbl, extract.counts.tbl);
  assert.equal(re.counts.tr, extract.counts.tr);
  assert.equal(re.counts.tc, extract.counts.tc);
  assert.ok(out.includes("A&amp;B路1号"), "entity form must stay escaped in raw XML");
});

test("docx apply: change crossing a paragraph gap is a named in-place failure", () => {
  const extract = extractDocxText(DOCUMENT_XML);
  const gap = extract.text.indexOf("\n");
  assert.ok(gap > 0);
  assert.throws(
    () =>
      applyInPlace(DOCUMENT_XML, extract, [
        { start: gap - 2, end: gap + 2, replacement: "X" },
      ]),
    /docx_apply_change_crosses_gap/,
  );
});

test("docx masks: expandMaskVariants re-fits halfwidth/fullwidth and star runs", () => {
  assert.deepEqual(expandMaskVariants("没有星号的原文"), ["没有星号的原文"]);
  const variants = expandMaskVariants("138****5678");
  assert.equal(variants[0], "138****5678");
  assert.ok(variants.includes("138＊＊＊＊5678"), "fullwidth star variant (IME substitution)");
  const wide = expandMaskVariants("张**");
  assert.ok(wide.includes("张＊＊"));

  // Mask re-matching finds the fullwidth variant in document text.
  const docText = "来电显示138＊＊＊＊5678请回拨。";
  const hits = locateByText(docText, "138****5678", { maskVariants: true });
  assert.equal(hits.length, 1);
  assert.equal(docText.slice(hits[0]!.start, hits[0]!.end), "138＊＊＊＊5678");
  assert.equal(hits[0]!.variant, "138＊＊＊＊5678");
  assert.deepEqual(locateByText(docText, "不存在文本"), []);
});

test("docx scrub E2E in_place: structure diff zero, text round-trip, cleanup, residual zero", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine);
    const wb = result.writeback;
    assert.equal(wb.strategy, "in_place");
    assert.equal(wb.fallbackReason, undefined);
    // evidence 1: layout structure identical pre/post
    assert.deepEqual(wb.structure.before, wb.structure.after);
    assert.ok(wb.structure.before.p >= 6);
    // evidence 2: sanitized output text equals the engine's sanitized text
    assert.equal(wb.textRoundTrip, true);
    assert.equal(wb.zipReparsed, true);
    // cleanup numbers — comments are KEPT by default (ticket 13 switch, B7):
    // their text is scrubbed in place, author metadata full-masked.
    assert.equal(wb.removedDelTextBlocks, 1);
    assert.equal(wb.removedCommentParts, 0);
    assert.equal(wb.removedCommentMarkers, 0);
    assert.equal(wb.trackChangesFlagRemoved, true);
    assert.ok(wb.replacementsApplied >= 2, `expected >=2 applied, got ${wb.replacementsApplied}`);
    assert.equal(wb.residualHits, 0);
    assert.ok(wb.comments, "kept comments must be reported in the receipt");
    assert.equal(wb.comments.removed, false);
    assert.equal(wb.comments.keptSanitizedSurfaces, 1);
    assert.equal(wb.comments.authorSurfacesMasked, 2);
    assert.equal(wb.comments.keptResidualHits, 0);

    // output text: cross-node phone masked, id masked
    assert.ok(result.text.includes("138****5678"));
    assert.ok(result.text.includes("110105********4210"));
    assert.ok(!result.text.includes(PHONE));
    assert.ok(!result.text.includes(ID));
    assert.ok(!result.text.includes(PHONE_TABLE));
    // gap chars survive: run tab and paragraph flow
    assert.equal((result.text.match(/\t/g) ?? []).length, 1);

    // package-level: re-parse, parts, content types, rels
    const zip = await JSZip.loadAsync(result.docx);
    // kept comments: part and anchors stay, text and author metadata sanitized
    const commentsRaw = (await zip.file("word/comments.xml")!.async("string"));
    assert.ok(commentsRaw.includes("137****7000"), "comment-text PII must be scrubbed in place");
    assert.ok(!commentsRaw.includes(PHONE_COMMENT));
    assert.ok(!commentsRaw.includes('w:author="审阅者"'), "comment author metadata must be masked");
    assert.ok(commentsRaw.includes('w:author="***"'));
    assert.ok(commentsRaw.includes('w:initials="**"'));
    const docRaw = (await zip.file("word/document.xml")!.async("string"));
    assert.ok(!docRaw.includes("<w:delText"));
    assert.ok(!docRaw.includes(PHONE_HIDDEN));
    assert.ok(docRaw.includes("commentRangeStart"), "kept comments keep their anchors");
    const contentTypes = await zip.file("[Content_Types].xml")!.async("string");
    assert.ok(contentTypes.includes("word/comments.xml"));
    const rels = await zip.file("word/_rels/document.xml.rels")!.async("string");
    assert.ok(rels.includes("comments.xml"));
    // raw XML text of every part carries none of the original surfaces
    const everyText = await allZipText(zip);
    for (const surface of [PHONE, ID, PHONE_TABLE, PHONE_HIDDEN, PHONE_COMMENT, EMAIL]) {
      assert.ok(!everyText.includes(surface), `residual surface leaked: ${surface}`);
    }
    // entity + structure survive in raw form
    assert.ok(docRaw.includes("A&amp;B路1号"));
    assert.ok(docRaw.includes("<w:tbl>"));
    // receipt spans carry document-text offsets only (no original surface)
    for (const span of (result.receipt as { spans: { start: number; end: number }[] }).spans) {
      assert.ok(span.end > span.start);
    }
  } finally {
    await engine.dispose();
  }
});

test("docx scrub E2E alias mode: ledger codes land in the document", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine);
    assert.ok(result.text.includes("<手机号"), "alias code must appear in sanitized text");
    assert.ok(!result.text.includes(PHONE));
    // codes contain angle brackets -> must be entity-escaped in raw XML
    const zip = await JSZip.loadAsync(result.docx);
    const docRaw = await zip.file("word/document.xml")!.async("string");
    assert.ok(!docRaw.includes("<手机号"), "raw XML must escape the code, never a literal tag");
    assert.ok(docRaw.includes("&lt;手机号"), "escaped code form present");
    const re = extractDocxText(docRaw);
    assert.ok(re.text.includes("<手机号"), "extraction unescapes back to the code");
  } finally {
    await engine.dispose();
  }
});

test("docx scrub E2E rebuilt fallback: forced strategy yields fresh body with sanitized text", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    // ticket 13: comment removal is now a switch — the removal assertions of
    // this test opt in explicitly.
    const result = await scrubDocxBuffer(input, engine, {
      strategy: "rebuilt",
      removeComments: true,
    });
    const wb = result.writeback;
    assert.equal(wb.strategy, "rebuilt");
    assert.ok(wb.replacementsApplied >= 2);
    assert.equal(wb.residualHits, 0);
    // comment/deletion cleanup still applies on the rebuilt path
    assert.equal(wb.removedCommentParts, 1);
    const zip = await JSZip.loadAsync(result.docx);
    assert.equal(zip.file("word/comments.xml"), null);
    const docRaw = await zip.file("word/document.xml")!.async("string");
    assert.ok(!docRaw.includes("<w:delText"));
    assert.ok(!docRaw.includes(PHONE));
    assert.ok(docRaw.includes("138****5678"));
    // rebuilt body keeps the original root tag namespaces
    assert.ok(docRaw.includes(W_NS));
    // one paragraph per line of the sanitized text
    const paragraphCount = (docRaw.match(/<w:p>/g) ?? []).length;
    const lineCount = result.text.replace(/\n$/, "").split("\n").length;
    assert.equal(paragraphCount, lineCount);
  } finally {
    await engine.dispose();
  }
});

test("docx spansToChanges: keep spans skipped, code spans use receipt codes", () => {
  const text = "联系电话13812345678。案号（2026）海民初1024号。";
  const changes = spansToChanges(text, [
    { start: 3, end: 14, type: "phone", action: "code", code: "<电话号码A>" },
    { start: 17, end: 30, type: "case_no", action: "keep" },
    { start: 31, end: 31, type: "junk", action: "erase" },
  ]);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0], { start: 3, end: 14, replacement: "<电话号码A>" });
  assert.throws(
    () => spansToChanges(text, [{ start: 0, end: 1, type: "x", action: "code" }]),
    /docx_span_missing_code/,
  );
});

test("docx repack preserves nested namespace scopes and reopens unchanged input on fallback", async () => {
  const zip = new JSZip();
  const ns = W_NS.replace("xmlns:w", "xmlns:d");
  zip.file("word/document.xml", '<d:document ' + ns + '><d:body>' +
    '<d:p><d:r><d:t>签约日期2026年1月2日</d:t></d:r></d:p>' +
    '<x:meta xmlns:x="urn:example" xmlns:d="urn:other"><d:tag/></x:meta>' +
    '<d:p><d:r><d:t>电话' + PHONE + '</d:t></d:r></d:p></d:body></d:document>');
  zip.file("docProps/core.xml", "<properties/>");
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const before = Buffer.from(bytes);
  const engine = createEngine({ mode: "full", ner: false });
  try {
    for (const forceFallback of [false, true]) {
      const result = await scrubDocxBuffer(bytes, {
        async scrubText(text) {
          const rendered = await engine.scrubText(text);
          // Force verification of the first serialization to detect drift.
          if (forceFallback) rendered.text += "附注\n";
          return rendered;
        },
      });
      assert.equal(result.writeback.strategy, forceFallback ? "rebuilt" : "in_place");
      assert.equal(result.writeback.packageSurfaces?.metadataPartsRemoved, 1);
      const copy = await JSZip.loadAsync(result.docx, { checkCRC32: true });
      const xml = await copy.file("word/document.xml")!.async("string");
      assert.equal(copy.file("docProps/core.xml"), null);
      assert.ok(xml.includes("签约日期2026年1月2日") && !xml.includes(PHONE));
      assert.equal(xml.includes("附注"), forceFallback);
      assert.ok(bytes.equals(before));
    }
  } finally { await engine.dispose(); }
});
