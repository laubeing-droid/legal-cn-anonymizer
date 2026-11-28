// docx in-place writeback (station 5, aggregated ledger row B1): the source
// mechanism is the "zip + DOM + regex" in-place replace of the reference
// implementation — cross-w:t-node absolute-offset replacement plus mask
// variant re-matching (expandMaskVariants), with tracked-deletion (w:delText)
// purge and comment/history cleanup; dual-path = in-place first, rebuilt
// fallback. TS translation: jszip for the package, a raw-offset XML scanner
// standing in for the DOM (the scanner never serializes the tree — output is
// spliced from the original bytes, so every structural node outside replaced
// text survives byte-for-byte and Word opens the result with layout intact).
//
// Pipeline shape: cleanup (tracked deletions, comment markers) -> extract
// document text with entity-aware per-char offset map -> engine spans ->
// changes -> in-place splice -> verify (structure diff + text round-trip,
// the two machine evidences for "Word opens with no layout trace") ->
// rebuilt fallback on any in-place failure. The rebuilt path generates a
// fresh document.xml from the sanitized plain text (same dual-path contract).
//
// Mask variant re-matching (expandMaskVariants): a mask surface such as
// 138****5678 may appear in a document with fullwidth stars (IME) or a
// different star run — expansion produces the concrete variants so text-locate
// based application and the restore path (later ticket) find every occurrence.

import JSZip from "jszip";

import type { Action } from "../modes.ts";
import { PlaceholderLedger } from "../ledger/ledger.ts";
import { renderReplacement } from "./text.ts";

export interface DocxChange {
  start: number;
  end: number;
  replacement: string;
}

export interface DocxStructureCounts {
  p: number;
  tbl: number;
  tr: number;
  tc: number;
}

export interface WtChar {
  rawOffset: number;
  rawLen: number;
}

// One <w:t> text leaf over the raw XML string. chars[i] maps the i-th
// unescaped character of the node's text to its raw byte range, so entity
// forms (&amp; &lt; numeric) keep absolute-offset alignment.
export interface WtNode {
  rawStart: number;
  rawEnd: number;
  docStart: number;
  docEnd: number;
  chars: WtChar[];
}

export interface DocxExtract {
  text: string;
  nodes: WtNode[];
  counts: DocxStructureCounts;
}

export interface DocxCleanResult {
  xml: string;
  removedDelTextBlocks: number;
  removedCommentMarkers: number;
}

export interface DocxWritebackReceipt {
  strategy: "in_place" | "rebuilt";
  fallbackReason?: string;
  structure: { before: DocxStructureCounts; after: DocxStructureCounts };
  replacementsApplied: number;
  removedDelTextBlocks: number;
  removedCommentParts: number;
  removedCommentMarkers: number;
  trackChangesFlagRemoved: boolean;
  zipReparsed: boolean;
  /** Extracted output text equals the sanitized plain text (evidence 2). */
  textRoundTrip: boolean;
  /** Original surfaces still present in the output text (0 expected). */
  residualHits: number;
}

export interface ScrubDocxResult {
  docx: Uint8Array;
  /** Sanitized plain text (what the document now carries). */
  text: string;
  /** Receipt spans carry document-text offsets, never original surfaces. */
  receipt: unknown;
  writeback: DocxWritebackReceipt;
}

export interface ScrubDocxOptions {
  /** Caller-forced dual-path choice (in_place default, rebuilt fallback). */
  strategy?: "in_place" | "rebuilt";
}

// A minimal span shape (subset of the engine receipt span) so this module
// stays decoupled from the engine import graph.
export interface WritebackSpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  code?: string;
}

interface SpanSource {
  scrubText(text: string): Promise<{
    text: string;
    receipt: { spans: WritebackSpan[] };
  }>;
}

// ─── XML scanning (the DOM stand-in) ────────────────────────────────────────

