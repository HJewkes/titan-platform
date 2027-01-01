// Lists every mutation sidecar kill that names no test its test file runs (TP-3969). fix-proof matches kills on the
// vitest full name (describe titles, then the test title), so a bare title matches nothing. Read-only: it runs each
// sidecar's test file once with the JSON reporter and compares names; it never edits a sidecar. With --base it also
// lists each sidecar whose kills name no test the diff from that base touches, so its proof is not about the change.
// Each sidecar also goes through fix-proof's own parser, so a spec CI would refuse (a name over its length cap, too many
// mutants) fails here first (TP-4165).
//
// It also checks each mutation's `find` against its target file at head with fix-proof's own `checkMutation`, so a change
// that drifts a target out from under a sidecar fails on that PR instead of on a later unrelated one (TP-4439).
// `--finds` runs only that check and the spec parse: no test runs, so it is fast enough for every PR.
//
//   node scripts/mutation-kills-audit.mjs                            the sidecars changed, or beside a changed test file, since origin/main
//   node scripts/mutation-kills-audit.mjs --base <ref> [sidecar...]  default: the same since <ref>
//   node scripts/mutation-kills-audit.mjs --all                      every tracked *.test.mutations.json (20+ min)
//   node scripts/mutation-kills-audit.mjs <sidecar...>               only the named sidecars
//   node scripts/mutation-kills-audit.mjs --finds [sidecar...]       only the find check; default: every tracked sidecar
// "Changed" means committed: the diff is <ref>...HEAD.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkMutation, CONFIG_PATH, parseFixProofConfig, parseMutationSpec } from "../packages/fix-proof/dist/index.js";
import { changedLines, missedChange, touchedTests } from "./mutation-kills-touched.mjs";

const SUFFIX = ".mutations.json";
const DEFAULT_BASE = "origin/main";
const TEST_EXTENSIONS = ["ts", "tsx", "mjs"];

/** The one test file beside a sidecar, as fix-proof's `testFileOfSpec` pairs them; null when none or several exist. */
export function testFileOf(sidecar, exists) {
  if (!sidecar.endsWith(SUFFIX)) return null;
  const found = TEST_EXTENSIONS.map((ext) => `${sidecar.slice(0, -SUFFIX.length)}.${ext}`).filter(exists);
  return found.length === 1 ? found[0] : null;
}

function nameOf(result) {
  if (typeof result.fullName === "string") return result.fullName;
  return [...(result.ancestorTitles ?? []), result.title].join(" ");
}

/** Every test full name a vitest JSON report holds for one file, failing or not; null when the file collected none. */
export function testNamesOf(report) {
  const names = (report?.testResults ?? []).flatMap((file) => (file.assertionResults ?? []).map(nameOf));
  return names.length > 0 ? new Set(names) : null;
}

/** `{ mutation, kill }` for each kill no name matches exactly. */
export function unmatchedKills(sidecar, names) {
  return (sidecar.mutations ?? []).flatMap((mutation) =>
    (mutation.kills ?? []).filter((kill) => !names.has(kill)).map((kill) => ({ mutation: mutation.name, kill })),
  );
}

