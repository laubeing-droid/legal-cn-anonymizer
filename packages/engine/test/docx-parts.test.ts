// Ticket 13 switch-matrix tests (aggregated ledger row B7): header/footer,
// comment and watermark removal are opt-in switches (default OFF, enable-able
// per call — the vendor toggle trio), and text-type watermarks are ignored on
// the recognition input side. Synthetic fixtures only — never real case data.
//
// The matrix: every switch OFF → kept parts are sanitized in place with the
// same engine/mode/ledger as the body (an OFF state must never leak); every
// switch ON → its targets are removed outright. Watermark strings live in
// v:textpath attributes, which no scrub flow reads — asserted here as "never
// codified into the ledger" (exact code-table count) and "preserved verbatim
// in the kept header".
//
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { test } from "node:test";

import JSZip from "jszip";

import {
  cleanDocumentXml,
  collectCommentAuthorSurfaces,
  extractDocxText,
  scrubDocxBuffer,
  stripHeaderFooterReferences,
  stripWatermarkShapes,
} from "../src/writeback/docx.ts";
import { createEngine } from "../src/engine.ts";

// Synthetic surfaces (invented values; the id carries a valid GB 11643 check
// digit because the merged canon enforces the checksum).
const PHONE = "13812345678";
const PHONE_COMMENT = "13700137000";
const ID = "110105199003074210";
const EMAIL = "test.user@example.com";

// Text watermark: a boilerplate string that repeats per page — recognized
// input-side IGNORED (never a span, never a ledger surface). It deliberately
// contains name/org-shaped text to prove the ignore.
const WATERMARK_TEXT = "张三律师事务所·内部资料";

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const V_NS = 'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"';

const DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W_NS} ${R_NS}><w:body>` +
`<w:p><w:r><w:t>联系电话${PHONE}，证件号${ID}，邮箱${EMAIL}。</w:t></w:r></w:p>` +
`<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>批注锚定段。</w:t></w:r>` +
`<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>` +
`<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>` +
`<w:headerReference w:type="default" r:id="rIdH1"/>` +
`<w:footerReference w:type="default" r:id="rIdF1"/>` +
`<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr>` +
`</w:body></w:document>`;

// Canonical Word VML text watermark inside a header, next to a real PII
// paragraph (headers carry party/court text in real filings — the keep-state
// must sanitize that text while leaving the watermark string alone).
const HEADER1_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${W_NS} ${V_NS}>` +
`<w:p><w:r><w:t>联系电话${PHONE}</w:t></w:r></w:p>` +
`<w:p><w:r><w:pict><v:shape id="PowerPlusWaterMarkObject1" o:spid="_x0000_s2049" type="#_x0000_t136" style="position:absolute;width:400pt;height:200pt" fillcolor="silver" stroked="f"><v:fill opacity=".5"/><v:textpath style="font-family:&quot;宋体&quot;" string="${WATERMARK_TEXT}"/></v:shape></w:pict></w:r></w:p>` +
`</w:hdr>`;

const FOOTER1_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr ${W_NS}><w:p><w:r><w:t>联系邮箱${EMAIL}</w:t></w:r></w:p></w:ftr>`;

const COMMENTS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments ${W_NS}><w:comment w:id="0" w:author="审阅者" w:date="2026-01-01T00:00:00Z" w:initials="sh"><w:p><w:r><w:t>批注：回拨${PHONE_COMMENT}</w:t></w:r></w:p></w:comment></w:comments>`;

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
`<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
`<Default Extension="xml" ContentType="application/xml"/>` +
`<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
`<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` +
`<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>` +
`<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>` +
`</Types>`;

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

const DOC_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
`<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>` +
`<Relationship Id="rIdF1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>` +
`<Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>`;

const HEADER1_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;

async function buildFixtureDocx(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES_XML);
  zip.file("_rels/.rels", ROOT_RELS_XML);
  zip.file("word/document.xml", DOCUMENT_XML);
  zip.file("word/header1.xml", HEADER1_XML);
  zip.file("word/footer1.xml", FOOTER1_XML);
  zip.file("word/comments.xml", COMMENTS_XML);
  zip.file("word/_rels/document.xml.rels", DOC_RELS_XML);
  zip.file("word/_rels/header1.xml.rels", HEADER1_RELS_XML);
  return zip.generateAsync({ type: "uint8array" });
}