function findTagEnd(raw: string, start: number): number {
  let quote = "";
  for (let j = start + 1; j < raw.length; j += 1) {
    const c = raw[j];
    if (quote !== "") {
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === ">") return j;
  }
  return -1;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntityAt(
  raw: string,
  i: number,
): { char: string; rawLen: number } | null {
  const semi = raw.indexOf(";", i + 1);
  if (semi === -1 || semi - i > 12) return null;
  const body = raw.slice(i + 1, semi);
  const named = NAMED_ENTITIES[body];
  if (named !== undefined) return { char: named, rawLen: semi - i + 1 };
  if (body[0] === "#") {
    const hex = body[1] === "x" || body[1] === "X";
    const digits = body.slice(hex ? 2 : 1);
    if (hex ? /^[0-9a-fA-F]+$/.test(digits) : /^\d+$/.test(digits)) {
      const code = Number.parseInt(digits, hex ? 16 : 10);
      if (code >= 0 && code <= 0x10ffff) {
        return { char: String.fromCodePoint(code), rawLen: semi - i + 1 };
      }
    }
  }
  return null;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function countStructure(raw: string): DocxStructureCounts {
  const count = (re: RegExp): number => (raw.match(re) ?? []).length;
  return {
    p: count(/<w:p(?=[\s/>])/g),
    tbl: count(/<w:tbl(?=[\s/>])/g),
    tr: count(/<w:tr(?=[\s/>])/g),
    tc: count(/<w:tc(?=[\s/>])/g),
  };
}

// Walk the raw XML once, collecting every w:t text leaf with per-character
// raw offsets, and building the document text as the visible-text flow:
// w:t contents concatenated, paragraph ends / line breaks become "\n",
// tabs become "\t" (gap characters — no node covers them).
export function extractDocxText(raw: string): DocxExtract {
  const text: string[] = [];
  const nodes: WtNode[] = [];
  let inWt = false;
  let cur: WtNode | null = null;
  let inTabs = false; // <w:tabs> tab-stop definitions are not run text
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch !== "<") {
      if (inWt && cur !== null) {
        if (ch === "&") {
          const entity = decodeEntityAt(raw, i);
          if (entity === null) throw new Error("docx_scan_bad_entity");
          text.push(entity.char);
          cur.chars.push({ rawOffset: i, rawLen: entity.rawLen });
          i += entity.rawLen;
        } else {
          text.push(ch);
          cur.chars.push({ rawOffset: i, rawLen: 1 });
          i += 1;
        }
        continue;
      }
      i += 1; // whitespace between tags — not document text
      continue;
    }
    const tagEnd = findTagEnd(raw, i);
    if (tagEnd === -1) throw new Error("docx_scan_unterminated_tag");
    const tag = raw.slice(i, tagEnd + 1);
    const selfClosing = tag.endsWith("/>");
    if (inWt) {
      if (tag === "</w:t>") {
        cur!.rawEnd = i;
        cur!.docEnd = text.length;
        nodes.push(cur!);
        inWt = false;
        cur = null;
        i = tagEnd + 1;
        continue;
      }
      throw new Error("docx_scan_nested_tag_in_wt");
    }
    if (tag === "<w:t>" || /^<w:t[\s][^>]*>$/.test(tag)) {
      cur = {
        rawStart: tagEnd + 1,
        rawEnd: -1,
        docStart: text.length,
        docEnd: -1,
        chars: [],
      };
      inWt = true;
    } else if (/^<w:t\/>$/.test(tag) || /^<w:t[\s][^>]*\/>$/.test(tag)) {
      nodes.push({
        rawStart: tagEnd + 1,
        rawEnd: tagEnd + 1,
        docStart: text.length,
        docEnd: text.length,
        chars: [],
      });
    } else if (tag === "</w:p>" || /^<w:p[\s][^>]*\/>$/.test(tag) || tag === "<w:p/>") {
      text.push("\n");
    } else if (tag === "<w:tabs>" || /^<w:tabs[\s][^>]*>$/.test(tag)) {
      inTabs = true;
    } else if (tag === "</w:tabs>") {
      inTabs = false;
    } else if (/^<w:br[\s>]/.test(tag) || tag === "<w:br/>") {
      text.push("\n");
    } else if (!inTabs && (/^<w:tab[\s>]/.test(tag) || tag === "<w:tab/>")) {
      text.push("\t");
    }
    i = tagEnd + 1;
  }
  if (inWt) throw new Error("docx_scan_unclosed_wt");
  return { text: text.join(""), nodes, counts: countStructure(raw) };
}

