/** Normal piece to log-probability, read from a SentencePiece unigram `ModelProto`. */
export type PieceScores = ReadonlyMap<string, number>;

/** A phrase as the model's tokens, with any characters no piece covers. */
export interface TokenisedPhrase {
  phrase: string;
  tokens: string[];
  unknown: string[];
}

const WORD_BOUNDARY = "▁";
const NORMAL = 1;
const USER_DEFINED = 4;

class ProtoReader {
  private at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.at >= this.bytes.length;
  }

  varint(): number {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = this.bytes[this.at++];
      if (byte === undefined) throw new Error("sentencepiece model: truncated varint");
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
  }

  take(length: number): Uint8Array {
    if (this.at + length > this.bytes.length) throw new Error("sentencepiece model: truncated field");
    const slice = this.bytes.subarray(this.at, this.at + length);
    this.at += length;
    return slice;
  }

  /** Reads one field: a number for a varint, the payload bytes for a length-delimited or 32-bit field. */
  next(): { field: number; value: number | Uint8Array | undefined } {
    const key = this.varint();
    const wireType = key & 7;
    const field = key >>> 3;
    if (wireType === 0) return { field, value: this.varint() };
    if (wireType === 2) return { field, value: this.take(this.varint()) };
    if (wireType === 5) return { field, value: this.take(4) };
    if (wireType === 1) return { field, value: void this.take(8) };
    throw new Error(`sentencepiece model: unsupported wire type ${wireType}`);
  }
}

interface Piece {
  piece: string;
  score: number;
  type: number;
}

function readPiece(bytes: Uint8Array): Piece {
  const reader = new ProtoReader(bytes);
  const piece: Piece = { piece: "", score: 0, type: NORMAL };
  while (!reader.done) {
    const { field, value } = reader.next();
    if (field === 1 && value instanceof Uint8Array) piece.piece = new TextDecoder().decode(value);
    if (field === 2 && value instanceof Uint8Array) piece.score = new DataView(value.buffer, value.byteOffset, 4).getFloat32(0, true);
    if (field === 3 && typeof value === "number") piece.type = value;
  }
  return piece;
}

/** Reads the normal and user-defined pieces of a SentencePiece model (field 1 of `ModelProto`), skipping the rest. */
export function readSentencePieceModel(bytes: Uint8Array): PieceScores {
  const reader = new ProtoReader(bytes);
  const scores = new Map<string, number>();
  while (!reader.done) {
    const { field, value } = reader.next();
    if (field !== 1 || !(value instanceof Uint8Array)) continue;
    const { piece, score, type } = readPiece(value);
    if (type === NORMAL || type === USER_DEFINED) scores.set(piece, score);
  }
  return scores;
}

/** Unigram Viterbi on one word: the segmentation with the highest summed log-probability. */
function encodeWord(word: string, scores: PieceScores, unknownScore: number): string[] {
  const chars = [...word];
  const best: { score: number; from: number; piece: string }[] = [{ score: 0, from: -1, piece: "" }];
  for (let end = 1; end <= chars.length; end++) {
    const single = chars[end - 1]!;
    best[end] = { score: best[end - 1]!.score + (scores.get(single) ?? unknownScore), from: end - 1, piece: single };
    for (let start = 0; start < end - 1; start++) {
      const piece = chars.slice(start, end).join("");
      const score = scores.get(piece);
      if (score !== undefined && best[start]!.score + score > best[end]!.score) {
        best[end] = { score: best[start]!.score + score, from: start, piece };
      }
    }
  }
  const tokens: string[] = [];
  for (let at = chars.length; at > 0; at = best[at]!.from) tokens.unshift(best[at]!.piece);
  return tokens;
}

/**
 * Tokenises a plain phrase as the model's SentencePiece unigram encoder does: upper-cased, split on whitespace, each
 * word prefixed with the word-boundary mark. A character no piece covers is listed in `unknown`, never dropped.
 */
export function tokenisePhrase(phrase: string, scores: PieceScores): TokenisedPhrase {
  // SentencePiece scores an unknown character well below the rarest piece, so a known path always wins.
  const unknownScore = Math.min(0, ...scores.values()) - 10;
  const words = phrase.trim().toUpperCase().split(/\s+/).filter(Boolean);
  const tokens = words.flatMap((word) => encodeWord(WORD_BOUNDARY + word, scores, unknownScore));
  const unknown = [...new Set(tokens.filter((token) => !scores.has(token)))];
  return { phrase, tokens, unknown };
}