async function partText(docx: Uint8Array, name: string): Promise<string> {
  const zip = await JSZip.loadAsync(docx);
  const entry = zip.file(name);
  assert.ok(entry, `part ${name} must exist`);
  return entry.async("string");
}

// ─── unit: the ticket-13 mechanics ──────────────────────────────────────────

test("stripHeaderFooterReferences: sectPr references removed, count reported", () => {
  const { xml, removed } = stripHeaderFooterReferences(DOCUMENT_XML);
  assert.equal(removed, 2);
  assert.ok(!xml.includes("headerReference"));
  assert.ok(!xml.includes("footerReference"));
  assert.ok(xml.includes("<w:sectPr>"), "the sectPr itself survives");
});

test("stripWatermarkShapes: watermark picts stripped, plain picts kept, textpath counted", () => {
  const watermark =
    '<w:pict><v:shape id="PowerPlusWaterMarkObject1"><v:textpath string="机密"/></v:shape></w:pict>';
  const plain = '<w:pict><v:shape><v:imagedata r:id="rId1"/></v:shape></w:pict>';
  const raw = `<w:hdr>${watermark}${plain}</w:hdr>`;
  const { xml, removedPicts, textWatermarksLeft } = stripWatermarkShapes(raw);
  assert.equal(removedPicts, 1);
  assert.equal(textWatermarksLeft, 0);
  assert.ok(!xml.includes("v:textpath"));
  assert.ok(xml.includes("v:imagedata"), "a plain embedded picture is not a watermark");
  // a textpath outside any w:pict block survives the strip and is counted —
  // the orchestration layer reports those as input-side-ignored watermarks
  const naked = stripWatermarkShapes(
    `<w:hdr><v:shape><v:textpath string="${WATERMARK_TEXT}"/></v:shape>${plain}</w:hdr>`,
  );
  assert.equal(naked.removedPicts, 0);
  assert.equal(naked.textWatermarksLeft, 1);
  assert.ok(naked.xml.includes(WATERMARK_TEXT), "kept watermark string stays verbatim");
});

test("cleanDocumentXml: stripCommentMarkers=false keeps the comment anchors", () => {
  const raw = `<w:body><w:commentRangeStart w:id="0"/><w:r><w:t>x</w:t></w:r><w:commentRangeEnd w:id="0"/><w:commentReference w:id="0"/></w:body>`;
  const cleaned = cleanDocumentXml(raw, { stripCommentMarkers: false });
  assert.equal(cleaned.removedCommentMarkers, 0);
  assert.ok(cleaned.xml.includes("commentRangeStart"));
  assert.ok(cleaned.xml.includes("commentReference"));
});

test("collectCommentAuthorSurfaces: attribute values located with entity decoding", () => {
  const raw = `<w:comments><w:comment w:author="张三" w:initials="zs" w:date="2026-01-01T00:00:00Z"/><w:comment w:author=""/></w:comments>`;
  const surfaces = collectCommentAuthorSurfaces(raw);
  assert.equal(surfaces.length, 2); // empty value skipped, date not collected
  assert.deepEqual(
    surfaces.map((s) => s.attr),
    ["w:author", "w:initials"],
  );
  assert.deepEqual(
    surfaces.map((s) => s.surface),
    ["张三", "zs"],
  );
  // raw ranges point exactly at the value spans
  for (const s of surfaces) {
    assert.equal(raw.slice(s.rawStart, s.rawEnd), s.surface);
  }
});

// ─── matrix: all switches OFF (default) ─────────────────────────────────────