function namesOfRun(testFile) {
  const dir = mkdtempSync(join(tmpdir(), "mutation-kills-audit-"));
  try {
    const out = join(dir, "report.json");
    spawnSync("pnpm", ["exec", "vitest", "run", "--testTimeout=30000", "--reporter=json", `--outputFile=${out}`, testFile], { stdio: "ignore" });
    return existsSync(out) ? testNamesOf(JSON.parse(readFileSync(out, "utf8"))) : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Throws on any failure: empty output would read as "nothing changed" and pass the audit. */
function git(...args) {
  const run = spawnSync("git", args, { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.error?.message ?? run.stderr}`);
  return run.stdout;
}

function missedChangeOf(path, testFile, sidecar, base) {
  if (base === null) return [];
  const lines = changedLines(git("diff", "-U0", `${base}...HEAD`, "--", testFile));
  const problem = missedChange(sidecar, touchedTests(readFileSync(testFile, "utf8"), lines));
  return problem === null ? [] : [`${path}: ${problem}`];
}

/** fix-proof's refusal of a sidecar's text as one problem line, or null when fix-proof would accept it. */
export function specProblem(path, text) {
  const parsed = parseMutationSpec(text);
  return parsed.ok ? null : `${path}: ${parsed.error}`;
}

/** One line per mutation whose target is refused or whose `find` does not occur exactly once, as fix-proof would judge it. */
export function findProblems(path, text, readTarget, config) {
  const parsed = parseMutationSpec(text);
  if (!parsed.ok) return [];
  return parsed.spec.mutations.flatMap((mutation) => {
    const checked = checkMutation(mutation, readTarget(mutation.file), config, "head");
    return checked.ok ? [] : [`${path}: ${checked.error}`];
  });
}

function readTextOrNull(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

function configAtHead() {
  const parsed = parseFixProofConfig(readTextOrNull(CONFIG_PATH));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.config;
}

function jsonOrNull(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function killProblems(path, sidecar, base) {
  const testFile = testFileOf(path, existsSync);
  if (testFile === null) return [`${path}: no single test file beside it`];
  const names = namesOfRun(testFile);
  if (names === null) return [`${path}: ${testFile} collected no tests`];
  const unmatched = unmatchedKills(sidecar, names).map(({ mutation, kill }) => `${path}: mutation ${JSON.stringify(mutation)} kills ${JSON.stringify(kill)}, which names no test`);
  return [...unmatched, ...missedChangeOf(path, testFile, sidecar, base)];
}

function audit(path, base, findsOnly, config) {
  const text = readFileSync(path, "utf8");
  const finds = findProblems(path, text, readTextOrNull, config);
  const refused = specProblem(path, text);
  // The spec parse is cheap and holds fix-proof's mutation cap, so the fast mode runs it too (TP-4968).
  if (findsOnly) return [...(refused === null ? [] : [refused]), ...finds];
  const sidecar = jsonOrNull(text);
  const kills = sidecar === null ? [] : killProblems(path, sidecar, base);
  return [...(refused === null ? [] : [refused]), ...finds, ...kills];
}

function trackedSidecars() {
  return git("ls-files", "*.test.mutations.json").split("\n").filter(Boolean);
}

/** Each changed sidecar and the sidecar beside each changed test file, once, if it exists; a test file without a sidecar is not audited, as fix-proof treats it. */
export function sidecarsOfChanged(changed, exists) {
  const paths = changed.map((path) => path.replace(/\.test\.(ts|tsx|mjs)$/, `.test${SUFFIX}`));
  return [...new Set(paths)].filter((path) => path.endsWith(`.test${SUFFIX}`) && exists(path));
}

/** The sidecars the diff touches, directly or through their test file. Renames count, so a renamed file is audited under its new name. */
function changedSidecars(base) {
  return sidecarsOfChanged(git("diff", "--name-only", "--diff-filter=AMR", `${base}...HEAD`).split("\n"), existsSync);
}

/** A kills run that names no scope takes the changed sidecars, since running all of them takes 20+ min (TP-7190). `--finds` runs no test, so it still covers all. */
function scopeOf(argv) {
  const findsOnly = argv.includes("--finds");
  const all = argv.includes("--all");
  const rest = argv.filter((arg) => arg !== "--finds" && arg !== "--all");
  const at = rest.indexOf("--base");
  const args = at === -1 ? rest : rest.filter((_, index) => index !== at && index !== at + 1);
  const fallback = all || findsOnly || args.length > 0 ? null : DEFAULT_BASE;
  return { findsOnly, all, args, base: at === -1 ? fallback : rest[at + 1] };
}

function main(argv) {
  const { findsOnly, all, args, base } = scopeOf(argv);
  const config = configAtHead();
  const sidecars = args.length > 0 ? args : all || base === null ? trackedSidecars() : changedSidecars(base);
  const problems = sidecars.flatMap((path) => (existsSync(path) ? audit(path, base, findsOnly, config) : [`${path}: no sidecar beside a changed test file`]));
  for (const problem of problems) console.log(problem);
  console.log(`${sidecars.length} sidecars, ${problems.length} problems`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