// ─── cleanup: tracked deletions + comment markers ───────────────────────────

function isDelOpenBoundary(raw: string, open: number): boolean {
  // "<w:del" must not be the prefix of "<w:delText" etc.
  const next = raw[open + 6];
  return next === undefined || next === " " || next === ">" || next === "/" || next === "\t" || next === "\n";
}

export function cleanDocumentXml(raw: string): DocxCleanResult {
  let out = "";
  let cursor = 0;
  let removedDelTextBlocks = 0;
  let removedCommentMarkers = 0;
  let i = 0;
  while (i < raw.length) {
    if (raw.startsWith("<w:del", i) && isDelOpenBoundary(raw, i)) {
      const tagEnd = findTagEnd(raw, i);
      if (tagEnd === -1) throw new Error("docx_clean_unterminated_del");
      if (!raw.slice(i, tagEnd + 1).endsWith("/>")) {
        const close = raw.indexOf("</w:del>", tagEnd + 1);
        if (close === -1) throw new Error("docx_clean_unclosed_del");
        const block = raw.slice(i, close + 8);
        if (block.includes("<w:delText")) {
          out += raw.slice(cursor, i);
          cursor = close + 8;
          removedDelTextBlocks += 1;
        }
        i = close + 8;
        continue;
      }
    }
    if (/^<w:comment(?:RangeStart|RangeEnd|Reference)[\s/>]/.test(raw.slice(i, i + 40))) {
      const tagEnd = findTagEnd(raw, i);
      if (tagEnd === -1) throw new Error("docx_clean_unterminated_comment_marker");
      const tag = raw.slice(i, tagEnd + 1);
      if (tag.endsWith("/>")) {
        out += raw.slice(cursor, i);
        cursor = tagEnd + 1;
        removedCommentMarkers += 1;
        i = tagEnd + 1;
        continue;
      }
    }
    i += 1;
  }
  out += raw.slice(cursor);
  return { xml: out, removedDelTextBlocks, removedCommentMarkers };
}

// ─── mask variant re-matching (expandMaskVariants) ──────────────────────────

// A star run in a stored mask may surface in documents as halfwidth '*'
// (canonical) or fullwidth '＊' (IME substitution); the run count itself is
// part of the stored mask. Expansion returns the concrete surface variants.
export function expandMaskVariants(mask: string): string[] {
  if (!mask.includes("*")) return [mask];
  const segments = mask.split(/\*+/);
  const runs = mask.match(/\*+/g) ?? [];
  const out: string[] = [mask];
  // Cartesian product over per-run width choices, original mask first.
  let combos: string[][] = [[]];
  for (const run of runs) {
    combos = combos.flatMap((prefix) => [
      [...prefix, "*".repeat(run.length)],
      [...prefix, "＊".repeat(run.length)],
    ]);
  }
  for (const combo of combos) {
    let built = "";
    for (let k = 0; k < segments.length; k += 1) {
      built += segments[k] ?? "";
      built += combo[k] ?? "";
    }
    if (!out.includes(built)) out.push(built);
  }
  return out;
}

export interface TextRange {
  start: number;
  end: number;
  variant?: string;
}

// Locate every occurrence of `find` in document text. When maskVariants is
// set the find surface goes through expandMaskVariants first — the mask
// re-fitting half of the mechanism (the restore path reuses this).
export function locateByText(
  docText: string,
  find: string,
  options: { maskVariants?: boolean } = {},
): TextRange[] {
  const variants =
    options.maskVariants === true ? expandMaskVariants(find) : [find];
  for (const variant of variants) {
    const ranges: TextRange[] = [];
    let from = 0;
    for (;;) {
      const at = docText.indexOf(variant, from);
      if (at === -1) break;
      ranges.push({
        start: at,
        end: at + variant.length,
        ...(variant !== find ? { variant } : {}),
      });
      from = at + variant.length;
    }
    if (ranges.length > 0) return ranges;
  }
  return [];
}

