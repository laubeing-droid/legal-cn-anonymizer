// BERT WordPiece tokenizer over the bert-base-chinese vocabulary (vocab.txt).
// Deterministic re-implementation of the published BERT tokenization algorithm:
// clean text -> CJK char spacing -> lowercasing + accent stripping ->
// whitespace/punctuation splitting -> greedy longest-match-first WordPiece.
//
// Ticket 3 adds exact piece-level offsets: every piece carries its [start, end)
// range in the ORIGINAL input text (UTF-16 code units), so decoded entity spans
// map back onto the document without surface re-alignment. Offsets survive
// lowercasing/accent-stripping length changes through a per-unit origin map.

import { readFileSync } from "node:fs";

const UNK_TOKEN = "[UNK]";
const CLS_TOKEN = "[CLS]";
const SEP_TOKEN = "[SEP]";
const MAX_INPUT_CHARS_PER_WORD = 100;

// CJK ideograph ranges spaced out per the published BERT _tokenize_chinese_chars.
const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x4e00, 0x9fff],
  [0x3400, 0x4dbf],
  [0x20000, 0x2a6df],
  [0x2a700, 0x2b73f],
  [0x2b740, 0x2b81f],
  [0x2b820, 0x2ceaf],
  [0xf900, 0xfaff],
  [0x2f800, 0x2fa1f],
];

function isCjkCodePoint(cp: number): boolean {
  for (const [lo, hi] of CJK_RANGES) {
    if (cp >= lo && cp <= hi) return true;
  }
  return false;
}

const WHITESPACE_RE = /[ \t\n\r\p{Z}]/u;
const CONTROL_RE = /[\p{Cc}\p{Cf}]/u;
const ACCENT_RE = /\p{Mn}/gu;

function isPunctuationChar(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if (
    (cp >= 33 && cp <= 47) ||
    (cp >= 58 && cp <= 64) ||
    (cp >= 91 && cp <= 96) ||
    (cp >= 123 && cp <= 126)
  ) {
    return true;
  }
  return /\p{P}/u.test(ch);
}

function stripAccents(text: string): string {
  return text.normalize("NFD").replace(ACCENT_RE, "");
}

// A basic token: the processed (lowercased, accent-stripped) surface plus, for
// every UTF-16 unit of that surface, the [start, end) range of the original
// character it came from. Lowercasing may expand and accent stripping may drop
// units; the origin map keeps piece offsets exact either way.
interface BasicToken {
  token: string;
  origins: Array<{ start: number; end: number }>;
}

function buildBasicToken(
  chars: Array<{ ch: string; start: number; end: number }>,
  doLowerCase: boolean,
): BasicToken {
  const units: string[] = [];
  const origins: Array<{ start: number; end: number }> = [];
  for (const { ch, start, end } of chars) {
    // Matches the published pipeline: lowercasing and accent stripping go
    // together; with doLowerCase=false the raw char passes through untouched.
    const processed = doLowerCase ? stripAccents(ch.toLowerCase()) : ch;
    for (let i = 0; i < processed.length; i += 1) {
      units.push(processed[i]!);
      origins.push({ start, end });
    }
  }
  return { token: units.join(""), origins };
}

// Walk the raw text into BERT basic tokens: CJK chars become single tokens,
// other characters accumulate into runs broken by whitespace and punctuation,
// whitespace/control characters are separators. Every token carries exact
// per-unit origins in the original text.
function basicTokenizeWithOffsets(text: string, doLowerCase: boolean): BasicToken[] {
  const tokens: BasicToken[] = [];
  let run: Array<{ ch: string; start: number; end: number }> = [];
  const flushRun = () => {
    if (run.length === 0) return;
    const built = buildBasicToken(run, doLowerCase);
    if (built.token.length > 0) tokens.push(built);
    run = [];
  };
  let index = 0;
  for (const ch of text) {
    const start = index;
    const end = index + ch.length;
    index = end;
    const cp = ch.codePointAt(0)!;
    if (WHITESPACE_RE.test(ch)) {
      flushRun();
      continue;
    }
    if (cp === 0 || cp === 0xfffd || CONTROL_RE.test(ch)) continue;
    if (isCjkCodePoint(cp)) {
      flushRun();
      tokens.push(buildBasicToken([{ ch, start, end }], doLowerCase));
      continue;
    }
    if (isPunctuationChar(ch)) {
      flushRun();
      tokens.push(buildBasicToken([{ ch, start, end }], doLowerCase));
      continue;
    }
    run.push({ ch, start, end });
  }
  flushRun();
  return tokens;
}

// Published BERT basic tokenization: clean, space out CJK chars, lowercase,
// strip accents, split on whitespace and punctuation. (Surface strings only;
// offset-aware callers use the tokenizer class.)
export function basicTokenize(text: string, doLowerCase: boolean): string[] {
  return basicTokenizeWithOffsets(text, doLowerCase).map((t) => t.token);
}

export interface Piece {
  piece: string;
  id: number;
  /** Offset of the first original-text character covered by this piece. */
  start: number;
  /** Offset one past the last original-text character covered by this piece. */
  end: number;
}

