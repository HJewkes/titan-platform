import { existsSync, realpathSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { z } from "zod";
import { readRule } from "../bench/rules.js";
import { PACKAGE_DIR } from "../paths.js";

const StorageRule = z.object({
  /** A private root with any path segment matching one of these is refused. */
  refusedFolderPatterns: z.array(z.string().min(1)),
  maxRunGiB: z.number().positive(),
  freeFloorGiB: z.number().nonnegative(),
});
type StorageRule = z.infer<typeof StorageRule>;

const defaultStorageRule = (): string => join(PACKAGE_DIR, "rig", "storage.json");
export const readStorageRule = (path = defaultStorageRule()): StorageRule => readRule(path, StorageRule);

const GIB = 1024 ** 3;

/** The deepest existing directory at or above `path`, with symlinks resolved, so a link into a repo is caught. */
function existingReal(path: string): string {
  let at = resolve(path);
  while (!existsSync(at)) at = dirname(at);
  return realpathSync(at);
}

function gitWorkTree(dir: string): string | undefined {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return undefined;
  }
}

/** Throws unless `root` sits outside every git work tree and outside every refused folder (rule file or environment). */
export const REFUSED_FOLDERS_ENV = "PERCEPTION_REFUSED_FOLDERS";

/** The rule file's patterns plus the comma-separated ones in `$PERCEPTION_REFUSED_FOLDERS`. */
function refusedPatterns(rule: StorageRule, env: Readonly<Record<string, string | undefined>>): RegExp[] {
  const fromEnv = (env[REFUSED_FOLDERS_ENV] ?? "").split(",").map((p) => p.trim()).filter((p) => p !== "");
  return [...rule.refusedFolderPatterns, ...fromEnv].map((p) => new RegExp(p));
}

export function checkPrivateRoot(root: string, rule: StorageRule, env: Readonly<Record<string, string | undefined>> = process.env): void {
  const real = existingReal(root);
  const tree = gitWorkTree(real);
  if (tree !== undefined) throw new Error(`private root ${root} is inside the git work tree ${tree}; room audio never goes in a repository`);
  const patterns = refusedPatterns(rule, env);
  const segments = [...real.split(sep), ...resolve(root).split(sep)].filter((s) => s !== "");
  const refused = segments.find((segment) => patterns.some((p) => p.test(segment)));
  if (refused !== undefined) throw new Error(`private root ${root} is under the refused folder ${refused}`);
}

type FreeBytes = (path: string) => Promise<number>;

const freeBytes: FreeBytes = async (path) => {
  const stats = await statfs(path);
  return Number(stats.bavail) * Number(stats.bsize);
};

/** Throws when a run of `estimateBytes` is over the cap or would leave the disk under the floor. */
export async function checkDisk(root: string, estimateBytes: number, rule: StorageRule, free: FreeBytes = freeBytes): Promise<void> {
  if (estimateBytes > rule.maxRunGiB * GIB) throw new Error(`run needs ${(estimateBytes / GIB).toFixed(2)} GiB, over the ${rule.maxRunGiB} GiB cap`);
  const available = await free(existingReal(root));
  const left = (available - estimateBytes) / GIB;
  if (left < rule.freeFloorGiB) throw new Error(`run would leave ${left.toFixed(2)} GiB free under ${root}, under the ${rule.freeFloorGiB} GiB floor`);
}
