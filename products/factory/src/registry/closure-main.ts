import { readFileSync } from "node:fs";
import { checkChange, closureDeltas } from "./closure-delta.js";
import { computeLock } from "./closure.js";
import { isFactEntry } from "./entry.js";
import { declaredEntries } from "./steps/index.js";

/**
 * What scripts/step-closure-check.mjs runs, built by tsup so the script needs no TypeScript loader. `--print` writes
 * the computed lock. The other two read `{ baseRef, base, ... }` from stdin: `--moved` answers each moved step's delta,
 * and no mode answers the check's verdict.
 */
const [root = process.cwd(), mode] = process.argv.slice(2);
const steps = declaredEntries.filter(isFactEntry);
const readInput = () => JSON.parse(readFileSync(0, "utf8"));

function answer(): unknown {
  const computed = computeLock(declaredEntries);
  if (mode === "--print") return computed;
  const { baseRef, ...facts } = readInput();
  return mode === "--moved" ? closureDeltas(root, baseRef, steps, facts.base) : checkChange(root, baseRef, steps, { ...facts, computed });
}

process.stdout.write(`${JSON.stringify(answer(), null, 2)}\n`);