// Greedy longest-match-first WordPiece with "##" continuation markers.
// Any word with an unmatched prefix degrades entirely to [UNK], matching BERT.
// Piece offsets come from the per-unit origin map, never from string arithmetic.
function wordPieceWithOffsets(
  token: string,
  origins: Array<{ start: number; end: number }>,
  vocab: ReadonlyMap<string, number>,
): Piece[] {
  const unkId = vocab.get(UNK_TOKEN)!;
  const span = (from: number, to: number, piece: string, id: number): Piece => ({
    piece,
    id,
    start: origins[from]!.start,
    end: origins[to - 1]!.end,
  });
  const exact = vocab.get(token);
  if (exact !== undefined) {
    return [span(0, token.length, token, exact)];
  }
  if (token.length > MAX_INPUT_CHARS_PER_WORD) {
    return [span(0, token.length, UNK_TOKEN, unkId)];
  }
  const pieces: Piece[] = [];
  let start = 0;
  while (start < token.length) {
    let end = token.length;
    let matchedId = -1;
    while (start < end) {
      const piece = (start === 0 ? "" : "##") + token.slice(start, end);
      const id = vocab.get(piece);
      if (id !== undefined) {
        matchedId = id;
        pieces.push(span(start, end, piece, id));
        break;
      }
      end -= 1;
    }
    if (matchedId === -1) {
      return [span(0, token.length, UNK_TOKEN, unkId)];
    }
    start = end;
  }
  return pieces;
}

export interface BertTokenizerOptions {
  doLowerCase?: boolean;
  tokenizeChineseChars?: boolean;
}

export interface EncodedInputs {
  inputIds: number[];
  attentionMask: number[];
  tokenTypeIds: number[];
  tokens: string[];
  /** Per-token [start, end) in the encoded text; CLS/SEP carry [0, 0). */
  pieceOffsets: Array<[number, number]>;
}

export class BertWordPieceTokenizer {
  readonly vocab: ReadonlyMap<string, number>;
  readonly doLowerCase: boolean;
  readonly tokenizeChineseChars: boolean;

  constructor(vocabPath: string, options: BertTokenizerOptions = {}) {
    const vocab = new Map<string, number>();
    const lines = readFileSync(vocabPath, "utf8").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const token = lines[i].replace(/\r$/, "");
      if (token.length === 0) continue;
      vocab.set(token, i);
    }
    this.vocab = vocab;
    this.doLowerCase = options.doLowerCase ?? true;
    this.tokenizeChineseChars = options.tokenizeChineseChars ?? true;
  }

  // Full piece list WITHOUT truncation and WITHOUT CLS/SEP. Used by encode()
  // and by the segmenter's exact token counting.
  tokenizePieces(text: string): Piece[] {
    const pieces: Piece[] = [];
    let cursor = 0;
    for (const match of text.matchAll(/\[(?:PAD|UNK|CLS|SEP|MASK)\]/g)) {
      for (const piece of this.tokenizePieces(text.slice(cursor, match.index))) {
        pieces.push({ ...piece, start: piece.start + cursor, end: piece.end + cursor });
      }
      pieces.push({ piece: match[0], id: this.vocab.get(match[0])!, start: match.index, end: match.index + match[0].length });
      cursor = match.index + match[0].length;
    }
    if (cursor) {
      for (const piece of this.tokenizePieces(text.slice(cursor))) pieces.push({ ...piece, start: piece.start + cursor, end: piece.end + cursor });
      return pieces;
    }
    if (!this.tokenizeChineseChars) {
      // Published BERT alternative path: whitespace split only (punctuation and
      // CJK chars stay inside runs); per-unit origins still exact.
      const re = /\S+/gu;
      for (let m = re.exec(text); m !== null; m = re.exec(text)) {
        const chars: Array<{ ch: string; start: number; end: number }> = [];
        let idx = m.index;
        for (const ch of m[0]) {
          chars.push({ ch, start: idx, end: idx + ch.length });
          idx += ch.length;
        }
        const built = buildBasicToken(chars, this.doLowerCase);
        pieces.push(...wordPieceWithOffsets(built.token, built.origins, this.vocab));
      }
      return pieces;
    }
    for (const raw of basicTokenizeWithOffsets(text, this.doLowerCase)) {
      pieces.push(...wordPieceWithOffsets(raw.token, raw.origins, this.vocab));
    }
    return pieces;
  }

  encode(text: string, maxLength: number): EncodedInputs {
    let pieces = this.tokenizePieces(text);
    if (pieces.length > maxLength - 2) {
      pieces = pieces.slice(0, maxLength - 2);
    }

    const cls = this.vocab.get(CLS_TOKEN)!;
    const sep = this.vocab.get(SEP_TOKEN)!;
    const inputIds = [cls, ...pieces.map((p) => p.id), sep];
    const tokens = [CLS_TOKEN, ...pieces.map((p) => p.piece), SEP_TOKEN];
    const pieceOffsets: Array<[number, number]> = [
      [0, 0],
      ...pieces.map((p) => [p.start, p.end] as [number, number]),
      [0, 0],
    ];
    return {
      inputIds,
      attentionMask: inputIds.map(() => 1),
      tokenTypeIds: inputIds.map(() => 0),
      tokens,
      pieceOffsets,
    };
  }
}
