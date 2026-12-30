// Synthetic legacy-format sample generators (ticket 12 acceptance: self
// produced old-format structural samples — CFB container, Excel 97 BIFF8
// workbook, Word 97 binary document — never competitor sample files).
//
// The generators write the same minimal-but-valid structures the parsers
// consume (verified against real producer files during development: a .doc
// and a .xls saved by the local office suite with synthetic text). CLI:
//   node tools/legacy-samples.ts <outDir>
// writes sample.doc / sample.xls / sample.cfb plus a multi-piece /
// compressed-piece .doc variant for the round-trip tests.

import { Buffer } from "node:buffer";

import { writeCfb, type CfbNode } from "../src/writeback/cfb.ts";

const w16 = (b: Uint8Array, o: number, v: number): void => {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
};
const w32 = (b: Uint8Array, o: number, v: number): void => {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
};

function rec(id: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + body.length);
  w16(out, 0, id);
  w16(out, 2, body.length);
  out.set(body, 4);
  return out;
}

// ─── plain CFB sample ────────────────────────────────────────────────────────

export function buildCfbSample(): Uint8Array {
  const text = Buffer.from(
    "原告张伟，联系电话13812345678。本段用于复合文件容器的往返测试。",
    "utf16le",
  );
  const big = new Uint8Array(5000);
  for (let i = 0; i < big.length; i += 1) big[i] = i % 251;
  const nested: CfbNode = {
    name: "Metadata",
    kind: "storage",
    children: [
      { name: "Info", kind: "stream", data: Buffer.from("meta-info-synthetic", "utf8") },
    ],
  };
  const root: CfbNode = {
    name: "Root Entry",
    kind: "root",
    children: [
      { name: "Text", kind: "stream", data: new Uint8Array(text) },
      { name: "Data", kind: "stream", data: big },
      nested,
    ],
  };
  return writeCfb(root);
}

// ─── Word 97 binary document ─────────────────────────────────────────────────

/** Sttb wire form ([MS-DOC] §2.5.12): cch=0xFFFF, count, flags=0, then
 *  [len u16][UTF-16 chars] per string — the shape the engine's Sttb
 *  cleaning loop accepts. */
function sttbBytes(strings: string[]): Uint8Array {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0xffff, 0);
  header.writeUInt16LE(strings.length, 2);
  header.writeUInt16LE(0, 4);
  return Buffer.concat([
    header,
    ...strings.flatMap((s) => {
      const len = Buffer.alloc(2);
      len.writeUInt16LE(s.length, 0);
      return [len, Buffer.from(s, "utf16le")] as const;
    }),
  ]);
}

export interface Doc97SampleOptions {
  /** Paragraphs; joined with \r into the document text. */
  paragraphs: string[];
  /** Compressed (cp1252, 1 byte/char) ASCII piece after the main text. */
  compressedAsciiPiece?: string;
  /** Two separate uncompressed pieces (piece-table multi-piece coverage). */
  splitPiece?: boolean;
  /** Set the FIB fEncrypted flag (fail-closed fixture). */
  encrypted?: boolean;
  /** Plant a nonzero FIB fc/lcb pair resolving inside the WordDocument
   *  stream (fail-closed fixture for the writeback safety gate). */
  wordDocStructure?: boolean;
  /** Pad the WordDocument stream past 4096 bytes (regular-sector path;
   *  without padding the stream rides the mini stream). */
  padWordDoc?: boolean;
  /** Plant additional FibRgFcLcb97 pairs (ticket 31 裁并表 fixtures): an
   *  Sttb string table (cch=0xFFFF, flags=0, UTF-16 strings) or an opaque
   *  zero blob appended to the table stream; cbRgFcLcb grows to cover the
   *  highest planted pair. */
  tablePairs?: { pair: number; sttb?: string[]; blobLen?: number }[];
}