// ─── in-place application ───────────────────────────────────────────────────

interface Segment {
  docStart: number;
  docEnd: number;
  nodes: WtNode[];
}

function buildSegments(nodes: readonly WtNode[]): Segment[] {
  const segments: Segment[] = [];
  let cur: Segment | null = null;
  for (const node of nodes) {
    if (cur !== null && node.docStart === cur.docEnd) {
      cur.nodes.push(node);
      cur.docEnd = node.docEnd;
    } else {
      cur = { docStart: node.docStart, docEnd: node.docEnd, nodes: [node] };
      segments.push(cur);
    }
  }
  return segments;
}

function rawPosOf(node: WtNode, docPos: number): number {
  const len = node.docEnd - node.docStart;
  const idx = docPos - node.docStart;
  if (idx === 0 && len === 0) return node.rawStart;
  if (idx === len) return node.rawEnd;
  if (idx < 0 || idx > len) throw new Error("docx_apply_pos_out_of_node");
  return node.chars[idx].rawOffset;
}

// Splice the changes into the raw XML. Everything outside replaced w:t text
// ranges is copied byte-for-byte, so paragraph/table structure and run
// formatting are untouched (the layout-trace-free guarantee).
export function applyInPlace(
  raw: string,
  extract: DocxExtract,
  changes: readonly DocxChange[],
): string {
  for (let k = 1; k < changes.length; k += 1) {
    if (changes[k].start < changes[k - 1].end) {
      throw new Error("docx_apply_overlapping_changes");
    }
  }
  const segments = buildSegments(extract.nodes);
  let out = "";
  let cursor = 0;
  for (const change of changes) {
    if (change.end <= change.start) continue;
    const seg = segments.find(
      (s) => s.docStart <= change.start && change.end <= s.docEnd,
    );
    if (seg === undefined) {
      throw new Error("docx_apply_change_crosses_gap");
    }
    const covered = seg.nodes.filter(
      (n) => n.docEnd > change.start && n.docStart < change.end,
    );
    if (covered.length === 0) throw new Error("docx_apply_change_empty_coverage");
    const first = covered[0]!;
    const last = covered[covered.length - 1]!;
    out +=
      raw.slice(cursor, rawPosOf(first, change.start)) +
      escapeXml(change.replacement);
    if (covered.length === 1) {
      cursor = rawPosOf(first, change.end);
    } else {
      cursor = first.rawEnd;
      for (let k = 1; k < covered.length - 1; k += 1) {
        const mid = covered[k]!;
        out += raw.slice(cursor, mid.rawStart);
        cursor = mid.rawEnd;
      }
      out += raw.slice(cursor, last.rawStart);
      cursor = rawPosOf(last, change.end);
    }
  }
  out += raw.slice(cursor);
  return out;
}

// ─── receipt spans -> changes ───────────────────────────────────────────────

const scratchLedger = new PlaceholderLedger();

// Alias codes come straight from the receipt (allocation order already
// final); mask renderings are pure functions of (action, type, surface), so
// no ledger state is shared or mutated.
export function spansToChanges(
  originalText: string,
  spans: readonly WritebackSpan[],
): DocxChange[] {
  const changes: DocxChange[] = [];
  for (const span of spans) {
    if (span.action === "keep") continue;
    if (span.end <= span.start) continue;
    const surface = originalText.slice(span.start, span.end);
    let replacement: string;
    if (span.action === "code") {
      if (span.code === undefined) throw new Error("docx_span_missing_code");
      replacement = span.code;
    } else {
      replacement = renderReplacement(
        span.action,
        span.type,
        "",
        surface,
        scratchLedger,
      ).replacement;
    }
    changes.push({ start: span.start, end: span.end, replacement });
  }
  return changes;
}

// ─── package assembly ───────────────────────────────────────────────────────

const COMMENT_PARTS = [
  "word/comments.xml",
  "word/commentsExtended.xml",
  "word/commentsIds.xml",
  "word/commentsExtensible.xml",
];

