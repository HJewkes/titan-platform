import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appDirs, type PathOptions } from "@titan-design/app-paths";

// One level below the package both as source (src/paths.ts) and bundled (dist/bin.js), so ".." is the package.
export const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));

export const CORPUS_DIR_ENV = "PERCEPTION_CORPUS_DIR";

/** Where clip blobs live: `$PERCEPTION_CORPUS_DIR` when set, else `<per-user cache>/perception/corpus`. */
export function corpusRoot(opts: PathOptions = {}): string {
  const override = (opts.env ?? process.env)[CORPUS_DIR_ENV];
  if (override) return override;
  return join(appDirs("perception", opts).cache, "corpus");
}

export const PRIVATE_DIR_ENV = "PERCEPTION_PRIVATE_DIR";

/** Where room audio lives, never inside a repository: `$PERCEPTION_PRIVATE_DIR` when set, else `<per-user data>/perception/private`. */
export function privateRoot(opts: PathOptions = {}): string {
  const override = (opts.env ?? process.env)[PRIVATE_DIR_ENV];
  if (override) return override;
  return join(appDirs("perception", opts).data, "private");
}

export const defaultSpecDir = (): string => join(PACKAGE_DIR, "corpus", "spec");
export const defaultManifestPath = (): string => join(PACKAGE_DIR, "corpus", "manifest.json");