export function buildDoc97Sample(options: Doc97SampleOptions): Uint8Array {
  const textPieces: string[] = [options.paragraphs.join("\r")];
  if (options.compressedAsciiPiece !== undefined) {
    textPieces.push(options.compressedAsciiPiece);
  } else if (options.splitPiece === true) {
    const joined = textPieces[0]!;
    const mid = Math.max(1, Math.floor(joined.length / 2));
    textPieces.length = 0;
    textPieces.push(joined.slice(0, mid), joined.slice(mid));
  }
  const pieceBytes = textPieces.map((t) => Buffer.from(t, "utf16le"));
  const pieceByteLens =
    options.compressedAsciiPiece !== undefined
      ? pieceBytes.map((b, i) => (i === pieceBytes.length - 1 ? b.length / 2 : b.length))
      : pieceBytes.map((b) => b.length);
  const totalTextBytes = pieceByteLens.reduce((a, b) => a + b, 0);
  const ccpText = textPieces.reduce((a, t) => a + t.length, 0);

  const FC_MIN = 2048;
  const plantedPairs = options.tablePairs ?? [];
  const cbRgFcLcb = Math.max(34, ...plantedPairs.map((p) => p.pair + 1));
  const fibLen = 0x9a + cbRgFcLcb * 8; // csw/cslw standard layout through pair 33+
  const textEnd = FC_MIN + totalTextBytes;
  const wdLen = options.padWordDoc === true ? Math.max(4608, textEnd) : textEnd;

  const wd = new Uint8Array(wdLen);
  // FibBase
  w16(wd, 0x00, 0xa5ec);
  w16(wd, 0x02, 0x00c1); // nFib 193 (Word 97)
  w16(wd, 0x06, 0x0804); // lid zh-CN
  w16(wd, 0x0a, (options.encrypted === true ? 0x0100 : 0) | 0x1000); // fExtChar
  w16(wd, 0x0c, 0x00c1); // nFibBack
  w32(wd, 0x18, FC_MIN);
  w32(wd, 0x1c, textEnd);
  // csw / fibRgW97 / cslw / fibRgLw97
  w16(wd, 0x20, 14);
  w16(wd, 0x22 + 14 * 2, 22);
  const lwOffset = 0x22 + 14 * 2 + 2; // 0x40
  w32(wd, lwOffset + 0 * 4, wdLen); // cbMac
  w32(wd, lwOffset + 3 * 4, ccpText); // ccpText
  w16(wd, lwOffset + 22 * 4, cbRgFcLcb); // cbRgFcLcb (pairs through fcClx + planted)
  const fcLcbOffset = lwOffset + 22 * 4 + 2; // 0x9a
  if (options.wordDocStructure === true) {
    // Plant an FKP-looking pair resolving inside the WordDocument stream
    // (fc + lcb within the stream, outside the table stream).
    w32(wd, fcLcbOffset + 30 * 8, FC_MIN);
    w32(wd, fcLcbOffset + 30 * 8 + 4, 16);
  }
  // fcClx / lcbClx (pair 33)
  const clxLen = 5 + (textPieces.length + 1) * 4 + textPieces.length * 8;
  w32(wd, fcLcbOffset + 33 * 8, 0); // fcClx — table stream offset 0
  w32(wd, fcLcbOffset + 33 * 8 + 4, clxLen);
  // Text pieces.
  let cursor = FC_MIN;
  for (const [i, bytes] of pieceBytes.entries()) {
    if (options.compressedAsciiPiece !== undefined && i === pieceBytes.length - 1) {
      // Compressed piece: 1 byte/char, fc carries the 0x40000000 flag and
      // the doubled offset.
      for (let k = 0; k < textPieces[i]!.length; k += 1) {
        wd[cursor + k] = textPieces[i]!.charCodeAt(k) & 0xff;
      }
      cursor += pieceByteLens[i]!;
    } else {
      wd.set(bytes, cursor);
      cursor += bytes.length;
    }
  }

  // CLX in the table stream ("0Table").
  let table = new Uint8Array(clxLen);
  table[0] = 0x02;
  w32(table, 1, (textPieces.length + 1) * 4 + textPieces.length * 8);
  let cp = 0;
  for (let k = 0; k < textPieces.length; k += 1) {
    w32(table, 5 + k * 4, cp);
    cp += textPieces[k]!.length;
  }
  w32(table, 5 + textPieces.length * 4, cp);
  let byteCursor = FC_MIN; // piece fc values are absolute WordDocument offsets
  for (let k = 0; k < textPieces.length; k += 1) {
    const o = 5 + (textPieces.length + 1) * 4 + k * 8;
    w16(table, o, 0); // PCD flags
    const compressed = options.compressedAsciiPiece !== undefined && k === textPieces.length - 1;
    w32(table, o + 2, compressed ? 0x40000000 | byteCursor * 2 : byteCursor);
    w16(table, o + 6, 0); // prm
    byteCursor += pieceByteLens[k]!;
  }

  // Planted extra FibRgFcLcb97 pairs (ticket 31 fixtures): payloads appended
  // after the CLX; the pair's fc/lcb point at the appended bytes.
  for (const planted of plantedPairs) {
    const payload =
      planted.sttb !== undefined
        ? sttbBytes(planted.sttb)
        : new Uint8Array(planted.blobLen ?? 16);
    const fc = table.length;
    const merged = new Uint8Array(fc + payload.length);
    merged.set(table, 0);
    merged.set(payload, fc);
    table = merged;
    w32(wd, fcLcbOffset + planted.pair * 8, fc);
    w32(wd, fcLcbOffset + planted.pair * 8 + 4, payload.length);
  }

  const root: CfbNode = {
    name: "Root Entry",
    kind: "root",
    children: [
      { name: "WordDocument", kind: "stream", data: wd },
      { name: "0Table", kind: "stream", data: table },
    ],
  };
  return writeCfb(root);
}

