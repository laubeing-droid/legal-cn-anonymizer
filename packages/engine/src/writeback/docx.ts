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
// Ticket 13 (aggregated ledger row B7, the vendor-switch trio + the text-
// watermark ignore strategy): header/footer, comment and watermark removal
// are engine switches (default OFF, enable-able per call — the switch design
// comes from the zero-trust vendor's toggle panel). Every OFF state must not
// leak, so kept parts are sanitized in place with the same engine/mode/ledger
// as the body (header/footer text and comment text join the scrub flow; kept
// comment w:author/w:initials metadata is full-masked and booked). Text-type
// watermarks (VML textpath attributes) now join the same scrub flow. The
// production rework removed the old ignore policy after an actual residual
// counterexample. Watermark shape removal strips the canonical Word VML forms
// (w:pict carrying w:textpath or a PowerPlusWaterMarkObject shape) from kept
// header parts; header/footer removal deletes the parts outright (references,
// content-type overrides, rels and part rels included).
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

import type { Action, Mode } from "../modes.ts";
import type { CodeLedger } from "../ledger/ledger.ts";
import { loadCanon, type Canon } from "../rules/canon.ts";
import { CHECKSUM_CANDIDATE_REASON } from "../rules/engine.ts";
import { physicalEdits } from "./gaps.ts";
import { countSurfaceResiduals, outputEditsFromSpans, renderMask, spliceChanges } from "./text.ts";
import {
  headerColumnSemantics,
  renderHeaderHitSpan,
  structuralSpansForCell,
  type TableHeaderColumnReceipt,
} from "./table-header.ts";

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

/** One table cell over the document text flow (ticket 10 Word table engine,
 *  ledger B6): each <w:tbl> gets its own 1-based id (nesting-aware — a
 *  nested table is its own table), rows and columns are 1-based per table,
 *  and [docStart, docEnd) brackets the cell's text (trailing paragraph "\n"
 *  included). Header-row semantics scan these ranges. */
export interface DocxTableCell {
  table: number;
  row: number;
  col: number;
  docStart: number;
  docEnd: number;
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
  /** Table cell ranges (ticket 10 Word table engine). */
  cells: DocxTableCell[];
}

export interface DocxCleanResult {
  xml: string;
  removedDelTextBlocks: number;
  removedCommentMarkers: number;
}

// Ticket 13 switch receipt groups (present when the switch state produced
// observable numbers): removal counts, keep-state sanitization counts and the
// kept-part residual honesty (original span surfaces still present in kept
// part text — detection-layer misses reported, never swallowed).
export interface DocxHeaderFooterReceipt {
  removedParts: number;
  keptParts: number;
  /** Engine spans applied inside kept header/footer part text. */
  sanitizedSurfaces: number;
  /** Original span surfaces still present in kept part text (0 expected). */
  keptResidualHits: number;
  /** Kept parts that fell back to the rebuilt form (dual-path, per part). */
  rebuiltParts?: number;
}

export interface DocxCommentsReceipt {
  removed: boolean;
  /** Comment-text spans applied in place (kept path). */
  keptSanitizedSurfaces: number;
  /** w:author/w:initials attribute values full-masked and booked (kept path). */
  authorSurfacesMasked: number;
  keptResidualHits: number;
}

export interface DocxWatermarkReceipt {
  textWatermarksScanned?: number;
  textWatermarksSanitized?: number;
  /** Watermark w:pict blocks stripped from kept header parts. */
  removedShapes: number;
  /** Compatibility counter; production paths now scan kept targets, so 0. */
  textWatermarksIgnored: number;
}

export interface DocxWritebackReceipt {
  packageSurfaces?: { metadataPartsRemoved: number; customXmlPartsRemoved: number; revisionAuthorsMasked: number; externalTargetsScanned: number; externalTargetsChanged: number; externalRelationshipsRemoved?:number };
  additionalStories?: { parts: number; replacements: number; textRoundTrip: boolean; residualHits: number };
  fieldInstructions?: { scanned: number; structurePreserved: boolean; hyperlinkClickability: "not_verified" };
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
  // 票38: input-text offsets of the main-body residual occurrences, tagged
  // with the writer-walk channel (0 = the document body). Offsets only —
  // never a surface; the review maps them into panel coordinates.
  residualRanges?: { fragment: number; start: number; end: number }[];
  // Word table engine (ticket 10, ledger B6): table/cell bookkeeping and
  // the header-row semantic map.
  tables: number;
  tableCells: number;
  headerColumns: TableHeaderColumnReceipt[];
  /** Extra spans contributed by the header semantics. */
  headerHits: number;
  // Ticket 13 switch receipts (B7).
  headerFooter?: DocxHeaderFooterReceipt;
  comments?: DocxCommentsReceipt;
  watermark?: DocxWatermarkReceipt;
}

export interface ScrubDocxResult {
  docx: Uint8Array;
  /** Sanitized plain text (what the document now carries). */
  text: string;
  /** Receipt spans carry document-text offsets, never original surfaces. */
  receipt: unknown;
  writeback: DocxWritebackReceipt;
  /** The code table used by this run — body and kept parts share it (one
   *  surface = one code across the whole package). */
  ledger: CodeLedger;
}

export interface ScrubDocxOptions {
  /** Caller-forced dual-path choice (in_place default, rebuilt fallback). */
  strategy?: "in_place" | "rebuilt";
  /** 1-based header row indices applied per table (ticket 10 Word table
   *  engine; the spreadsheetHeaderSearchRows idea for docx tables).
   *  Default [1]. */
  tableHeaderRows?: readonly number[];
  // ── Ticket 13 switches (ledger row B7, the vendor toggle trio) ───────────
  // All default OFF per the ticket face (removals are opt-in, enable-able
  // per call). Every OFF state must not leak: kept parts are sanitized in
  // place with the same engine/mode/ledger as the body.
  /** Remove word/header*.xml + word/footer*.xml parts outright (references,
   *  content-type overrides, rels and part rels included). Default false
   *  (keep-state: part text scrubbed in place). */
  removeHeaderFooter?: boolean;
  /** Strip watermark shapes (canonical Word VML: w:pict carrying w:textpath
   *  or a PowerPlusWaterMarkObject shape) from kept header parts. Default
   *  false (keep-state: text-type watermark strings are sanitized). */
  removeWatermark?: boolean;
  /** Remove comment parts + markers + overrides + rels (the ticket-4
   *  cleanup, now switch-gated). Default false (keep-state: comment parts
   *  stay, their text is scrubbed in place and w:author/w:initials values
   *  are full-masked and booked). */
  removeComments?: boolean;
}

