import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";

const SHA256_HEX = /^[0-9a-f]{64}$/;
const EXT = /^[a-z0-9]+$/;

/** Content-addressed path: `<root>/blobs/sha256/<first two hex>/<full hash>.<ext>`. */
export function clipPath(root: string, sha256: string, ext: string): string {
  if (!SHA256_HEX.test(sha256)) throw new Error(`not a lowercase sha256 hex digest: ${sha256}`);
  if (!EXT.test(ext)) throw new Error(`not a bare lowercase extension: ${ext}`);
  return join(root, "blobs", "sha256", sha256.slice(0, 2), `${sha256}.${ext}`);
}

/** Streams the file through sha256, so a large video never sits in memory whole. */
export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  const chunks: AsyncIterable<Buffer> = createReadStream(path);
  for await (const chunk of chunks) hash.update(chunk);
  return hash.digest("hex");
}

export type ClipRef = { sha256: string; bytes: number; ext: string };

export type VerifyResult =
  | { ok: true; path: string }
  | { ok: false; path: string; reason: "missing" | "size" | "hash"; detail: string };

/** Checks the blob a clip names: present, then the cheap size check, then the full hash. */
export async function verifyClip(root: string, clip: ClipRef): Promise<VerifyResult> {
  const path = clipPath(root, clip.sha256, clip.ext);
  const size = await statSize(path);
  if (size === undefined) return { ok: false, path, reason: "missing", detail: "no blob at path" };
  if (size !== clip.bytes) {
    return { ok: false, path, reason: "size", detail: `expected ${clip.bytes} bytes, found ${size}` };
  }
  const actual = await sha256File(path);
  if (actual !== clip.sha256) {
    return { ok: false, path, reason: "hash", detail: `expected ${clip.sha256}, found ${actual}` };
  }
  return { ok: true, path };
}

async function statSize(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}
