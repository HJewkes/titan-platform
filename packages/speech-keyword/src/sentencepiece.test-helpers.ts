import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function varint(value: number): number[] {
  const bytes: number[] = [];
  for (let v = value; ; v = Math.floor(v / 128)) {
    if (v < 128) return [...bytes, v];
    bytes.push((v % 128) | 0x80);
  }
}

function lengthDelimited(field: number, payload: Uint8Array): number[] {
  return [...varint((field << 3) | 2), ...varint(payload.length), ...payload];
}

function encodePiece(piece: string, score: number, type: number): Uint8Array {
  const scoreBytes = new Uint8Array(4);
  new DataView(scoreBytes.buffer).setFloat32(0, score, true);
  return new Uint8Array([
    ...lengthDelimited(1, new TextEncoder().encode(piece)),
    ...varint((2 << 3) | 5),
    ...scoreBytes,
    ...varint(3 << 3),
    ...varint(type),
  ]);
}

/** A SentencePiece `ModelProto` holding the given pieces, plus a trainer spec field the reader must skip. */
export function sentencePieceModel(pieces: [piece: string, score: number, type?: number][]): Uint8Array {
  const trainerSpec = new Uint8Array([...varint(3 << 3), 1]);
  return new Uint8Array([
    ...pieces.flatMap(([piece, score, type = 1]) => lengthDelimited(1, encodePiece(piece, score, type))),
    ...lengthDelimited(2, trainerSpec),
  ]);
}

/** A KWS model dir with float and int8 transducer files (empty) and a synthetic `bpe.model`. */
export function fakeKwsModelDir(pieces: [piece: string, score: number, type?: number][]): string {
  const dir = mkdtempSync(join(tmpdir(), "speech-keyword-"));
  for (const part of ["encoder", "decoder", "joiner"]) {
    writeFileSync(join(dir, `${part}-epoch-1.onnx`), "");
    writeFileSync(join(dir, `${part}-epoch-1.int8.onnx`), "");
  }
  writeFileSync(join(dir, "tokens.txt"), "");
  writeFileSync(join(dir, "bpe.model"), sentencePieceModel(pieces));
  return dir;
}