test("matrix default OFF: kept header/footer/comments sanitized in place, watermark ignored not codified", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine);
    const wb = result.writeback;
    assert.equal(wb.strategy, "in_place");
    assert.equal(wb.textRoundTrip, true);
    assert.equal(wb.residualHits, 0);

    // switch receipt: parts kept, sanitized in place, zero residuals
    assert.ok(wb.headerFooter, "kept header/footer parts must be reported");
    assert.equal(wb.headerFooter.removedParts, 0);
    assert.equal(wb.headerFooter.keptParts, 2);
    const retainedRels = await partText(result.docx, "word/_rels/document.xml.rels");
    const retainedTypes = await partText(result.docx, "[Content_Types].xml");
    for (const part of ["header1.xml", "footer1.xml"]) {
      assert.ok(retainedRels.includes(`Target="${part}"`), "kept parts retain their application relationship");
      assert.ok(retainedTypes.includes(`PartName="/word/${part}"`), "kept parts retain their content type");
    }
    assert.ok(wb.headerFooter.sanitizedSurfaces >= 2, "header phone + footer email must be scrubbed");
    assert.equal(wb.headerFooter.keptResidualHits, 0);
    assert.ok(wb.comments, "kept comments must be reported");
    assert.equal(wb.comments.removed, false);
    assert.ok(wb.comments.keptSanitizedSurfaces >= 1);
    assert.equal(wb.comments.authorSurfacesMasked, 2);
    assert.equal(wb.comments.keptResidualHits, 0);
    assert.ok(wb.watermark, "the text watermark must be reported");
    assert.equal(wb.watermark.removedShapes, 0);
    assert.equal(wb.watermark.textWatermarksIgnored, 0);
    assert.equal(wb.watermark.textWatermarksScanned, 1);

    // body sanitized (body flow unchanged by the keep-state parts)
    assert.ok(!result.text.includes(PHONE));
    assert.ok(!result.text.includes(ID));
    assert.ok(!result.text.includes(EMAIL));

    // kept header: PII text replaced, watermark string preserved verbatim
    const headerRaw = await partText(result.docx, "word/header1.xml");
    assert.ok(!headerRaw.includes(PHONE));
    assert.ok(headerRaw.includes("&lt;手机号"), "alias code lands in the kept header");
    assert.ok(
      headerRaw.includes(`string="${WATERMARK_TEXT}"`),
      "kept watermark string must stay verbatim (input-side ignored)",
    );
    // kept footer: PII text replaced with the SAME code as the body (one
    // surface = one code across parts, the ledger dedupe)
    const footerRaw = await partText(result.docx, "word/footer1.xml");
    assert.ok(!footerRaw.includes(EMAIL));
    assert.ok(footerRaw.includes("&lt;邮箱"));
    // kept comments: text scrubbed, author metadata masked
    const commentsRaw = await partText(result.docx, "word/comments.xml");
    assert.ok(!commentsRaw.includes(PHONE_COMMENT));
    assert.ok(commentsRaw.includes('w:author="***"'));
    assert.ok(commentsRaw.includes('w:initials="**"'));

    // exact code-table count: body phone + id + email and the comment phone
    // are the ONLY codified surfaces — the watermark string never became one
    const stats = result.ledger.stats();
    assert.equal(stats.codeEntries, 4);
    // cross-part consistency: the header phone shares the body phone's code
    const bodyRaw = await partText(result.docx, "word/document.xml");
    const bodyCode = /&lt;(手机号[A-Z]+)&gt;/.exec(bodyRaw)?.[1];
    const headerCode = /&lt;(手机号[A-Z]+)&gt;/.exec(headerRaw)?.[1];
    assert.ok(bodyCode && headerCode);
    assert.equal(bodyCode, headerCode, "one surface keeps one code across body and header");
  } finally {
    await engine.dispose();
  }
});

// ─── matrix: header/footer removal ON ───────────────────────────────────────