// ─── Excel 97 binary workbook (BIFF8) ────────────────────────────────────────

export interface Xls97Cell {
  kind: "labelsst" | "label" | "number" | "formula_string";
  row: number;
  col: number;
  /** SST text (labelsst), inline text (label), number value, or the cached
   *  string of a formula (formula_string; the formula itself is =A<row>). */
  value: string | number;
}

export interface Xls97SheetSpec {
  name: string;
  cells: Xls97Cell[];
}

function biffStringBytes(text: string): Uint8Array {
  const high = [...text].some((c) => c.charCodeAt(0) > 0xff);
  const out = new Uint8Array(text.length * (high ? 2 : 1));
  if (high) {
    out.set(Buffer.from(text, "utf16le"));
  } else {
    for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

export interface Xls97SampleOptions {
  /** Append a CONTINUE record right after the SST (fail-closed fixture:
   *  SST spanning CONTINUE records is unsupported in V1). */
  sstContinue?: boolean;
  /** SST string indexes emitted as rich strings (fRichSt; fail-closed for
   *  sanitize: left untouched and counted). */
  richStringIndexes?: number[];
}

export function buildXls97Sample(sheets: Xls97SheetSpec[], options: Xls97SampleOptions = {}): Uint8Array {
  // Collect SST strings (labelsst values in order, deduped).
  const sst: string[] = [];
  const sstIndex = (text: string): number => {
    const found = sst.indexOf(text);
    if (found !== -1) return found;
    sst.push(text);
    return sst.length - 1;
  };
  for (const sheet of sheets) {
    for (const cell of sheet.cells) {
      if (cell.kind === "labelsst") sstIndex(cell.value as string);
    }
  }

  // Build sheet substreams first (their lengths fix the lbPlyPos values).
  const sheetParts: Uint8Array[][] = sheets.map((sheet) => {
    const sub: Uint8Array[] = [];
    const sheetBof = new Uint8Array(16);
    w16(sheetBof, 0, 0x0600);
    w16(sheetBof, 2, 0x0010); // worksheet
    w16(sheetBof, 4, 0x0dbb);
    w16(sheetBof, 6, 0x07c9);
    sub.push(rec(0x0809, sheetBof));
    const maxRow = sheet.cells.reduce((a, c) => Math.max(a, c.row), 0) + 1;
    const maxCol = sheet.cells.reduce((a, c) => Math.max(a, c.col), 0) + 1;
    const dim = new Uint8Array(14);
    w32(dim, 0, 0);
    w32(dim, 4, maxRow);
    w16(dim, 8, 0);
    w16(dim, 10, maxCol);
    w16(dim, 12, 0);
    sub.push(rec(0x0200, dim));
    for (const cell of sheet.cells) {
      if (cell.kind === "labelsst") {
        const body = new Uint8Array(10);
        w16(body, 0, cell.row);
        w16(body, 2, cell.col);
        w16(body, 4, 0); // ixfe
        w32(body, 6, sstIndex(cell.value as string));
        sub.push(rec(0x00fd, body));
      } else if (cell.kind === "label") {
        const text = cell.value as string;
        const strBytes = biffStringBytes(text);
        const high = [...text].some((c) => c.charCodeAt(0) > 0xff);
        const body = new Uint8Array(6 + 3 + strBytes.length);
        w16(body, 0, cell.row);
        w16(body, 2, cell.col);
        w16(body, 4, 0);
        w16(body, 6, text.length);
        body[8] = high ? 0x01 : 0x00;
        body.set(strBytes, 9);
        sub.push(rec(0x0204, body));
      } else if (cell.kind === "number") {
        const body = new Uint8Array(14);
        w16(body, 0, cell.row);
        w16(body, 2, cell.col);
        w16(body, 4, 0);
        new DataView(body.buffer).setFloat64(6, cell.value as number, true);
        sub.push(rec(0x0203, body));
      } else {
        // formula_string: FORMULA with a string cached result (=A<row> ref)
        // followed by a STRING record.
        const cached = cell.value as string;
        const cachedHigh = [...cached].some((c) => c.charCodeAt(0) > 0xff);
        const body = new Uint8Array(27);
        w16(body, 0, cell.row);
        w16(body, 2, cell.col);
        w16(body, 4, 0);
        // FormulaValue string tag is byte1=0 with fExprO=FFFF at bytes6..7.
        w16(body, 12, 0xffff);
        // chn (4 bytes) stay zero; cce=5; rgce = ptgRefV row col.
        w16(body, 20, 5);
        body[22] = 0x44; // ptgRefV
        w16(body, 23, Math.max(0, cell.row - 1));
        w16(body, 25, 0); // col A, relative
        sub.push(rec(0x0006, body));
        const strBody = new Uint8Array(3 + biffStringBytes(cached).length);
        w16(strBody, 0, cached.length);
        strBody[2] = cachedHigh ? 0x01 : 0x00;
        strBody.set(biffStringBytes(cached), 3);
        sub.push(rec(0x0207, strBody));
      }
    }
    sub.push(rec(0x000a, new Uint8Array(0))); // EOF
    return sub;
  });

  // Layout math: globals BOF + BOUNDSHEET×n + SST + EXTSST + EOF, then the
  // sheet substreams; lbPlyPos_i = offset of sheet i's BOF record.
  const bofLen = 4 + 16;
  const eofLen = 4;
  const boundsheetLens = sheets.map((sheet) => {
    const high = [...sheet.name].some((c) => c.charCodeAt(0) > 0xff);
    return 4 + 8 + sheet.name.length * (high ? 2 : 1);
  });
  const sstEncoded = sst.map((s) => {
    const chars = biffStringBytes(s);
    const high = [...s].some((c) => c.charCodeAt(0) > 0xff);
    return 3 + s.length * (high ? 2 : 1);
  });
  const richSet = new Set(options.richStringIndexes ?? []);
  for (const i of richSet) sstEncoded[i]! += 2 + 4; // cRun + one rgRun before offset layout
  const sstLen = 4 + 8 + sstEncoded.reduce((a, b) => a + b, 0);
  const extsstLen = 4 + 2 + 8;
  const globalsLen =
    bofLen +
    boundsheetLens.reduce((a, b) => a + b, 0) +
    sstLen +
    extsstLen +
    eofLen;
  const sheetLens = sheetParts.map((sub) => sub.reduce((a, p) => a + p.length, 0));
  const plyPositions: number[] = [];
  {
    let cursor = globalsLen;
    for (const len of sheetLens) {
      plyPositions.push(cursor);
      cursor += len;
    }
  }

  // Globals bytes.
  const parts: Uint8Array[] = [];
  const bofBody = new Uint8Array(16);
  w16(bofBody, 0, 0x0600);
  w16(bofBody, 2, 0x0005); // workbook globals
  w16(bofBody, 4, 0x0dbb); // rupBuild
  w16(bofBody, 6, 0x07c9); // rupYear
  w32(bofBody, 8, 0); // bfh
  w32(bofBody, 12, 0); // sfo
  parts.push(rec(0x0809, bofBody));
  for (const [i, sheet] of sheets.entries()) {
    const high = [...sheet.name].some((c) => c.charCodeAt(0) > 0xff);
    const nameBytes = biffStringBytes(sheet.name);
    const body = new Uint8Array(8 + nameBytes.length);
    w32(body, 0, plyPositions[i]!); // lbPlyPos
    w16(body, 4, 0); // grbit: visible worksheet
    body[6] = sheet.name.length;
    body[7] = high ? 0x01 : 0x00;
    body.set(nameBytes, 8);
    parts.push(rec(0x0085, body));
  }
  {
    const body = new Uint8Array(8 + sstEncoded.reduce((a, b) => a + b, 0));
    w32(body, 0, sst.length);
    w32(body, 4, sst.length);
    let p = 8;
    for (const [i, s] of sst.entries()) {
      const high = [...s].some((c) => c.charCodeAt(0) > 0xff);
      const rich = richSet.has(i);
      w16(body, p, s.length);
      body[p + 2] = (high ? 0x01 : 0x00) | (rich ? 0x08 : 0x00);
      let q = p + 3;
      if (rich) {
        w16(body, q, 1); // cRun — sits between the flags and the characters
        q += 2;
      }
      body.set(biffStringBytes(s), q);
      q += s.length * (high ? 2 : 1);
      if (rich) {
        w32(body, q, 0); // one rgRun entry
        q += 4;
      }
      p += sstEncoded[i]!;
    }
    parts.push(rec(0x00fc, body));
    if (options.sstContinue === true) {
      parts.push(rec(0x003c, new Uint8Array(4)));
    }
    // EXTSST (the SST acceleration index; dropped on writeback).
    const ext = new Uint8Array(2 + 8);
    w16(ext, 0, 8);
    parts.push(rec(0x00ff, ext));
  }
  parts.push(rec(0x000a, new Uint8Array(0))); // globals EOF

  const stream = concat([...parts, ...sheetParts.flat()]);
  return writeCfb({
    name: "Root Entry",
    kind: "root",
    children: [{ name: "Workbook", kind: "stream", data: stream }],
  });
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

const PHONE = "13812345678";
const PHONE2 = "13900139000";
const ID = "110105199003074210";
const EMAIL = "test.user@example.com";

export function defaultDocParagraphs(): string[] {
  return [
    `原告张伟，联系电话${PHONE}，证件号${ID}。`,
    `被告李四，电子邮箱${EMAIL}，备用电话${PHONE2}。`,
  ];
}

export function defaultXlsSheets(): Xls97SheetSpec[] {
  return [
    {
      name: "当事人",
      cells: [
        { kind: "labelsst", row: 0, col: 0, value: "姓名" },
        { kind: "labelsst", row: 0, col: 1, value: "电话" },
        { kind: "labelsst", row: 1, col: 0, value: "张伟" },
        { kind: "labelsst", row: 1, col: 1, value: PHONE },
        { kind: "label", row: 2, col: 0, value: `邮箱${EMAIL}` },
        { kind: "number", row: 2, col: 1, value: 12345.678 },
      ],
    },
    {
      name: "备用",
      cells: [
        { kind: "labelsst", row: 0, col: 0, value: `联系人李四 ${PHONE2}` },
        { kind: "formula_string", row: 1, col: 0, value: "姓名张伟" },
      ],
    },
  ];
}

export function buildDefaultDoc97(): Uint8Array {
  return buildDoc97Sample({ paragraphs: defaultDocParagraphs(), padWordDoc: true });
}

export function buildDefaultXls97(): Uint8Array {
  return buildXls97Sample(defaultXlsSheets());
}

if (process.argv[1] !== undefined && process.argv[1].endsWith("legacy-samples.ts")) {
  const outDir = process.argv[2];
  if (outDir === undefined) {
    console.error("usage: node tools/legacy-samples.ts <outDir>");
    process.exit(2);
  }
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(`${outDir}/sample.doc`, buildDefaultDoc97());
  writeFileSync(
    `${outDir}/sample-multipiece.doc`,
    buildDoc97Sample({ paragraphs: defaultDocParagraphs(), splitPiece: true }),
  );
  writeFileSync(
    `${outDir}/sample-compressed.doc`,
    buildDoc97Sample({
      paragraphs: ["案情摘要：当事人于2026年提起诉讼。"],
      compressedAsciiPiece: "Exhibit A contact 13812345678 exhibit B 110105199003074210",
    }),
  );
  writeFileSync(`${outDir}/sample.xls`, buildDefaultXls97());
  writeFileSync(`${outDir}/sample.cfb`, buildCfbSample());
  console.log(`legacy samples written to ${outDir}`);
}
