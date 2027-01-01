import * as path from "node:path";
import { ts } from "ts-morph";
import { inRepoFileId } from "./extractors/module-resolution.js";
import type { IndexSource } from "./index-source.js";

type ManifestSource = Pick<IndexSource, "fileExists" | "readFile">;

/** Repo-relative posix dirs: where a build emits (`outDir`) and what it emits from (`rootDir`). */
export interface OutputMapping {
  outDir: string;
  rootDir: string;
}

interface CompilerDirs {
  outDir?: string;
  rootDir?: string;
}

/** The configs a package build reads, the dedicated build config first. */
const BUILD_TSCONFIGS = ["tsconfig.build.json", "tsconfig.json"] as const;

/** The convention for a package whose tsconfig names no dirs. */
const DIST_TO_SRC: OutputMapping = { outDir: "dist", rootDir: "src" };

const MAX_EXTENDS_DEPTH = 8;

const DECLARATION_FILE = /\.d\.[mc]?ts$/;

/** The source extensions TypeScript resolves an emitted extension back to; longest suffix first. */
const SOURCE_EXTENSIONS: readonly (readonly [string, readonly string[]])[] = [
  [".d.mts", [".mts"]],
  [".d.cts", [".cts"]],
  [".d.ts", [".ts", ".tsx"]],
  [".mjs", [".mts", ".mjs"]],
  [".cjs", [".cts", ".cjs"]],
  [".jsx", [".tsx", ".jsx"]],
  [".js", [".ts", ".tsx", ".js", ".jsx"]],
];

/**
 * Maps an in-repo emitted declaration file back to the source it was built from,
 * or returns the path unchanged. A workspace package's `types` entry names build
 * output, which the file walk excludes, so an edge left on it points at no node.
 * Ancestor dirs are tried nearest first, and all of them, because a build may
 * write its own `package.json` inside the output dir. A dir that is no package
 * has no tsconfig layout to read, so only the `dist`/`src` convention applies.
 */
export function createSourceMapper(repoRoot: string, source: ManifestSource): (abs: string) => string {
  const byDir = new Map<string, OutputMapping[]>();
  const mappingsOf = (dir: string): OutputMapping[] => {
    let mappings = byDir.get(dir);
    if (!mappings) {
      const isPackage = source.fileExists(path.join(repoRoot, dir, "package.json"));
      mappings = isPackage ? mappingTiers(repoRoot, dir, source).flat() : [distToSrc(dir)];
      byDir.set(dir, mappings);
    }
    return mappings;
  };
  const sourceIn = (dir: string, id: string): string | undefined =>
    mappingsOf(dir)
      .flatMap((mapping) => remapOutput(id, mapping))
      .flatMap(sourceCandidates)
      .filter((candidate) => !DECLARATION_FILE.test(candidate))
      .map((candidate) => path.join(repoRoot, candidate))
      .find((candidate) => source.fileExists(candidate));

  return (abs) => {
    const id = DECLARATION_FILE.test(abs) ? inRepoFileId(repoRoot, abs) : null;
    if (id === null) return abs;
    for (let dir = path.posix.dirname(id); ; dir = path.posix.dirname(dir)) {
      const found = sourceIn(dir, id);
      if (found !== undefined) return found;
      if (dir === ".") return abs;
    }
  };
}

function toId(repoRoot: string, abs: string): string | null {
  const rel = path.relative(repoRoot, abs).split(path.sep).join("/");
  if (rel.startsWith("../") || rel === ".." || path.isAbsolute(rel)) return null;
  return rel === "" ? "." : rel;
}

/**
 * Mappings in the order to try them: what the tsconfigs name, then the `dist`/`src`
 * convention, for a bundled build whose configured `rootDir` does not hold the source.
 */
export function mappingTiers(repoRoot: string, dir: string, source: ManifestSource): OutputMapping[][] {
  const configured = configuredMappings(repoRoot, dir, source);
  const fallback = distToSrc(dir);
  const named = configured.some((m) => m.outDir === fallback.outDir && m.rootDir === fallback.rootDir);
  return (named ? [configured] : [configured, [fallback]]).filter((tier) => tier.length > 0);
}

function configuredMappings(repoRoot: string, dir: string, source: ManifestSource): OutputMapping[] {
  const mappings: OutputMapping[] = [];
  for (const name of BUILD_TSCONFIGS) {
    const { outDir, rootDir } = compilerDirs(path.join(repoRoot, dir, name), source, 0);
    const out = outDir === undefined ? null : toId(repoRoot, outDir);
    const root = rootDir === undefined ? null : toId(repoRoot, rootDir);
    if (out !== null && root !== null) mappings.push({ outDir: out, rootDir: root });
  }
  return mappings;
}

function distToSrc(dir: string): OutputMapping {
  return { outDir: joinId(dir, DIST_TO_SRC.outDir), rootDir: joinId(dir, DIST_TO_SRC.rootDir) };
}

/** `outDir`/`rootDir` as absolute paths, each resolved against the config that sets it. */
function compilerDirs(abs: string, source: ManifestSource, depth: number): CompilerDirs {
  const config = depth > MAX_EXTENDS_DEPTH ? null : readTsconfig(source, abs);
  if (!config) return {};
  const here = path.dirname(abs);
  const parent = extendedConfig(config.extends, here);
  const base = parent === null ? {} : compilerDirs(parent, source, depth + 1);
  const options = isObject(config.compilerOptions) ? config.compilerOptions : {};
  return {
    outDir: typeof options.outDir === "string" ? path.resolve(here, options.outDir) : base.outDir,
    rootDir: typeof options.rootDir === "string" ? path.resolve(here, options.rootDir) : base.rootDir,
  };
}

/** A relative `extends`; a package-name base is a shared preset, not this package's layout. */
function extendedConfig(extendsValue: unknown, here: string): string | null {
  if (typeof extendsValue !== "string" || !extendsValue.startsWith(".")) return null;
  const resolved = path.resolve(here, extendsValue);
  return resolved.endsWith(".json") ? resolved : `${resolved}.json`;
}

function readTsconfig(source: ManifestSource, abs: string): Record<string, unknown> | null {
  if (!source.fileExists(abs)) return null;
  try {
    const { config, error } = ts.parseConfigFileTextToJson(abs, source.readFile(abs)) as { config?: unknown; error?: unknown };
    return error === undefined && isObject(config) ? config : null;
  } catch {
    return null;
  }
}

export function remapOutput(target: string, mapping: OutputMapping): string[] {
  if (mapping.outDir === mapping.rootDir) return [];
  if (target === mapping.outDir) return [mapping.rootDir];
  const rest = mapping.outDir === "." ? target : target.startsWith(`${mapping.outDir}/`) ? target.slice(mapping.outDir.length + 1) : null;
  return rest === null ? [] : [joinId(mapping.rootDir, rest)];
}

export function sourceCandidates(emitted: string): string[] {
  const match = SOURCE_EXTENSIONS.find(([ext]) => emitted.endsWith(ext));
  if (!match) return [emitted];
  const stem = emitted.slice(0, -match[0].length);
  return [emitted, ...match[1].map((ext) => stem + ext)];
}

export function joinId(dir: string, rel: string): string {
  return dir === "." ? rel : `${dir}/${rel}`;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
