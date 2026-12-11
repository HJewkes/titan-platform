import { spawn } from "node:child_process";
import { createHash, type Hash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, statfs, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { appDirs } from "@titan-design/app-paths";
import { sha256File } from "@titan-design/media-replay";
import type { ModelRow } from "./rules.js";

export const MODEL_DIR_ENV = "PERCEPTION_MODEL_DIR";

/** Every request names a generic client and nothing about who runs it. */
const USER_AGENT = "Mozilla/5.0 (compatible; model-fetch/1.0)";
const GIB = 2 ** 30;
/** Written inside an extracted archive, since the archive itself is never kept to hash again. */
const ARCHIVE_MARKER = ".archive-sha256";

export type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;

/** A running extractor: write the archive bytes to `input`; `done` settles when it has finished. */
export interface Extraction {
  input: Writable;
  done: Promise<void>;
}

export interface FetchModelDeps {
  dir: string;
  fetch: Fetch;
  freeBytes: (path: string) => Promise<number>;
  extract: (format: NonNullable<ModelRow["archive"]>["format"], into: string) => Extraction;
}

export type FetchOutcome = { status: "verified" | "fetched"; path: string };

export function modelDir(env: Readonly<Record<string, string | undefined>>): string {
  return env[MODEL_DIR_ENV] || join(appDirs("perception", { env }).cache, "models");
}

const targetPath = (row: ModelRow, dir: string): string => join(dir, row.archive?.dir ?? row.file ?? row.id);

/** True when the target is present with the pinned hash; throws when it is present with another. */
async function alreadyPinned(row: ModelRow, target: string): Promise<boolean> {
  if (!existsSync(target)) return false;
  const marker = join(target, ARCHIVE_MARKER);
  if (row.archive && !existsSync(marker)) throw new Error(`${target} exists but was not unpacked by bench, so its archive hash is unknown; delete it to re-fetch`);
  const found = row.archive ? (await readFile(marker, "utf8")).trim() : await sha256File(target);
  if (found === row.sha256) return true;
  throw new Error(`${target} exists but its sha256 is ${found}, not the pinned ${row.sha256}; delete it to re-fetch`);
}

async function checkFloor(row: ModelRow, floorGiB: number, deps: FetchModelDeps): Promise<void> {
  const need = row.archive?.unpackedBytes ?? row.bytes;
  const left = (await deps.freeBytes(deps.dir)) - need;
  if (left < floorGiB * GIB) {
    throw new Error(`refusing to fetch ${row.id}: ${(left / GIB).toFixed(1)} GiB would be left free under ${deps.dir}, floor is ${floorGiB} GiB`);
  }
}

async function* hashed(body: ReadableStream<Uint8Array>, hash: Hash): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    hash.update(next.value);
    yield next.value;
  }
}

async function open(row: ModelRow, deps: FetchModelDeps): Promise<ReadableStream<Uint8Array>> {
  const response = await deps.fetch(row.url, { headers: { "user-agent": USER_AGENT } });
  if (!response.ok || !response.body) throw new Error(`GET ${row.url}: HTTP ${response.status}`);
  return response.body;
}

function checkHash(row: ModelRow, hash: Hash): void {
  const got = hash.digest("hex");
  if (got !== row.sha256) throw new Error(`${row.id}: downloaded sha256 ${got} is not the pinned ${row.sha256}; deleted`);
}

async function fetchFile(row: ModelRow, target: string, deps: FetchModelDeps): Promise<void> {
  const partial = `${target}.partial`;
  const hash = createHash("sha256");
  try {
    await pipeline(hashed(await open(row, deps), hash), createWriteStream(partial));
    checkHash(row, hash);
  } catch (err) {
    await rm(partial, { force: true });
    throw err;
  }
  await rename(partial, target);
}

async function fetchArchive(row: ModelRow, archive: NonNullable<ModelRow["archive"]>, target: string, deps: FetchModelDeps): Promise<void> {
  const scratch = join(deps.dir, `.${row.id}.partial`);
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch, { recursive: true });
  const hash = createHash("sha256");
  try {
    const extraction = deps.extract(archive.format, scratch);
    await Promise.all([pipeline(hashed(await open(row, deps), hash), extraction.input), extraction.done]);
    checkHash(row, hash);
    await writeFile(join(scratch, archive.dir, ARCHIVE_MARKER), `${row.sha256}\n`);
    await rename(join(scratch, archive.dir), target);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Puts one pinned model in the model directory. A present copy with the pinned hash is kept; a
 * fetch that would leave less than the floor free is refused before any network call.
 */
export async function fetchModel(row: ModelRow, floorGiB: number, deps: FetchModelDeps): Promise<FetchOutcome> {
  const target = targetPath(row, deps.dir);
  if (await alreadyPinned(row, target)) return { status: "verified", path: target };
  await checkFloor(row, floorGiB, deps);
  await mkdir(dirname(target), { recursive: true });
  if (row.archive) await fetchArchive(row, row.archive, target, deps);
  else await fetchFile(row, target, deps);
  return { status: "fetched", path: target };
}

/** `tar` reads the archive from stdin, so no tarball is kept on disk. */
export function tarExtract(format: NonNullable<ModelRow["archive"]>["format"], into: string): Extraction {
  const child = spawn("tar", [format === "tar.bz2" ? "-xjf" : "-xzf", "-", "-C", into], { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}: ${stderr.trim()}`))));
  });
  return { input: child.stdin, done };
}

export async function statfsFree(path: string): Promise<number> {
  let dir = path;
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  const stats = await statfs(dir);
  return stats.bavail * stats.bsize;
}