function stripOverrides(contentTypes: string): string {
  return contentTypes.replace(
    /<Override\b[^>]*PartName="\/word\/comments[^"]*"[^>]*\/>/g,
    "",
  );
}

function stripCommentRelationships(rels: string): string {
  return rels.replace(
    /<Relationship\b[^>]*Target="[^"]*comments[^"]*"[^>]*\/>/g,
    "",
  );
}

async function repackDocx(
  input: Uint8Array,
  docXml: string,
): Promise<{
  docx: Uint8Array;
  removedCommentParts: number;
  trackChangesFlagRemoved: boolean;
}> {
  const zip = await JSZip.loadAsync(input);
  const documentEntry = zip.file("word/document.xml");
  if (documentEntry === null) throw new Error("docx_missing_document_xml");
  zip.file("word/document.xml", docXml);
  let removedCommentParts = 0;
  for (const part of COMMENT_PARTS) {
    if (zip.file(part) !== null) {
      zip.remove(part);
      removedCommentParts += 1;
    }
  }
  const contentTypesEntry = zip.file("[Content_Types].xml");
  if (contentTypesEntry !== null) {
    zip.file(
      "[Content_Types].xml",
      stripOverrides(await contentTypesEntry.async("string")),
    );
  }
  const relsEntry = zip.file("word/_rels/document.xml.rels");
  if (relsEntry !== null) {
    zip.file(
      "word/_rels/document.xml.rels",
      stripCommentRelationships(await relsEntry.async("string")),
    );
  }
  let trackChangesFlagRemoved = false;
  const settingsEntry = zip.file("word/settings.xml");
  if (settingsEntry !== null) {
    const settings = await settingsEntry.async("string");
    if (settings.includes("<w:trackChanges")) {
      const stripped = settings.replace(/<w:trackChanges\b[^>]*\/>/g, "");
      zip.file("word/settings.xml", stripped);
      trackChangesFlagRemoved = true;
    }
  }
  const docx = await zip.generateAsync({ type: "uint8array" });
  return { docx, removedCommentParts, trackChangesFlagRemoved };
}

// ─── rebuilt fallback (fresh document.xml from sanitized text) ─────────────

const FALLBACK_ROOT_TAG =
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">';
const FALLBACK_SECTPR =
  '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>';

function buildRebuiltDocumentXml(
  originalRaw: string,
  sanitizedText: string,
): string {
  const rootMatch = /<w:document[^>]*>/.exec(originalRaw);
  const rootTag = rootMatch !== null ? rootMatch[0] : FALLBACK_ROOT_TAG;
  const lines = sanitizedText.split("\n");
  // The rebuilt body emits "\n" after every paragraph; a document-text that
  // already ends with one must not grow an extra empty paragraph.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const paragraphs = lines
    .map(
      (line) =>
        `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`,
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
    rootTag +
    "<w:body>" +
    paragraphs +
    FALLBACK_SECTPR +
    "</w:body></w:document>"
  );
}

// ─── verification (the two machine evidences) ───────────────────────────────

