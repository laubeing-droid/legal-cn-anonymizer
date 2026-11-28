// BERT WordPiece tokenizer over the bert-base-chinese vocabulary (vocab.txt).
// Deterministic re-implementation of the published BERT tokenization algorithm:
// clean text -> CJK char spacing -> lowercasing + accent stripping ->
// whitespace/punctuation splitting -> greedy longest-match-first WordPiece.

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

const WHITESPACE_RE = /[\s\p{Zs}]/u;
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

// Published BERT basic tokenization: clean, space out CJK chars, lowercase,
// strip accents, split on whitespace and punctuation.
export function basicTokenize(text: string, doLowerCase: boolean): string[] {
  let cleaned = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0 || cp === 0xfffd || CONTROL_RE.test(ch) || WHITESPACE_RE.test(ch)) {
      cleaned += " ";
      continue;
    }
    cleaned += isCjkCodePoint(cp) ? ` ${ch} ` : ch;
  }
  const tokens: string[] = [];
  for (const raw of cleaned.split(/\s+/u)) {
    if (raw.length === 0) continue;
    const token = doLowerCase ? stripAccents(raw.toLowerCase()) : raw;
    let current = "";
    for (const ch of token) {
      if (isPunctuationChar(ch)) {
        if (current.length > 0) tokens.push(current);
        tokens.push(ch);
        current = "";
      } else {
        current += ch;
      }
    }
    if (current.length > 0) tokens.push(current);
  }
  return tokens;
}

interface WordPieceResult {
  ids: number[];
  pieces: string[];
}

// Greedy longest-match-first WordPiece with "##" continuation markers.
// Any word with an unmatched prefix degrades entirely to [UNK], matching BERT.
function wordPiece(
  token: string,
  vocab: ReadonlyMap<string, number>,
): WordPieceResult {
  const unkId = vocab.get(UNK_TOKEN)!;
  const exact = vocab.get(token);
  if (exact !== undefined) {
    return { ids: [exact], pieces: [token] };
  }
  if (token.length > MAX_INPUT_CHARS_PER_WORD) {
    return { ids: [unkId], pieces: [UNK_TOKEN] };
  }
  const ids: number[] = [];
  const pieces: string[] = [];
  let start = 0;
  while (start < token.length) {
    let end = token.length;
    let matchedId = -1;
    while (start < end) {
      const piece = (start === 0 ? "" : "##") + token.slice(start, end);
      const id = vocab.get(piece);
      if (id !== undefined) {
        matchedId = id;
        pieces.push(piece);
        break;
      }
      end -= 1;
    }
    if (matchedId === -1) {
      return { ids: [unkId], pieces: [UNK_TOKEN] };
    }
    ids.push(matchedId);
    start = end;
  }
  return { ids, pieces };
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

  encode(text: string, maxLength: number): EncodedInputs {
    const rawTokens = this.tokenizeChineseChars
      ? basicTokenize(text, this.doLowerCase)
      : text.split(/\s+/u).filter((t) => t.length > 0);
    const pieces: string[] = [];
    const pieceIds: number[] = [];
    for (const token of rawTokens) {
      const result = wordPiece(token, this.vocab);
      pieces.push(...result.pieces);
      pieceIds.push(...result.ids);
    }

    if (pieces.length > maxLength - 2) {
      pieces.length = maxLength - 2;
      pieceIds.length = maxLength - 2;
    }

    const inputIds = [this.vocab.get(CLS_TOKEN)!, ...pieceIds, this.vocab.get(SEP_TOKEN)!];
    const tokens = [CLS_TOKEN, ...pieces, SEP_TOKEN];
    return {
      inputIds,
      attentionMask: inputIds.map(() => 1),
      tokenTypeIds: inputIds.map(() => 0),
      tokens,
    };
  }
}
