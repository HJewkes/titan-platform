import { createWriteStream, existsSync } from "node:fs";
import { mkdir, open, rename, stat, statfs, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { clipPath, ClipSchema, sha256File, type Clip } from "@titan-design/media-replay";
import type { CommandRunner } from "./command.js";
import { mergeBuild, type ClipOutcome } from "./manifest.js";
import { CORPUS_RATE } from "./speech.js";

/** Every request names a generic client and nothing about who runs it. */
export const USER_AGENT = "Mozilla/5.0 (compatible; corpus-fetch/1.0)";

export type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;

export interface ImportDeps {
  /** Corpus root; blobs under `<root>/blobs/sha256/`, downloads under `<root>/raw/`. */
  root: string;
  run: CommandRunner;
  fetch: Fetch;
  /** Today's date as `YYYY-MM-DD`, recorded as `retrieved`. */
  today: string;
  log?: (line: string) => void;
}

/** Streams a URL to `dest` through a `.partial` name; an existing file of the expected size is kept. */
export async function download(deps: Pick<ImportDeps, "fetch">, url: string, dest: string, expectBytes?: number): Promise<void> {
  if (existsSync(dest) && (expectBytes === undefined || (await stat(dest)).size === expectBytes)) return;
  await mkdir(dirname(dest), { recursive: true });
  const response = await deps.fetch(url, { headers: { "user-agent": USER_AGENT } });
  if (!response.ok || !response.body) throw new Error(`GET ${url}: HTTP ${response.status}`);
  await pipeline(chunksOf(response.body), createWriteStream(`${dest}.partial`));
  const size = (await stat(`${dest}.partial`)).size;
  if (expectBytes !== undefined && size !== expectBytes) throw new Error(`GET ${url}: expected ${expectBytes} bytes, got ${size}`);
  await rename(`${dest}.partial`, dest);
}

async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) yield next.value;
}

/** Fetches and parses a JSON document with the generic user agent. */
export async function fetchJson(deps: Pick<ImportDeps, "fetch">, url: string): Promise<unknown> {
  const response = await deps.fetch(url, { headers: { "user-agent": USER_AGENT } });
  if (!response.ok) throw new Error(`GET ${url}: HTTP ${response.status}`);
  return response.json();
}

/** Bit-exact flags keep ffmpeg's version string out of the WAV, so a re-import yields the same bytes. */
export function wavArgs(inputs: readonly string[], output: string, extra: readonly string[] = []): string[] {
  const ins = inputs.flatMap((input) => ["-i", input]);
  const codec = ["-ac", "1", "-ar", String(CORPUS_RATE), "-c:a", "pcm_s16le", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact"];
  return ["-nostdin", "-y", "-loglevel", "error", ...ins, ...extra, ...codec, output];
}

/** Duration of a 16-bit mono WAV from its data chunk, read without loading the samples. */
export async function wavDurationUs(path: string): Promise<number> {
  const handle = await open(path, "r");
  try {
    const head = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    for (let at = 12; at + 8 <= bytesRead; ) {
      const size = head.readUInt32LE(at + 4);
      if (head.toString("ascii", at, at + 4) === "data") return Math.round(((size / 2) * 1_000_000) / CORPUS_RATE);
      at += 8 + size + (size % 2);
    }
    throw new Error(`${path}: no WAV data chunk in the first 4 KiB`);
  } finally {
    await handle.close();
  }
}

/** Moves a finished file into the content-addressed store and returns its hash and size. */
export async function storeFile(root: string, path: string, ext: string): Promise<{ sha256: string; bytes: number }> {
  const sha256 = await sha256File(path);
  const bytes = (await stat(path)).size;
  const dest = clipPath(root, sha256, ext);
  await mkdir(dirname(dest), { recursive: true });
  if (existsSync(dest)) await unlink(path);
  else await rename(path, dest);
  return { sha256, bytes };
}

type RowFields = Pick<Clip, "id" | "set" | "source" | "licence" | "labels">;

/** Stores a 16 kHz mono WAV and returns its manifest row. */
export async function audioRow(root: string, wavPath: string, fields: RowFields): Promise<Clip> {
  const durationUs = await wavDurationUs(wavPath);
  const { sha256, bytes } = await storeFile(root, wavPath, "wav");
  const format = { sampleRate: CORPUS_RATE, channels: 1, durationUs };
  return ClipSchema.parse({ ...fields, kind: "audio", sha256, bytes, ext: "wav", format });
}

/** Replaces the rows of the imported sets, keeps every other row, and sorts by id. */
export function mergeImport(previous: readonly Clip[], imported: readonly Clip[], sets: readonly string[]): { clips: Clip[]; outcomes: ClipOutcome[] } {
  return mergeBuild({ previous, built: imported, skipped: [], sets: new Set(sets), update: true });
}

/** Refuses to start an import that would leave the corpus disk under `floorBytes` free. */
export async function checkFreeDisk(root: string, floorBytes: number, free: (path: string) => Promise<number> = statfsFree): Promise<void> {
  const bytes = await free(root);
  if (bytes < floorBytes) throw new Error(`refusing to import: ${(bytes / 1e9).toFixed(1)} GB free under ${root}, floor is ${(floorBytes / 1e9).toFixed(0)} GB`);
}

async function statfsFree(path: string): Promise<number> {
  let dir = path;
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  const stats = await statfs(dir);
  return stats.bavail * stats.bsize;
}
