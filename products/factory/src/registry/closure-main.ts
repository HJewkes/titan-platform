import { readFileSync } from "node:fs";
import { deltaNotices } from "./closure-delta.js";
import { checkClosures, computeLock } from "./closure.js";
import { isFactEntry } from "./entry.js";
import { factoryRegistry } from "./steps/index.js";

/**
 * What scripts/step-closure-check.mjs runs, built by tsup so the script needs no TypeScript loader. `--print` writes
 * the computed lock; otherwise stdin carries `{ base, baseRef, committed, attestations }` and stdout gets the check's
 * result, with each moved step's delta among its notices.
 */
const [root = process.cwd(), mode] = process.argv.slice(2);
const computed = computeLock(root, factoryRegistry);

function check() {
  const { baseRef, ...input } = JSON.parse(readFileSync(0, "utf8"));
  const result = checkClosures({ ...input, computed });
  return { ...result, notices: [...result.notices, ...deltaNotices(root, baseRef, factoryRegistry.entries.filter(isFactEntry), input.base)] };
}

process.stdout.write(`${JSON.stringify(mode === "--print" ? computed : check(), null, 2)}\n`);