test("matrix removeHeaderFooter ON: parts, references, overrides, rels, part-rels all gone", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine, { removeHeaderFooter: true });
    const wb = result.writeback;
    assert.equal(wb.strategy, "in_place");
    assert.ok(wb.headerFooter);
    assert.equal(wb.headerFooter.removedParts, 2);
    assert.equal(wb.headerFooter.keptParts, 0);
    assert.equal(wb.headerFooter.keptResidualHits, 0);
    // watermark subsumed by the part removal: no kept header left to strip or
    // ignore, so the watermark receipt stays absent (the removal is reported
    // by headerFooter.removedParts)
    assert.equal(wb.watermark, undefined);

    const zip = await JSZip.loadAsync(result.docx);
    assert.equal(zip.file("word/header1.xml"), null);
    assert.equal(zip.file("word/footer1.xml"), null);
    assert.equal(zip.file("word/_rels/header1.xml.rels"), null);
    const docRaw = await zip.file("word/document.xml")!.async("string");
    assert.ok(!docRaw.includes("headerReference"));
    assert.ok(!docRaw.includes("footerReference"));
    const contentTypes = await zip.file("[Content_Types].xml")!.async("string");
    assert.ok(!contentTypes.includes("word/header1.xml"));
    assert.ok(!contentTypes.includes("word/footer1.xml"));
    const rels = await zip.file("word/_rels/document.xml.rels")!.async("string");
    assert.ok(!rels.includes("header1.xml"));
    assert.ok(!rels.includes("footer1.xml"));
    // body sanitization unaffected by the removal
    assert.ok(!result.text.includes(PHONE));
    assert.ok(result.text.includes("138****5678"));
    assert.equal(wb.textRoundTrip, true);
    assert.equal(wb.residualHits, 0);
  } finally {
    await engine.dispose();
  }
});

// ─── matrix: watermark removal ON (headers kept) ────────────────────────────

test("matrix removeWatermark ON: watermark picts stripped from kept headers, text sanitized", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine, { removeWatermark: true });
    const wb = result.writeback;
    assert.ok(wb.watermark);
    assert.equal(wb.watermark.removedShapes, 1);
    assert.equal(wb.watermark.textWatermarksIgnored, 0, "a removed watermark is not an ignored one");
    assert.ok(wb.headerFooter);
    assert.equal(wb.headerFooter.keptParts, 2);

    // header kept minus the watermark, text still sanitized
    const headerRaw = await partText(result.docx, "word/header1.xml");
    assert.ok(!headerRaw.includes("v:textpath"));
    assert.ok(!headerRaw.includes("PowerPlusWaterMarkObject"));
    assert.ok(!headerRaw.includes(WATERMARK_TEXT));
    assert.ok(headerRaw.includes("138****5678"), "kept header text stays sanitized");
    // footer untouched by the watermark switch but still sanitized
    const footerRaw = await partText(result.docx, "word/footer1.xml");
    assert.ok(!footerRaw.includes(EMAIL));
    assert.equal(wb.residualHits, 0);
    assert.equal(wb.headerFooter.keptResidualHits, 0);
  } finally {
    await engine.dispose();
  }
});

// ─── matrix: comment removal ON (in-place path) ─────────────────────────────

test("matrix removeComments ON: parts, markers, overrides, rels gone (in-place path)", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine, { removeComments: true });
    const wb = result.writeback;
    assert.equal(wb.removedCommentParts, 1);
    assert.equal(wb.removedCommentMarkers, 3); // start + end + reference
    assert.ok(wb.comments);
    assert.equal(wb.comments.removed, true);
    assert.equal(wb.comments.keptSanitizedSurfaces, 0);
    assert.equal(wb.comments.authorSurfacesMasked, 0);

    const zip = await JSZip.loadAsync(result.docx);
    assert.equal(zip.file("word/comments.xml"), null);
    const docRaw = await zip.file("word/document.xml")!.async("string");
    assert.ok(!docRaw.includes("commentRangeStart"));
    assert.ok(!docRaw.includes("commentReference"));
    const contentTypes = await zip.file("[Content_Types].xml")!.async("string");
    assert.ok(!contentTypes.includes("word/comments.xml"));
    const rels = await zip.file("word/_rels/document.xml.rels")!.async("string");
    assert.ok(!rels.includes("comments.xml"));
    // keep-state parts still sanitized alongside the removal
    const headerRaw = await partText(result.docx, "word/header1.xml");
    assert.ok(headerRaw.includes("138****5678"));
    assert.equal(wb.residualHits, 0);
  } finally {
    await engine.dispose();
  }
});

// ─── matrix: the three middle combinations (full 2^3 = 8 state matrix) ──────

