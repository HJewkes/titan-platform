import * as path from "node:path";
import { workingTreeSource, type IndexSource } from "./index-source.js";
import { manifestTargets } from "./manifest-targets.js";
import { isObject, joinId, mappingTiers, remapOutput, sourceCandidates, type OutputMapping } from "./output-mapping.js";

type ManifestSource = Pick<IndexSource, "fileExists" | "readFile">;

const EXTENSIONLESS_SOURCES = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx"] as const;

/**
 * Indexed file ids a workspace `package.json` declares as entries (`exports`,
 * `imports`, `main`, `module`, `types`, `bin`), so dead-module reachability can
 * seed from them. Every package dir that holds an indexed file is read; an
 * emitted path maps back to source through the package tsconfig's
 * `outDir`/`rootDir` (following relative `extends`).
 */
export function packageEntryFileIds(
  repoRoot: string,
  fileIds: Iterable<string>,
  source: ManifestSource = workingTreeSource(),
): Set<string> {
  const ids = new Set(fileIds);
  const out = new Set<string>();
  for (const dir of packageDirs(repoRoot, ids, source)) {
    for (const id of entriesOf(repoRoot, dir, ids, source)) out.add(id);
  }
  return out;
}

/** Every ancestor dir of an indexed file (`.` is the repo root) that holds a `package.json`. */
function packageDirs(repoRoot: string, ids: ReadonlySet<string>, source: ManifestSource): string[] {
  const hasManifest = new Map<string, boolean>();
  for (const id of ids) {
    for (let dir = path.posix.dirname(id); !hasManifest.has(dir); dir = path.posix.dirname(dir)) {
      hasManifest.set(dir, source.fileExists(path.join(repoRoot, dir, "package.json")));
    }
  }
  return [...hasManifest].filter(([, has]) => has).map(([dir]) => dir);
}

function entriesOf(repoRoot: string, dir: string, ids: ReadonlySet<string>, source: ManifestSource): string[] {
  const manifest = readJsonObject(source, path.join(repoRoot, dir, "package.json"));
  if (!manifest) return [];
  const tiers = mappingTiers(repoRoot, dir, source);
  const matchesThrough = (target: string, mappings: readonly OutputMapping[]) =>
    (target === "." ? packageRootTargets(dir, mappings) : [joinId(dir, target)]).flatMap((t) => matchTarget(t, mappings, ids));
  const matches = (target: string) => {
    for (const mappings of tiers) {
      const found = matchesThrough(target, mappings);
      if (found.length > 0) return found;
    }
    return [];
  };
  return manifestTargets(manifest).flatMap(({ target, excluding }) => {
    const excluded = new Set(excluding.flatMap(matches));
    return matches(target).filter((id) => !excluded.has(id));
  });
}

/** A `.` target names the package directory; a build that emits elsewhere makes its output dir the entry directory too. */
function packageRootTargets(dir: string, mappings: readonly OutputMapping[]): string[] {
  return [dir, ...mappings.map((m) => m.outDir)];
}

function readJsonObject(source: ManifestSource, abs: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(source.readFile(abs));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The indexed files one manifest target names, through every output mapping and the target itself. */
function matchTarget(target: string, mappings: readonly OutputMapping[], ids: ReadonlySet<string>): string[] {
  const spellings = [target, ...mappings.flatMap((m) => remapOutput(target, m))];
  if (target.includes("*")) return spellings.flatMap((s) => matchPattern(s, ids));
  return spellings.flatMap(targetCandidates).filter((id) => ids.has(id));
}

/** A target with no extension names a module (`index`) or a directory (`./dist`); resolve both the way Node does. */
function targetCandidates(spelling: string): string[] {
  if (path.posix.extname(spelling) !== "") return sourceCandidates(spelling);
  const bases = [spelling, `${spelling}/index`];
  return [spelling, ...bases.flatMap((base) => EXTENSIONLESS_SOURCES.map((ext) => base + ext))];
}

/** Indexed files a subpath pattern (`./*` style; `*` spans any run of characters, `/` included) covers. */
function matchPattern(pattern: string, ids: ReadonlySet<string>): string[] {
  const star = pattern.indexOf("*");
  const prefix = escapeRegExp(pattern.slice(0, star));
  const suffixes = sourceCandidates(pattern.slice(star + 1)).map(escapeRegExp);
  const re = new RegExp(`^${prefix}.+(?:${suffixes.join("|")})$`);
  return [...ids].filter((id) => re.test(id));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
