import { existsSync } from "node:fs";
import { mkdir, statfs } from "node:fs/promises";
import { dirname, relative } from "node:path";
import { clipPath, verifyClip, type Clip } from "@titan-design/media-replay";
import type { CommandRunner } from "./command.js";

export const CORPUS_REMOTE_ENV = "PERCEPTION_CORPUS_REMOTE";

/** `corpus fetch` refuses when it would leave less than this free on the corpus disk. */
export const MIN_FREE_BYTES = 10 * 1024 ** 3;

interface SyncDeps {
  run: CommandRunner;
  root: string;
  /** An rsync destination such as `host:/path/to/corpus`; never hard-coded, it comes from a flag or the environment. */
  remote: string;
  freeBytes?: (path: string) => Promise<number>;
}

async function statfsFree(path: string): Promise<number> {
  let dir = path;
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  const stats = await statfs(dir);
  return stats.bavail * stats.bsize;
}

const blobList = (root: string, clips: readonly Clip[]): string =>
  clips.map((clip) => relative(root, clipPath(root, clip.sha256, clip.ext))).join("\n") + "\n";

async function partition(root: string, clips: readonly Clip[]): Promise<{ present: Clip[]; absent: Clip[] }> {
  const present: Clip[] = [];
  const absent: Clip[] = [];
  for (const clip of clips) ((await verifyClip(root, clip)).ok ? present : absent).push(clip);
  return { present, absent };
}

/** Copies every blob this host holds intact to the remote, by hash list over ssh. */
export async function pushCorpus(clips: readonly Clip[], deps: SyncDeps): Promise<{ pushed: Clip[]; absent: Clip[] }> {
  const { present, absent } = await partition(deps.root, clips);
  if (present.length > 0) await deps.run("rsync", ["-a", "--files-from=-", "-e", "ssh", `${deps.root}/`, `${deps.remote}/`], blobList(deps.root, present));
  return { pushed: present, absent };
}

/** Pulls every blob this host lacks or holds corrupt, refusing first when that would leave under 10 GiB free. */
export async function fetchCorpus(clips: readonly Clip[], deps: SyncDeps): Promise<{ fetched: Clip[] }> {
  const { absent } = await partition(deps.root, clips);
  if (absent.length === 0) return { fetched: [] };
  const needed = absent.reduce((sum, clip) => sum + clip.bytes, 0);
  const free = await (deps.freeBytes ?? statfsFree)(deps.root);
  if (free - needed < MIN_FREE_BYTES) {
    const gib = (n: number): string => (n / 1024 ** 3).toFixed(2);
    throw new Error(`refusing to fetch ${gib(needed)} GiB: ${gib(free)} GiB free would drop under ${gib(MIN_FREE_BYTES)} GiB`);
  }
  await mkdir(deps.root, { recursive: true });
  // --checksum: a corrupt blob of the right size and age would pass rsync's quick check.
  await deps.run("rsync", ["-a", "--checksum", "--files-from=-", "-e", "ssh", `${deps.remote}/`, `${deps.root}/`], blobList(deps.root, absent));
  return { fetched: absent };
}
