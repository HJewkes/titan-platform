/**
 * Where the built dashboard lives, for `mountStaticApp` to serve under `/ui`.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `tsup` bundles the daemon flat into `dist/`, so the built dashboard is a sibling.
 * Run from `src/server/`, it is at `<package>/dist/dashboard`; `src/dashboard` is
 * the React source and must never be a candidate.
 */
function dashboardDirCandidates(): [string, string] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return [path.resolve(here, 'dashboard'), path.resolve(here, '..', '..', 'dist', 'dashboard')];
}

/**
 * The first candidate that exists. With none built yet, the bundled location:
 * the mount answers 503 there until the build lands, with no daemon restart.
 */
export function dashboardRoot(): string {
  const candidates = dashboardDirCandidates();
  return candidates.find((dir) => existsSync(dir)) ?? candidates[0];
}