// In-place: structure counts must match pre-sanitize counts and the extracted
// output text must equal the sanitized plain text exactly. Rebuilt: structure
// comparison does not apply (fresh body); the rebuilt body emits one "\n"
// after every paragraph, so the expected text gains that trailing newline.
async function verifyOutput(
  docx: Uint8Array,
  countsBefore: DocxStructureCounts,
  expectedText: string,
  expectSameStructure: boolean,
): Promise<{ ok: true; counts: DocxStructureCounts; text: string } | { ok: false; reason: string }> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(docx);
  } catch {
    return { ok: false, reason: "zip_reparse_failed" };
  }
  const entry = zip.file("word/document.xml");
  if (entry === null) return { ok: false, reason: "missing_document_xml" };
  const raw = await entry.async("string");
  const counts = countStructure(raw);
  if (expectSameStructure) {
    if (
      counts.p !== countsBefore.p ||
      counts.tbl !== countsBefore.tbl ||
      counts.tr !== countsBefore.tr ||
      counts.tc !== countsBefore.tc
    ) {
      return { ok: false, reason: "structure_diff" };
    }
  }
  if (raw.includes("<w:delText")) return { ok: false, reason: "delText_residual" };
  if (/<w:comment(?:RangeStart|RangeEnd|Reference)[\s/>]/.test(raw)) {
    return { ok: false, reason: "comment_marker_residual" };
  }
  for (const part of COMMENT_PARTS) {
    if (zip.file(part) !== null) return { ok: false, reason: "comment_part_residual" };
  }
  let extract: DocxExtract;
  try {
    extract = extractDocxText(raw);
  } catch (error) {
    return {
      ok: false,
      reason: `reparse_failed:${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const rebuiltExpected = expectedText.endsWith("\n")
    ? expectedText
    : expectedText + "\n";
  const textMatches = expectSameStructure
    ? extract.text === expectedText
    : extract.text === rebuiltExpected;
  if (!textMatches) {
    return { ok: false, reason: "text_roundtrip_mismatch" };
  }
  return { ok: true, counts, text: extract.text };
}

// ─── orchestration ──────────────────────────────────────────────────────────

export async function scrubDocxBuffer(
  input: Uint8Array,
  engine: SpanSource,
  options: ScrubDocxOptions = {},
): Promise<ScrubDocxResult> {
  const zip = await JSZip.loadAsync(input);
  const documentEntry = zip.file("word/document.xml");
  if (documentEntry === null) throw new Error("docx_missing_document_xml");
  const rawDoc = await documentEntry.async("string");

  const cleaned = cleanDocumentXml(rawDoc);
  const extract = extractDocxText(cleaned.xml);
  const scrub = await engine.scrubText(extract.text);
  const changes = spansToChanges(extract.text, scrub.receipt.spans);
  // Layout-trace-free evidence is measured against the pre-sanitize document
  // (AGY 断言 2: 脱敏前后 <w:p>/<w:tbl>/<w:tr>/<w:tc> 计数一致).
  const countsBefore = countStructure(rawDoc);

  let strategy = options.strategy ?? "in_place";
  let fallbackReason: string | undefined;
  let docXmlOut: string;
  if (strategy === "rebuilt") {
    docXmlOut = buildRebuiltDocumentXml(rawDoc, scrub.text);
  } else {
    try {
      docXmlOut = applyInPlace(cleaned.xml, extract, changes);
    } catch (error) {
      strategy = "rebuilt";
      fallbackReason = error instanceof Error ? error.message : String(error);
      docXmlOut = buildRebuiltDocumentXml(rawDoc, scrub.text);
    }
  }

  let packed = await repackDocx(input, docXmlOut);
  let verify = await verifyOutput(
    packed.docx,
    countsBefore,
    scrub.text,
    strategy === "in_place",
  );
  if (!verify.ok && strategy === "in_place") {
    strategy = "rebuilt";
    fallbackReason = `verify:${verify.reason}`;
    docXmlOut = buildRebuiltDocumentXml(rawDoc, scrub.text);
    packed = await repackDocx(input, docXmlOut);
    verify = await verifyOutput(packed.docx, countsBefore, scrub.text, false);
  }
  if (!verify.ok) {
    throw new Error(`docx_verify_failed:${verify.reason}`);
  }

  // Residual honesty: how many span surfaces still appear in the output text
  // (detection-layer misses reported, not silently swallowed).
  let residualHits = 0;
  for (const span of scrub.receipt.spans) {
    if (span.action === "keep") continue;
    if (verify.text.includes(extract.text.slice(span.start, span.end))) {
      residualHits += 1;
    }
  }

  return {
    docx: packed.docx,
    text: scrub.text,
    receipt: scrub.receipt,
    writeback: {
      strategy,
      ...(fallbackReason !== undefined ? { fallbackReason } : {}),
      structure: { before: countsBefore, after: verify.counts },
      replacementsApplied: changes.length,
      removedDelTextBlocks: cleaned.removedDelTextBlocks,
      removedCommentParts: packed.removedCommentParts,
      removedCommentMarkers: cleaned.removedCommentMarkers,
      trackChangesFlagRemoved: packed.trackChangesFlagRemoved,
      zipReparsed: true,
      textRoundTrip: true,
      residualHits,
    },
  };
}