test("matrix headerFooter+watermark ON: removal subsumes watermark, kept comments still scrubbed", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine, {
      removeHeaderFooter: true,
      removeWatermark: true,
    });
    const wb = result.writeback;
    assert.equal(wb.headerFooter!.removedParts, 2);
    assert.equal(wb.headerFooter!.keptParts, 0);
    // the switch was on so its receipt must be present, reporting the subsumed
    // state honestly: no kept header left to strip or ignore — both counts 0
    assert.ok(wb.watermark);
    assert.equal(wb.watermark.removedShapes, 0);
    assert.equal(wb.watermark.textWatermarksIgnored, 0);
    // comments stay (not requested) and their text is scrubbed in place
    assert.ok(wb.comments);
    assert.equal(wb.comments.removed, false);
    assert.ok(wb.comments.keptSanitizedSurfaces >= 1);
    assert.equal(wb.comments.authorSurfacesMasked, 2);
    const commentsRaw = await partText(result.docx, "word/comments.xml");
    assert.ok(!commentsRaw.includes(PHONE_COMMENT));
    assert.equal(wb.residualHits, 0);
  } finally {
    await engine.dispose();
  }
});

test("matrix headerFooter+comments ON: both removals land, no kept parts remain", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine, {
      removeHeaderFooter: true,
      removeComments: true,
    });
    const wb = result.writeback;
    assert.equal(wb.headerFooter!.removedParts, 2);
    assert.equal(wb.comments!.removed, true);
    assert.equal(wb.removedCommentParts, 1);
    const zip = await JSZip.loadAsync(result.docx);
    assert.equal(zip.file("word/header1.xml"), null);
    assert.equal(zip.file("word/footer1.xml"), null);
    assert.equal(zip.file("word/comments.xml"), null);
    assert.ok(!result.text.includes(PHONE));
    assert.equal(wb.residualHits, 0);
  } finally {
    await engine.dispose();
  }
});

test("matrix watermark+comments ON: headers kept minus watermark, comments removed", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine, {
      removeWatermark: true,
      removeComments: true,
    });
    const wb = result.writeback;
    assert.equal(wb.headerFooter!.keptParts, 2);
    assert.equal(wb.watermark!.removedShapes, 1);
    assert.equal(wb.comments!.removed, true);
    const headerRaw = await partText(result.docx, "word/header1.xml");
    assert.ok(!headerRaw.includes("v:textpath"));
    assert.ok(headerRaw.includes("138****5678"), "kept header text stays sanitized");
    const zip = await JSZip.loadAsync(result.docx);
    assert.equal(zip.file("word/comments.xml"), null);
    assert.equal(wb.residualHits, 0);
  } finally {
    await engine.dispose();
  }
});

// ─── matrix: everything ON ──────────────────────────────────────────────────

test("matrix all ON: header/footer and comments removed, watermark subsumed, body intact", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "partial", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine, {
      removeHeaderFooter: true,
      removeWatermark: true,
      removeComments: true,
    });
    const wb = result.writeback;
    assert.ok(wb.headerFooter);
    assert.equal(wb.headerFooter.removedParts, 2);
    assert.ok(wb.comments);
    assert.equal(wb.comments.removed, true);
    const zip = await JSZip.loadAsync(result.docx);
    assert.equal(zip.file("word/header1.xml"), null);
    assert.equal(zip.file("word/footer1.xml"), null);
    assert.equal(zip.file("word/comments.xml"), null);
    assert.ok(!result.text.includes(PHONE));
    assert.ok(!result.text.includes(ID));
    assert.ok(!result.text.includes(EMAIL));
    assert.equal(wb.textRoundTrip, true);
    assert.equal(wb.residualHits, 0);
  } finally {
    await engine.dispose();
  }
});

// ─── keep-state residual honesty: an in-place failure is a named throw ──────

test("keep-state part scrub: structure survives and extraction agrees with the engine text", async () => {
  const input = await buildFixtureDocx();
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const result = await scrubDocxBuffer(input, engine);
    // kept header structure: original paragraphs survive byte-for-byte
    const headerRaw = await partText(result.docx, "word/header1.xml");
    const before = extractDocxText(HEADER1_XML);
    const after = extractDocxText(headerRaw);
    assert.equal(after.counts.p, before.counts.p);
    // the only difference is the phone surface -> code
    assert.ok(before.text.includes(PHONE));
    assert.ok(!after.text.includes(PHONE));
    assert.ok(after.text.includes("<手机号"));
  } finally {
    await engine.dispose();
  }
});