// A minimal span shape (subset of the engine receipt span) so this module
// stays decoupled from the engine import graph.
export interface WritebackSpan {
  start: number;
  end: number;
  type: string;
  action: Action;
  code?: string;
  /** Ticket F3: "id_checksum_mismatch" on checksumCandidate keep spans —
   *  header semantics mask over candidates (they are not dispositions). */
  reason?: string;
}

// The engine satisfies this structurally: scrubText accepts the ticket-10
// options seam ({ledger}), the receipt carries the mode, and the result
// carries the ledger used (header-hit rendering needs both).
interface SpanSource {
  scrubText(text: string, options?: { ledger?: CodeLedger; locator?: string }): Promise<{
    text: string;
    receipt: { spans: WritebackSpan[]; mode: Mode };
    ledger: CodeLedger;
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

export function decodeXmlAttribute(value:string):string {
  let result='';
  for(let i=0;i<value.length;) {
    if(value[i]!=='&'){result+=value[i++];continue;}
    const entity=decodeEntityAt(value,i);
    if(!entity) throw new Error('docx_xml_attribute_entity_invalid');
    result+=entity.char;i+=entity.rawLen;
  }
  return result;
}

const escapeXmlAttribute=(value:string)=>escapeXml(value).replace(/"/g,'&quot;').replace(/'/g,'&apos;');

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
  const cells: DocxTableCell[] = [];
  let inWt = false;
  let cur: WtNode | null = null;
  let inTabs = false; // <w:tabs> tab-stop definitions are not run text
  let tableCounter = 0;
  // Stack of open <w:tbl> scopes (nesting-aware row/col counters).
  const tableStack: Array<{ id: number; row: number; col: number }> = [];
  let openCell: DocxTableCell | null = null;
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
      if (tag === "</w:t>" || tag === "</w:instrText>") {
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
    if (/^<w:(?:t|instrText)(?:\s[^>]*)?>$/.test(tag)) {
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
    } else if (/^<w:tbl[\s>]/.test(tag) || tag === "<w:tbl>") {
      tableCounter += 1;
      tableStack.push({ id: tableCounter, row: 0, col: 0 });
    } else if (tag === "</w:tbl>") {
      tableStack.pop();
    } else if (
      (/^<w:tr[\s>]/.test(tag) || tag === "<w:tr>") &&
      tableStack.length > 0
    ) {
      tableStack[tableStack.length - 1]!.row += 1;
      tableStack[tableStack.length - 1]!.col = 0;
    } else if (
      (/^<w:tc[\s][^>]*\/>$/.test(tag) || tag === "<w:tc/>") &&
      tableStack.length > 0
    ) {
      // Self-closing empty cell: counts as a column, carries no text.
      const top = tableStack[tableStack.length - 1]!;
      top.col += 1;
      cells.push({
        table: top.id,
        row: top.row,
        col: top.col,
        docStart: text.length,
        docEnd: text.length,
      });
    } else if (
      (/^<w:tc[\s>]/.test(tag) || tag === "<w:tc>") &&
      tableStack.length > 0
    ) {
      const top = tableStack[tableStack.length - 1]!;
      top.col += 1;
      openCell = {
        table: top.id,
        row: top.row,
        col: top.col,
        docStart: text.length,
        docEnd: -1,
      };
    } else if (tag === "</w:tc>" && openCell !== null) {
      openCell.docEnd = text.length;
      cells.push(openCell);
      openCell = null;
    }
    i = tagEnd + 1;
  }
  if (inWt) throw new Error("docx_scan_unclosed_wt");
  return { text: text.join(""), nodes, counts: countStructure(raw), cells };
}

// ─── cleanup: tracked deletions + comment markers ───────────────────────────

function isDelOpenBoundary(raw: string, open: number): boolean {
  // "<w:del" must not be the prefix of "<w:delText" etc.
  const next = raw[open + 6];
  return next === undefined || next === " " || next === ">" || next === "/" || next === "\t" || next === "\n";
}

export function cleanDocumentXml(
  raw: string,
  options: { stripCommentMarkers?: boolean } = {},
): DocxCleanResult {
  // Comment markers are stripped only when the comments themselves are
  // removed (ticket 13 switch): keeping comments means keeping the markers
  // that anchor them in the text.
  const stripMarkers = options.stripCommentMarkers ?? true;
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
        if (block.includes("<w:delText") || block.includes("<w:delInstrText")) {
          out += raw.slice(cursor, i);
          cursor = close + 8;
          removedDelTextBlocks += 1;
        }
        i = close + 8;
        continue;
      }
    }
    if (
      stripMarkers &&
      /^<w:comment(?:RangeStart|RangeEnd|Reference)[\s/>]/.test(raw.slice(i, i + 40))
    ) {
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

// ─── ticket 13: header/footer reference strip + watermark shapes ────────────

// Remove <w:headerReference/> / <w:footerReference/> elements from the body's
// sectPr (always self-closing, attribute-only). The parts themselves are
// dropped at repack time; a leftover reference would point at a missing rel
// target, so the output verification asserts none remain.
export function stripHeaderFooterReferences(docXml: string): {
  xml: string;
  removed: number;
} {
  const re = /<w:(?:header|footer)Reference\b[^>]*\/>/g;
  const removed = (docXml.match(re) ?? []).length;
  return { xml: docXml.replace(re, ""), removed };
}

// Canonical Word watermarks live in header parts as a VML <w:pict> block:
// text watermark = <v:shape ...><v:textpath string="..."/></v:shape>, picture
// watermark = a shape carrying id="PowerPlusWaterMarkObject...". w:pict
// blocks do not nest, so an index scan is exact. Returns the stripped XML,
// how many watermark pict blocks were removed, and how many text-type
// watermarks remain (the input-side-ignored ones).
export function stripWatermarkShapes(raw: string): {
  xml: string;
  removedPicts: number;
  textWatermarksLeft: number;
} {
  let out = "";
  let cursor = 0;
  let removedPicts = 0;
  let i = 0;
  for (;;) {
    const open = raw.indexOf("<w:pict", i);
    if (open === -1) break;
    if (raw.startsWith("<w:pict/>", open)) {
      i = open + "<w:pict/>".length; // empty self-closing pict is inert
      continue;
    }
    const close = raw.indexOf("</w:pict>", open);
    if (close === -1) throw new Error("docx_watermark_unclosed_pict");
    const block = raw.slice(open, close + "</w:pict>".length);
    i = close + "</w:pict>".length;
    if (/(?:[\w.-]+:)?textpath|PowerPlusWaterMarkObject/.test(block)) {
      out += raw.slice(cursor, open);
      cursor = i;
      removedPicts += 1;
    }
  }
  out += raw.slice(cursor);
  const textWatermarksLeft = (out.match(/<v:textpath\b/g) ?? []).length;
  return { xml: out, removedPicts, textWatermarksLeft };
}

// Comment author metadata (w:author / w:initials attribute values) carries
// name-class PII. Kept-path semantics (ticket 13): full-masked and booked.
// Values are collected with entity-aware decoding; a value that fails to
// decode cleanly is left untouched (fail-closed skip, reported by count).
export interface CommentAuthorSurface {
  attr: "w:author" | "w:initials";
  rawStart: number;
  rawEnd: number;
  surface: string;
}

export function collectCommentAuthorSurfaces(raw: string): CommentAuthorSurface[] {
  const out: CommentAuthorSurface[] = [];
  const re = /\b(w:author|w:initials)\s*=\s*(["'])([\s\S]*?)\2/g;
  for (const match of raw.matchAll(re)) {
    const attr = match[1] as "w:author" | "w:initials";
    const rawValue = match[3];
    if (rawValue.length === 0) continue;
    let surface = "";
    let ok = true;
    for (let i = 0; i < rawValue.length; ) {
      if (rawValue[i] === "&") {
        const entity = decodeEntityAt(rawValue, i);
        if (entity === null) {
          ok = false;
          break;
        }
        surface += entity.char;
        i += entity.rawLen;
      } else {
        surface += rawValue[i];
        i += 1;
      }
    }
    if (!ok) throw new Error("docx_metadata_entity_invalid");
    if (surface.length === 0) continue;
    const valueStart = match.index! + match[0].indexOf(match[2]!) + 1;
    out.push({ attr, rawStart: valueStart, rawEnd: valueStart + rawValue.length, surface });
  }
  return out;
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
      replacement = renderMask(span.action, span.type, surface);
    }
    changes.push(...physicalEdits(span.start, surface, replacement));
  }
  return changes;
}

// ─── header-row semantics over table cells (ticket 10, ledger B6) ───────────

export interface DocxHeaderHitChange {
  change: DocxChange;
  /** The original surface of the hit (residual bookkeeping). */
  surface: string;
}

/** Scan each table's header rows for field-class keywords and produce
 *  structural changes for data cells under matching columns. Engine spans
 *  (already computed) win overlaps — header hits fill only the gaps. */
function headerHitChanges(
  extract: DocxExtract,
  scrubbedSpans: readonly WritebackSpan[],
  canon: Canon,
  mode: Mode,
  ledger: CodeLedger,
  options: { tableHeaderRows?: readonly number[] },
): { changes: DocxChange[]; columns: TableHeaderColumnReceipt[]; hits: number; surfaces: string[] } {
  const headerRows = new Set<number>();
  for (const row of options.tableHeaderRows ?? [1]) {
    if (!Number.isInteger(row) || row < 1) {
      throw new Error(`docx_bad_table_header_row: ${String(row)}`);
    }
    headerRows.add(row);
  }
  const columns: TableHeaderColumnReceipt[] = [];
  const changes: DocxChange[] = [];
  const surfaces: string[] = [];
  let hits = 0;

  // Semantic columns per (table, col): first header cell with a keyword wins.
  const semantics = new Map<string, { category: string; keyword: string; structural: boolean; applied: boolean }>();
  for (const cell of extract.cells) {
    if (!headerRows.has(cell.row)) continue;
    const headerText = extract.text
      .slice(cell.docStart, cell.docEnd)
      .replace(/\n+$/, "")
      .trim();
    if (headerText.length === 0) continue;
    const sem = headerColumnSemantics(headerText, canon);
    if (sem === null) continue;
    const key = `${cell.table}:${cell.col}`;
    if (semantics.has(key)) continue;
    semantics.set(key, {
      category: sem.hit.category,
      keyword: sem.hit.keyword,
      structural: sem.structural,
      applied: sem.applied,
    });
    columns.push({
      locator: `table${cell.table}`,
      column: String(cell.col),
      row: cell.row,
      keyword: sem.hit.keyword,
      category: sem.hit.category,
      structural: sem.structural,
      applied: sem.applied,
    });
  }

  for (const cell of extract.cells) {
    if (headerRows.has(cell.row)) continue;
    const sem = semantics.get(`${cell.table}:${cell.col}`);
    if (sem === undefined || !sem.structural) continue;
    const cellText = extract.text.slice(cell.docStart, cell.docEnd);
    const structural = structuralSpansForCell(canon, sem.category, cellText);
    for (const span of structural) {
      // Document-text offsets; engine hits win overlaps. Ticket F3: a
      // checksum candidate is the low-confidence tail, not an engine
      // disposition — the deterministic header semantics mask over it
      // (station-3 tier 1: 结构化字段规则永远赢，犹豫先遮).
      const docStart = cell.docStart + span.start;
      const docEnd = cell.docStart + span.end;
      if (
        scrubbedSpans.some(
          (engineSpan) =>
            engineSpan.reason !== CHECKSUM_CANDIDATE_REASON &&
            docStart < engineSpan.end &&
            engineSpan.start < docEnd,
        )
      ) {
        continue;
      }
      const rendered = renderHeaderHitSpan({
        canon,
        mode,
        ledger,
        cellText,
        start: span.start,
        end: span.end,
        category: sem.category,
      });
      if (rendered === null) continue;
      changes.push({
        start: docStart,
        end: docEnd,
        replacement: rendered.action === "code" ? rendered.code! : rendered.replacement!,
      });
      surfaces.push(cellText.slice(span.start, span.end));
      hits += 1;
    }
  }
  changes.sort((a, b) => a.start - b.start);
  return { changes, columns, hits, surfaces };
}

// ─── package assembly ───────────────────────────────────────────────────────

const COMMENT_PARTS = [
  "word/comments.xml",
  "word/commentsExtended.xml",
  "word/commentsIds.xml",
  "word/commentsExtensible.xml",
  "word/people.xml",
];

function stripOverrides(contentTypes: string, removeComments: boolean, removeHeaderFooter: boolean): string {
  let out = contentTypes.replace(/<Override\b[^>]*PartName="\/word\/people\.xml"[^>]*\/>/g, "");
  if (removeComments) {
    out = out.replace(
      /<Override\b[^>]*PartName="\/word\/(?:comments|people)[^"]*"[^>]*\/>/g,
      "",
    );
  }
  // Ticket 13: removed header/footer parts lose their content-type overrides.
  if (removeHeaderFooter) out = out.replace(
    /<Override\b[^>]*PartName="\/word\/(?:header|footer)\d*\.xml"[^>]*\/>/g,
    "",
  );
  return out;
}

function stripCommentRelationships(rels: string, removeComments: boolean, removeHeaderFooter: boolean): string {
  let out = rels.replace(/<Relationship\b[^>]*Target="[^"]*people\.xml"[^>]*\/>/g, "");
  if (removeComments) {
    out = out.replace(
      /<Relationship\b[^>]*Target="[^"]*(?:comments|people)[^"]*"[^>]*\/>/g,
      "",
    );
  }
  // Ticket 13: removed header/footer parts lose their relationship entries.
  if (removeHeaderFooter) out = out.replace(
    /<Relationship\b[^>]*Target="[^"]*(?:header|footer)\d*\.xml"[^>]*\/>/g,
    "",
  );
  return out;
}

