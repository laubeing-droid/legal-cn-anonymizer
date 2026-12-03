// Ticket 35: the recognized-text transcript (识别文本脱敏稿) for scanned
// documents. The visual review publishes the masked image PDF/PNG; this module
// assembles the initial-scan OCR text into the transcript text plane (ticket-34
// unsolved pages become an explicit placeholder — never blank, never guessed)
// and renders the sanitized transcript into a minimal OOXML docx. The text
// plane itself always goes through the SAME text review chain as any document
// (ticket 29 propagation / per-entity confirm, ticket 30 interception detail)
// — nothing here renders without the reviewed plan.

import JSZip from "jszip";

/** One page of the initial scan as the transcript source: 1-based page
 *  number, the ticket-34 page verdict, and the initial OCR text ("" for
 *  blank/unsolved pages). */
export interface TranscriptPage {
  readonly page: number;
  readonly state: "blank" | "clean" | "unsolved" | "abnormal" | "overmask";
  readonly text: string;
}

/** 票 35 改法 4: the unsolved-page placeholder, verbatim wording. Carries the
 *  1-based page number; contains no money/date-shaped text by construction. */
export const unsolvedPagePlaceholder = (page: number): string =>
  `第 ${page} 页未能识别，见图像稿`;

/** The transcript text plane: pages in order, joined by a blank line. A page
 *  the ticket-34 assessment marked 未解 contributes ONLY the placeholder —
 *  the initial OCR text of an unsolved page is empty by definition (zero
 *  recognized lines), so nothing is dropped and nothing is invented. */
export function buildTranscriptText(pages: readonly TranscriptPage[]): string {
  if (pages.length === 0) throw new Error("transcript_no_pages");
  for (const item of pages) {
    if (!Number.isInteger(item.page) || item.page < 1) throw new Error("transcript_page_invalid");
    if (typeof item.text !== "string") throw new Error("transcript_page_invalid");
  }
  return pages
    .map((item) => (item.state === "unsolved" ? unsolvedPagePlaceholder(item.page) : item.text))
    .join("\n\n");
}

// XML content may not carry C0 control characters; OCR output is visible text,
// so stripping the non-whitespace control range is a corruption guard, not a
// content decision (tab stays legal inside w:t).
const stripXmlC0 = (value: string): string =>
  value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

const escapeXmlText = (value: string): string =>
  stripXmlC0(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const XML_DECLARATION = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const CONTENT_TYPES = `${XML_DECLARATION}
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
const ROOT_RELS = `${XML_DECLARATION}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

/** One paragraph per line; the paragraph end is the "\n" of the extracted
 *  text flow (writeback/docx extractDocxText), so the docx text face
 *  round-trips the sanitized transcript exactly (one trailing paragraph-end
 *  newline after the last line). */
export function transcriptDocumentXml(sanitizedText: string): string {
  if (typeof sanitizedText !== "string") throw new Error("transcript_text_invalid");
  const lines = sanitizedText.split("\n");
  const body = lines
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escapeXmlText(line)}</w:t></w:r></w:p>`)
    .join("");
  return `${XML_DECLARATION}
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
}

/** The transcript deliverable: a real docx whose only content is the
 *  sanitized transcript text (codes/stars/kept facts — never an original
 *  surface, this module only ever sees the reviewed render output). */
export async function buildTranscriptDocx(sanitizedText: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES);
  zip.folder("_rels")!.file(".rels", ROOT_RELS);
  zip.folder("word")!.file("document.xml", transcriptDocumentXml(sanitizedText));
  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  return new Uint8Array(buffer);
}