interface RepackRemovals {
  externalLinksRemoved:ReadonlyMap<string,ReadonlySet<string>>;
  removeWatermark: boolean;
  engine: SpanSource;
  ledger: CodeLedger;
  /** Strip comment parts, markers-adjacent overrides and rels entries. */
  removeComments: boolean;
  /** Header/footer part names to drop (with their part rels + overrides). */
  headerFooterParts: readonly string[];
  /** Kept-part sanitized XMLs to swap in (keep-state scrub output). */
  partOverrides: ReadonlyMap<string, string>;
}

async function repackDocx(
  zip: JSZip,
  docXml: string,
  removals: RepackRemovals,
): Promise<{
  docx: Uint8Array;
  removedCommentParts: number;
  removedHeaderFooterParts: number;
  trackChangesFlagRemoved: boolean;
  metadataPartsRemoved: number;
  customXmlPartsRemoved: number;
  watermarkTargetsScanned: number;
  watermarkTargetsChanged: number;
  revisionAuthorsMasked: number;
  additionalWatermarksRemoved: number;
}> {
  // Central-directory annotations are independent of package XML and the
  // document properties. A reader can inspect both even without opening Word.
  (zip as JSZip & { comment?: string }).comment = "";
  for (const entry of Object.values(zip.files)) entry.comment = "";
  const documentEntry = zip.file("word/document.xml");
  if (documentEntry === null) throw new Error("docx_missing_document_xml");
  zip.file("word/document.xml", docXml);
  // Keep-state part overrides must land before any removal pass (a part is
  // either overridden or removed, never both).
  for (const [name, xml] of removals.partOverrides) {
    zip.file(name, xml);
  }
  const metadataParts = Object.keys(zip.files).filter(name => !zip.files[name]!.dir && name.startsWith("docProps/"));
  for (const name of metadataParts) zip.remove(name);
  const customXmlParts = Object.keys(zip.files).filter(name => !zip.files[name]!.dir && name.startsWith("customXml/"));
  for (const name of customXmlParts) zip.remove(name);
  for (const name of Object.keys(zip.files).filter(name => /\.rels$/.test(name))) {
    const raw = await zip.file(name)!.async("string");
    zip.file(name, raw.replace(/<Relationship\b[^>]*\/>/g, tag => /Type=["'][^"']*\/(?:metadata\/core-properties|extended-properties|custom-properties|thumbnail|customXml|customXmlProps)["']/.test(tag) ? "" : tag));
  }
  let removedCommentParts = 0;
  {
    for (const part of COMMENT_PARTS) {
      if (!removals.removeComments && part !== "word/people.xml") continue;
      if (zip.file(part) !== null) {
        zip.remove(part);
        zip.remove("word/_rels/" + part.slice(5) + ".rels");
        removedCommentParts += 1;
      }
    }
  }
  let removedHeaderFooterParts = 0;
  for (const part of removals.headerFooterParts) {
    if (zip.file(part) !== null) {
      zip.remove(part);
      removedHeaderFooterParts += 1;
    }
    const partRels = `word/_rels/${part.slice("word/".length)}.rels`;
    if (zip.file(partRels) !== null) zip.remove(partRels);
  }
  const contentTypesEntry = zip.file("[Content_Types].xml");
  if (contentTypesEntry !== null) {
    zip.file(
      "[Content_Types].xml",
      stripOverrides(await contentTypesEntry.async("string"), removals.removeComments, removals.headerFooterParts.length > 0).replace(/<Override\b[^>]*PartName=["']\/(?:docProps|customXml)\/[^"']*["'][^>]*\/>/g, ""),
    );
  }
  const relsEntry = zip.file("word/_rels/document.xml.rels");
  if (relsEntry !== null) {
    zip.file(
      "word/_rels/document.xml.rels",
      stripCommentRelationships(await relsEntry.async("string"), removals.removeComments, removals.headerFooterParts.length > 0),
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
  let watermarkTargetsScanned = 0;
  let watermarkTargetsChanged = 0;
  let revisionAuthorsMasked = 0;
  let additionalWatermarksRemoved = 0;
  for (const name of Object.keys(zip.files).filter(path => /^word\/.*\.xml$/.test(path))) {
    let xml = await zip.file(name)!.async("string");
    const links=removals.externalLinksRemoved.get(name);
    if(links) xml=xml.replace(/<w:hyperlink\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:hyperlink>)/g,(whole,attrs:string,text:string|undefined)=>{
      const id=/\br:id\s*=\s*(["'])(.*?)\1/.exec(attrs)?.[2];
      return id&&links.has(id)?text??'':whole;
    });
    if (removals.removeWatermark) { const stripped=stripWatermarkShapes(xml); xml=stripped.xml; additionalWatermarksRemoved+=stripped.removedPicts; }
    if (customXmlParts.length > 0) xml = xml.replace(/<w:dataBinding\b[^>]*\/>/g, "");
    if (name !== "word/comments.xml") for (const author of collectCommentAuthorSurfaces(xml).reverse()) {
      if (/^\*+$/.test(author.surface)) continue;
      const masked = renderMask("fullMask", "name", author.surface);
      xml = xml.slice(0, author.rawStart) + escapeXml(masked) + xml.slice(author.rawEnd);
      removals.ledger.recordMask({ surface: author.surface, splitTag: null }, "fullMask", masked);
      revisionAuthorsMasked += 1;
    }
    const replacements: {start:number;end:number;replacement:string}[] = [];
    // XML attributes can carry real content, including the source path of
    // a drawing, a field value, or text used by screen readers. Feed each
    // value through the same location-aware review as visible paragraphs.
    const fields: Record<string, readonly string[]> = {
      textpath: ["string"], docPr: ["name", "descr", "title"], cNvPr: ["name", "descr", "title"],
      fldSimple: ["w:instr"], hyperlink: ["w:tooltip"], docVar: ["w:name", "w:val"],
      alias: ["w:val"], tag: ["w:val"],
    };
    for (const shape of xml.matchAll(/<(?:[\w.-]+:)?(docPr|cNvPr|fldSimple|hyperlink|docVar|alias|tag|textpath)(?=[\s/>])/g)) {
      const end = findTagEnd(xml, shape.index);
      if (end < 0) throw Error("docx_xml_tag_unclosed");
      const element = shape[1]!;
      const tag = xml.slice(shape.index, end+1);
      for (const attr of tag.matchAll(/\s([\w:.-]+)\s*=\s*(["'])([\s\S]*?)\2/g)) {
        if (!attr[3] || !fields[element]!.includes(attr[1]!)) continue;
        const value = decodeXmlAttribute(attr[3]);
        const locator = element==="textpath" ? "水印" : element==="docPr" || element==="cNvPr" ? "图形说明" : "字段及说明";
        const scrub = await removals.engine.scrubText(value, { ledger: removals.ledger, locator });
        const changed = value !== scrub.text;
        if (element==="textpath") {
          watermarkTargetsScanned++;
          if (changed) watermarkTargetsChanged++;
        }
        if (!changed) continue;
        const start = shape.index + attr.index + attr[0].indexOf(attr[2]!) + 1;
        replacements.push({start,end:start+attr[3].length,replacement:escapeXmlAttribute(scrub.text)});
      }
    }
    for (const replacement of replacements.reverse()) xml = xml.slice(0,replacement.start) + replacement.replacement + xml.slice(replacement.end);
    // Compress freshly serialized XML, not opaque streams supplied by the
    // sender. Large style sheets otherwise dwarf a short legal document.
    zip.file(name, xml, {compression:"DEFLATE", compressionOptions:{level:1}});
  }
  const docx = await zip.generateAsync({ type: "uint8array" });
  return { docx, removedCommentParts, removedHeaderFooterParts, trackChangesFlagRemoved, metadataPartsRemoved: metadataParts.length, customXmlPartsRemoved: customXmlParts.length, watermarkTargetsScanned, watermarkTargetsChanged, revisionAuthorsMasked, additionalWatermarksRemoved };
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

// Ticket 13 keep-state dual-path: a header/footer part whose in-place apply
// fails rebuilds from its sanitized text (plain paragraph hosts — the same
// shape as the body fallback). The root tag (w:hdr/w:ftr and its namespaces)
// is preserved from the original part.
function buildRebuiltPartXml(originalRaw: string, sanitizedText: string): string {
  const rootMatch = /<w:(?:hdr|ftr)[^>]*>/.exec(originalRaw);
  const isHeader = rootMatch !== null && rootMatch[0].startsWith("<w:hdr");
  const rootTag =
    rootMatch !== null
      ? rootMatch[0]
      : `<w:${isHeader ? "hdr" : "ftr"} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`;
  const lines = sanitizedText.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const paragraphs = lines
    .map(
      (line) =>
        `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`,
    )
    .join("");
  return rootTag + paragraphs + `</w:${isHeader ? "hdr" : "ftr"}>`;
}

// ─── verification (the two machine evidences) ───────────────────────────────

// In-place: structure counts must match pre-sanitize counts and the extracted
// output text must equal the sanitized plain text exactly. Rebuilt: structure
// comparison does not apply (fresh body); the rebuilt body emits one "\n"
// after every paragraph, so the expected text gains that trailing newline.
interface VerifySwitches {
  removeComments: boolean;
  removeHeaderFooter: boolean;
}

async function verifyOutput(
  docx: Uint8Array,
  countsBefore: DocxStructureCounts,
  expectedText: string,
  expectSameStructure: boolean,
  switches: VerifySwitches,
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
  if (zip.file("word/people.xml") !== null) return { ok: false, reason: "people_part_residual" };
  // Comment residuals are asserted only when removal was requested (ticket 13
  // switch): the keep-state path intentionally keeps parts and markers, with
  // their text sanitized and verified by the keep-state pass itself.
  if (switches.removeComments) {
    if (/<w:comment(?:RangeStart|RangeEnd|Reference)[\s/>]/.test(raw)) {
      return { ok: false, reason: "comment_marker_residual" };
    }
    for (const part of COMMENT_PARTS) {
      if (zip.file(part) !== null) return { ok: false, reason: "comment_part_residual" };
    }
  }
  // Removed header/footer parts must be gone outright — a leftover part or a
  // dangling reference would point at a missing rel target.
  if (switches.removeHeaderFooter) {
    let headerFooterResidual = false;
    zip.forEach((path, entry) => {
      if (!entry.dir && /^word\/(?:header|footer)\d*\.xml$/.test(path)) {
        headerFooterResidual = true;
      }
    });
    if (headerFooterResidual) return { ok: false, reason: "header_footer_part_residual" };
    if (/<w:(?:header|footer)Reference\b/.test(raw)) {
      return { ok: false, reason: "header_footer_reference_residual" };
    }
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

const WORD_NAMESPACE = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

/** Canonicalize names, not text or attribute values. XML prefixes are aliases;
 * the offset writer consumes w: names after this namespace-aware lexical pass. */
export function normalizeXmlNames(raw: string, namespace=WORD_NAMESPACE, prefix='w', rootName?:string): string {
  const frames: { namespaces: Map<string, string>; name: string; emittedW: boolean }[] = [{ namespaces: new Map(), name: "", emittedW: false }];
  const attribute = /([^\s=<>/]+)(\s*=\s*)(["'])([\s\S]*?)\3/g;
  let cursor = 0;
  let output = "";
  for (let start = raw.indexOf("<"); start >= 0; start = raw.indexOf("<", cursor)) {
    output += raw.slice(cursor, start);
    let end: number;
    if (raw.startsWith("<!--", start)) { end = raw.indexOf("-->", start + 4); if (end < 0) throw new Error("docx_xml_comment_unclosed"); cursor = end + 3; continue; }
    else if (raw.startsWith("<![CDATA[", start)) { end = raw.indexOf("]]>", start + 9); if (end < 0) throw new Error("docx_xml_cdata_unclosed"); output += escapeXml(raw.slice(start + 9, end)); cursor = end + 3; continue; }
    else end = findTagEnd(raw, start);
    if (end < 0) throw new Error("docx_xml_tag_unclosed");
    let tag = raw.slice(start, end + 1);
    const element = /^<(\/?)([^\s/>!?]+)/.exec(tag);
    if (element) {
      const closing = element[1] === "/";
      const parent = frames.at(-1)!;
      // Word repeats the same root namespace bindings across most tags.
      // A child must get a private map only when it declares a namespace.
      let namespaces = parent.namespaces;
      if (!closing) for (const attr of tag.matchAll(attribute)) {
        const value=decodeXmlAttribute(attr[4]!);
        if (attr[1] === "xmlns" || attr[1]!.startsWith("xmlns:")) {
          if (namespaces === parent.namespaces) namespaces = new Map(parent.namespaces);
          namespaces.set(attr[1]!.slice(6), value);
        }
      }
      const wordName = (name: string, isAttribute = false): boolean => {
        const colon = name.indexOf(":");
        return colon >= 0 ? namespaces.get(name.slice(0, colon)) === namespace : !isAttribute && namespaces.get("") === namespace;
      };
      if (closing && parent.name !== element[2]) throw new Error("docx_xml_nesting_mismatch");
      if(rootName&&frames.length===1&&!closing&&(!wordName(element[2]!)||element[2]!.split(":").at(-1)!==rootName)) throw new Error(namespace===WORD_NAMESPACE?'docx_main_namespace_unsupported':'docx_package_namespace_unsupported');
      let needsW = wordName(element[2]!);
      if (needsW) tag = tag.replace(/^<(\/?)[^\s/>]+/, `<$1${prefix?prefix+':':''}${element[2]!.split(":").at(-1)}`);
      if (!closing) tag = tag.replace(attribute, (whole, name: string, equals: string, quote: string, value: string) => {
        if(prefix==='') return `${name}="${escapeXmlAttribute(decodeXmlAttribute(value))}"`;
        if (name === "xmlns" || name.startsWith("xmlns:") || !wordName(name, true)) return whole;
        needsW = true;
        return `${prefix}:${name.split(":").at(-1)}${equals}${quote}${value}${quote}`;
      });
      if (needsW && namespaces.has(prefix) && namespaces.get(prefix) !== namespace) throw new Error("docx_word_namespace_conflict");
      const emittedW = parent.emittedW || namespaces.get(prefix) === namespace;
      if (!closing && needsW && !emittedW) tag = tag.replace(/(\/?>)$/, ` xmlns${prefix?':'+prefix:''}="${namespace}"$1`);
      if (closing) frames.pop();
      else if (!/\/>$/.test(tag)) frames.push({ namespaces, name: element[2]!, emittedW: emittedW || needsW });
    }
    output += tag;
    cursor = end + 1;
  }
  if (frames.length !== 1) throw new Error("docx_xml_elements_unclosed");
  return output + raw.slice(cursor);
}

// Repack mutates this private parsed package. Keep the source bytes intact
// and parse them afresh only on fallback. Verification still independently
// reopens the serialized output in either strategy.
async function openDocxPackage(input: Uint8Array): Promise<JSZip> {
  const zip = await JSZip.loadAsync(input);
  for (const name of Object.keys(zip.files).filter(path => /^word\/.*\.xml$/.test(path))) {
    const raw = await zip.file(name)!.async("string");
    const normalized = normalizeXmlNames(normalizeXmlNames(raw,WORD_NAMESPACE,'w',name==='word/document.xml'?'document':undefined),'http://schemas.openxmlformats.org/officeDocument/2006/relationships','r');
    if (normalized !== raw) zip.file(name, normalized);
  }
  for(const name of Object.keys(zip.files).filter(name=>name.endsWith('.rels')||name==='[Content_Types].xml')) {
    const raw=await zip.file(name)!.async('string');
    const types=name==='[Content_Types].xml';
    let normalized=normalizeXmlNames(raw,`http://schemas.openxmlformats.org/package/2006/${types?'content-types':'relationships'}`,'',types?'Types':'Relationships');
    normalized=normalized.replace(/<(Relationship|Override|Default)\b([^>]*)>\s*<\/\1>/g,'<$1$2/>');
    if(/<(?:Relationship|Override|Default)\b[^>]*[^/]>/.test(normalized)) throw new Error('docx_package_nonempty_element');
    if(normalized!==raw) zip.file(name,normalized);
  }
  return zip;
}

export async function scrubDocxBuffer(
  input: Uint8Array,
  engine: SpanSource,
  options: ScrubDocxOptions = {},
): Promise<ScrubDocxResult> {
  // Ticket 13 switches (ledger row B7): removals are opt-in, default OFF.
  const removeHeaderFooter = options.removeHeaderFooter ?? false;
  const removeWatermark = options.removeWatermark ?? false;
  const removeComments = options.removeComments ?? false;
  const zip = await openDocxPackage(input);
  const documentEntry = zip.file("word/document.xml");
  if (documentEntry === null) throw new Error("docx_missing_document_xml");
  const rawDoc = await documentEntry.async("string");

  // Tracked-deletion purge always (B1 hygiene); comment markers only when the
  // comments themselves are removed (ticket 13 switch — kept comments keep
  // the anchors that make them work in Word).
  const bodyWatermark = removeWatermark ? stripWatermarkShapes(rawDoc) : { xml: rawDoc, removedPicts: 0 };
  const cleaned = cleanDocumentXml(bodyWatermark.xml, { stripCommentMarkers: removeComments });
  const refStrip = removeHeaderFooter
    ? stripHeaderFooterReferences(cleaned.xml)
    : { xml: cleaned.xml, removed: 0 };
  const extract = extractDocxText(refStrip.xml);
  const scrub = await engine.scrubText(extract.text);
  const engineChanges = spansToChanges(extract.text, scrub.receipt.spans);
  // Word table engine (ticket 10): header-row semantics add structural hits
  // in the gaps the engine spans leave open; engine hits win overlaps.
  const canon = loadCanon();
  const header = headerHitChanges(
    extract,
    scrub.receipt.spans,
    canon,
    scrub.receipt.mode,
    scrub.ledger,
    options,
  );
  const changes = [...engineChanges, ...header.changes].sort(
    (a, b) => a.start - b.start,
  );
  // The document text the output must carry: engine replacements plus the
  // header-semantic hits (the rebuilt fallback renders this too — header
  // hits must never silently drop out of the sanitized document).
  const fullSanitized =
    header.changes.length > 0
      ? spliceChanges(extract.text, changes)
      : scrub.text;
  // Layout-trace-free evidence is measured against the pre-sanitize document
  // (AGY 断言 2: 脱敏前后 <w:p>/<w:tbl>/<w:tr>/<w:tc> 计数一致).
  const countsBefore = countStructure(rawDoc);

  // ── ticket 13 keep-state: kept parts are sanitized in place ──────────────
  // Same engine, same mode, same ledger instance as the body — one surface
  // keeps one code across body, headers, footers and comments (the ledger
  // dedupes by SurfaceKey). OFF states must not leak, so nothing here is
  // optional hygiene: every kept part text goes through the scrub flow.
  const partOverrides = new Map<string, string>();
  let externalTargetsScanned = 0;
  let externalTargetsChanged = 0;
  let externalRelationshipsRemoved=0;
  const externalLinksRemoved=new Map<string,Set<string>>();
  for (const name of Object.keys(zip.files).filter(path => /\.rels$/.test(path)).sort()) {
    const raw = await zip.file(name)!.async("string");
    let rewritten = raw;
    const changes: { start: number; end: number; replacement: string }[] = [];
    for (const match of raw.matchAll(/<Relationship\b[^>]*\/>/g)) {
      if (!/TargetMode=["']External["']/.test(match[0])) continue;
      if(!/\bType=["'][^"']*\/hyperlink["']/.test(match[0])) throw new Error('docx_external_resource_review_required');
      const target = /\bTarget=(["'])(.*?)\1/.exec(match[0]);
      if (!target) throw new Error("docx_external_target_missing");
      const value = decodeXmlAttribute(target[2]!);
      if (!/^(?:https?:\/\/|mailto:)/i.test(value)) throw new Error("docx_external_resource_review_required");
      const result = await engine.scrubText(value, { ledger: scrub.ledger });
      externalTargetsScanned += 1;
      if (result.text !== value) externalTargetsChanged += 1;
      if(result.text!==value&&!/^(?:https?:\/\/|mailto:)/i.test(result.text)) {
        const part=/^(.*)\/_rels\/([^/]+)\.rels$/.exec(name),id=/\bId=["']([^"']+)["']/.exec(match[0])?.[1];
        if(!part||!id) throw new Error('docx_external_relationship_invalid');
        const partName=`${part[1]}/${part[2]}`;
        if(!externalLinksRemoved.has(partName)) externalLinksRemoved.set(partName,new Set());
        externalLinksRemoved.get(partName)!.add(id);externalRelationshipsRemoved++;
        changes.push({start:match.index!,end:match.index!+match[0].length,replacement:''});continue;
      }
      const start = match.index! + target.index + target[0].indexOf(target[1]!) + 1;
      changes.push({ start, end: start + target[2]!.length, replacement: escapeXmlAttribute(result.text) });
    }
    for (const change of changes.reverse()) rewritten = rewritten.slice(0, change.start) + change.replacement + rewritten.slice(change.end);
    partOverrides.set(name, rewritten);
  }
  let additionalParts = 0;
  let additionalReplacements = 0;
  let additionalResiduals = 0;
  for (const name of Object.keys(zip.files).filter((path) => /^word\/(?:footnotes|endnotes)\.xml$/.test(path)).sort()) {
    const raw = await zip.file(name)!.async("string");
    const cleanedPart = cleanDocumentXml(raw, { stripCommentMarkers: removeComments });
    const extractedPart = extractDocxText(cleanedPart.xml);
    const result = await engine.scrubText(extractedPart.text, { ledger: scrub.ledger });
    const replacements = spansToChanges(extractedPart.text, result.receipt.spans);
    const rewritten = applyInPlace(cleanedPart.xml, extractedPart, replacements);
    const finalText = extractDocxText(rewritten).text;
    if (finalText !== result.text) throw new Error(`docx_part_apply_failed:${name}:text_roundtrip`);
    additionalParts += 1;
    additionalReplacements += replacements.length;
    // 票38: occurrence-aware residual honesty (kept homographs in this part
    // are dispositioned facts; undispositioned occurrences still count).
    additionalResiduals += countSurfaceResiduals(
      extractedPart.text,
      outputEditsFromSpans(extractedPart.text, result.receipt.spans),
      finalText,
    ).hits;
    partOverrides.set(name, rewritten);
  }
  const headerFooterParts: string[] = [];
  zip.forEach((path, entry) => {
    if (!entry.dir && /^word\/(?:header|footer)\d*\.xml$/.test(path)) {
      headerFooterParts.push(path);
    }
  });
  headerFooterParts.sort();
  let keptHeaderFooterParts = 0;
  let rebuiltParts = 0;
  let partSanitizedSurfaces = 0;
  let partResidualHits = 0;
  let removedWatermarkPicts = bodyWatermark.removedPicts;
  if (!removeHeaderFooter) {
    for (const name of headerFooterParts) {
      keptHeaderFooterParts += 1;
      const partEntry = zip.file(name);
      if (partEntry === null) continue;
      let working = await partEntry.async("string");
      if (removeWatermark) {
        const stripped = stripWatermarkShapes(working);
        working = stripped.xml;
        removedWatermarkPicts += stripped.removedPicts;
      }
      // Kept textpath attributes are scrubbed during package assembly.
      const partCleaned = cleanDocumentXml(working, { stripCommentMarkers: false });
      const partExtract = extractDocxText(partCleaned.xml);
      if (partExtract.text.trim().length === 0) {
        partOverrides.set(name, partCleaned.xml);
        continue;
      }
      const partScrub = await engine.scrubText(partExtract.text, {
        ledger: scrub.ledger,
      });
      const partChanges = spansToChanges(partExtract.text, partScrub.receipt.spans);
      partSanitizedSurfaces += partChanges.length;
      let partXml: string;
      let partRebuilt = false;
      try {
        partXml = applyInPlace(partCleaned.xml, partExtract, partChanges);
      } catch {
        // Same dual-path contract as the body: rebuild the part from its
        // sanitized text (header/footer parts are plain paragraph hosts).
        partXml = buildRebuiltPartXml(partCleaned.xml, partScrub.text);
        partRebuilt = true;
        rebuiltParts += 1;
      }
      const expectedPart = partRebuilt
        ? partScrub.text.endsWith("\n")
          ? partScrub.text
          : partScrub.text + "\n"
        : partScrub.text;
      const partVerify = extractDocxText(partXml);
      if (partVerify.text !== expectedPart) {
        throw new Error(`docx_part_apply_failed:${name}:text_roundtrip`);
      }
      // 票38: occurrence-aware residual honesty for kept header/footer parts.
      partResidualHits += countSurfaceResiduals(
        partExtract.text,
        outputEditsFromSpans(partExtract.text, partScrub.receipt.spans),
        partVerify.text,
      ).hits;
      partOverrides.set(name, partXml);
    }
  }

  // Kept comments: author metadata full-masked first (raw-level splice, from
  // the end so earlier offsets stay valid), then the comment text flow goes
  // through the same scrub. Comments carry no rebuilt form (the w:comments
  // wrapper is structural), so an in-place failure fails closed.
  let commentSanitizedSurfaces = 0;
  let commentAuthorMasked = 0;
  let commentResidualHits = 0;
  if (!removeComments) {
    const commentsEntry = zip.file("word/comments.xml");
    if (commentsEntry !== null) {
      const rawComments = await commentsEntry.async("string");
      let working = rawComments;
      const authors = collectCommentAuthorSurfaces(rawComments);
      for (let k = authors.length - 1; k >= 0; k -= 1) {
        const author = authors[k]!;
        const masked = renderMask("fullMask", "name", author.surface);
        working =
          working.slice(0, author.rawStart) +
          escapeXml(masked) +
          working.slice(author.rawEnd);
        commentAuthorMasked += 1;
        scrub.ledger.recordMask(
          { surface: author.surface, splitTag: null },
          "fullMask",
          masked,
        );
      }
      const cCleaned = cleanDocumentXml(working, { stripCommentMarkers: false });
      const cExtract = extractDocxText(cCleaned.xml);
      if (cExtract.text.trim().length > 0) {
        const cScrub = await engine.scrubText(cExtract.text, {
          ledger: scrub.ledger,
        });
        const cChanges = spansToChanges(cExtract.text, cScrub.receipt.spans);
        commentSanitizedSurfaces = cChanges.length;
        const cXml = applyInPlace(cCleaned.xml, cExtract, cChanges);
        const cVerify = extractDocxText(cXml);
        if (cVerify.text !== cScrub.text) {
          throw new Error("docx_part_apply_failed:word/comments.xml:text_roundtrip");
        }
        // 票38: occurrence-aware residual honesty for kept comments.
        commentResidualHits += countSurfaceResiduals(
          cExtract.text,
          outputEditsFromSpans(cExtract.text, cScrub.receipt.spans),
          cVerify.text,
        ).hits;
        partOverrides.set("word/comments.xml", cXml);
      } else if (commentAuthorMasked > 0) {
        partOverrides.set("word/comments.xml", cCleaned.xml);
      }
    }
  }

  const removals: RepackRemovals = {
    externalLinksRemoved,
    removeWatermark,
    engine,
    ledger: scrub.ledger,
    removeComments,
    headerFooterParts: removeHeaderFooter ? headerFooterParts : [],
    partOverrides,
  };
  let strategy = options.strategy ?? "in_place";
  let fallbackReason: string | undefined;
  let docXmlOut: string;
  if (strategy === "rebuilt") {
    docXmlOut = buildRebuiltDocumentXml(rawDoc, fullSanitized);
  } else {
    try {
      docXmlOut = applyInPlace(refStrip.xml, extract, changes);
    } catch (error) {
      strategy = "rebuilt";
      fallbackReason = error instanceof Error ? error.message : String(error);
      docXmlOut = buildRebuiltDocumentXml(rawDoc, fullSanitized);
    }
  }

  let packed = await repackDocx(zip, docXmlOut, removals);
  let verify = await verifyOutput(
    packed.docx,
    countsBefore,
    fullSanitized,
    strategy === "in_place",
    { removeComments, removeHeaderFooter },
  );
  if (!verify.ok && strategy === "in_place") {
    strategy = "rebuilt";
    fallbackReason = `verify:${verify.reason}`;
    docXmlOut = buildRebuiltDocumentXml(rawDoc, fullSanitized);
    packed = await repackDocx(await openDocxPackage(input), docXmlOut, removals);
    verify = await verifyOutput(packed.docx, countsBefore, fullSanitized, false, {
      removeComments,
      removeHeaderFooter,
    });
  }
  if (!verify.ok) {
    throw new Error(`docx_verify_failed:${verify.reason}`);
  }

  // Residual honesty: how many span surfaces still appear in the output text
  // (detection-layer misses reported, not silently swallowed). Header-hit
  // surfaces are included in the same count. 票38: occurrence-aware over the
  // ONE merged engine+header edit map (header hits only ever fill engine
  // gaps, so the ranges stay disjoint; an accidental overlap falls back to
  // the conservative whole-text count). Occurrences inside a dispositioned
  // keep range or a rendering this run actually wrote are not residuals; an
  // undispositioned occurrence, and any receipt/output drift, still counts.
  const outputEdits = [
    ...outputEditsFromSpans(extract.text, scrub.receipt.spans),
    ...header.changes.map((change) => ({
      start: change.start,
      end: change.end,
      replacement: change.replacement,
      keep: false,
    })),
  ];
  const mainResiduals = countSurfaceResiduals(extract.text, outputEdits, verify.text);
  const headerResiduals = countSurfaceResiduals(extract.text, outputEdits, verify.text, header.surfaces);
  const residualHits = mainResiduals.hits + headerResiduals.hits;

  const tableIds = new Set(extract.cells.map((cell) => cell.table));
  return {
    docx: packed.docx,
    // The sanitized text the document now carries — engine replacements
    // plus the header-semantic hits (identical to scrub.text when no
    // header hit fired, the ticket-4 contract).
    text: fullSanitized,
    receipt: scrub.receipt,
    ledger: scrub.ledger,
    writeback: {
      packageSurfaces: { metadataPartsRemoved: packed.metadataPartsRemoved, customXmlPartsRemoved: packed.customXmlPartsRemoved, revisionAuthorsMasked: packed.revisionAuthorsMasked, externalTargetsScanned, externalTargetsChanged, externalRelationshipsRemoved },
      ...(additionalParts > 0 ? { additionalStories: { parts: additionalParts, replacements: additionalReplacements, textRoundTrip: true, residualHits: additionalResiduals } } : {}),
      strategy,
      ...(fallbackReason !== undefined ? { fallbackReason } : {}),
      structure: { before: countsBefore, after: verify.counts },
      fieldInstructions: { scanned: (rawDoc.match(/<w:instrText(?=[\s>])/g) ?? []).length, structurePreserved: strategy === "in_place", hyperlinkClickability: "not_verified" },
      replacementsApplied: changes.length,
      removedDelTextBlocks: cleaned.removedDelTextBlocks,
      removedCommentParts: packed.removedCommentParts,
      removedCommentMarkers: cleaned.removedCommentMarkers,
      trackChangesFlagRemoved: packed.trackChangesFlagRemoved,
      zipReparsed: true,
      textRoundTrip: true,
      residualHits,
      ...(mainResiduals.ranges.length > 0
        ? { residualRanges: mainResiduals.ranges.map((range) => ({ fragment: 0, start: range.start, end: range.end })) }
        : {}),
      tables: tableIds.size,
      tableCells: extract.cells.length,
      headerColumns: header.columns,
      headerHits: header.hits,
      // Ticket 13 switch receipts: present when the switch state produced
      // observable numbers (B7).
      ...(headerFooterParts.length > 0 || removeHeaderFooter
        ? {
            headerFooter: {
              removedParts: packed.removedHeaderFooterParts,
              keptParts: removeHeaderFooter ? 0 : keptHeaderFooterParts,
              sanitizedSurfaces: partSanitizedSurfaces,
              keptResidualHits: partResidualHits,
              ...(rebuiltParts > 0 ? { rebuiltParts } : {}),
            },
          }
        : {}),
      ...(removeComments ||
      packed.removedCommentParts > 0 ||
      commentSanitizedSurfaces > 0 ||
      commentAuthorMasked > 0
        ? {
            comments: {
              removed: removeComments,
              keptSanitizedSurfaces: commentSanitizedSurfaces,
              authorSurfacesMasked: commentAuthorMasked,
              keptResidualHits: commentResidualHits,
            },
          }
        : {}),
      ...(removeWatermark ||
      removedWatermarkPicts > 0 ||
      packed.watermarkTargetsScanned > 0
        ? {
            watermark: {
              removedShapes: removedWatermarkPicts + packed.additionalWatermarksRemoved,
              textWatermarksIgnored: 0,
              textWatermarksScanned: packed.watermarkTargetsScanned,
              textWatermarksSanitized: packed.watermarkTargetsChanged,
            },
          }
        : {}),
    },
  };
}
