#!/usr/bin/env node
// Pre-push gate on changed files: the CI failures TP-1587 traced to a missing changeset, an oversized file or a type
// error each cost a full CI round trip. Pure planning functions up top; main() at the bottom is the only part that
// touches git, the filesystem or child processes.
// Usage: node scripts/verify-changed.mjs [--verbose] [base]   (base: VERIFY_CHANGED_BASE, then argv, then origin/main)
// Prints one line per step and the log of each failing step; --verbose streams every step's log.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUSY_EXIT_CODE } from "./dag-check-lock.mjs";
import { COLD_DEFERRED_EXIT_CODE, DEFER_COLD_ENV } from "./dag-check-seed.mjs";
import { workGraphSeed } from "./dead-code-check.mjs";
import { LINT_TYPES_INPUTS } from "./lint-types.mjs";
import { TYPED_BASELINE } from "./lint-units.mjs";
import { flakeTargets, loadFlakeClasses, repeatGuard } from "./flake-repeat.mjs";
import { readWorkspace, testScope } from "./test-scope.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BASE = "origin/main";
const LOC_RULE_ID = "max-file-loc";
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
// The roots scripts/dag-check-self.mjs indexes; files elsewhere never reach the CI rule.
const GRAPH_ROOT = /^(?:packages|products|apps)\//;
const CODE_GRAPH_ENTRY = join(ROOT, "packages/code-graph/dist/index.js");
const VITEST_TIMEOUT_SECONDS = 600;
// timeout(1) exits 124 when it kills the command.
const TIMEOUT_EXIT_STATUS = 124;
const VITEST_HEAP_MB = 4096;
const TYPE_INPUT = /(?:^|\/)tsconfig[^/]*\.json$/;
const ROOT_SCRIPTS = "scripts/";
const LOC_LABEL = "max-file-loc";

// The languages code-graph's indexer walks (LANGUAGES in its indexer.ts); which extensions `typescript` covers is
// code-parser's call (.mjs and .cjs joined in TP-4161), so nothing here lists them.
const INDEXED_LANGUAGES = ["typescript", "python"];

/**
 * The CI rule's scope, built from the code that decides it: code-graph's ingest filter, its exclude-pattern
 * matcher and its role classifier. Returns a predicate over repo-relative paths.
 */
export function locScope(graph, rule, roleOf) {
  const excluders = graph.compilePatterns(rule.exclude);
  return (path) =>
    GRAPH_ROOT.test(path) &&
    graph.shouldIncludeFile(path, INDEXED_LANGUAGES) &&
    !graph.matchesAny(path, excluders) &&
    !rule.excludeRoles.has(roleOf(path));
}

/** Non-blank line count, the same measure the code-graph `loc` metric uses. */
export function countLoc(content) {
  return content.split("\n").filter((line) => line.trim() !== "").length;
}

/** Threshold, excludes and exempt roles come from the CI rule itself so the two cannot drift. */
export function locRuleFrom(checkConfig) {
  const rule = checkConfig.rules.find((r) => r.id === LOC_RULE_ID);
  if (!rule) throw new Error(`${LOC_RULE_ID} not found in .codewatch/check.json`);
  return { max: rule.max, exclude: rule.exclude ?? [], excludeRoles: new Set(rule.excludeRoles ?? []) };
}

/**
 * The role CI's indexer gives a file, from code-graph's own classifier. Configured role globs would need
 * code-graph's unexported matcher, so a repo that adds .codewatch/roles.json fails here instead of drifting.
 */
export function roleClassifier(graph, root) {
  if (Object.keys(graph.loadRoleGlobs(root)).length > 0) {
    throw new Error(".codewatch/roles.json globs are not applied by verify:changed; teach it roleGlobMatcher first");
  }
  const generated = graph.loadGeneratedPatterns(root);
  return (path) => graph.classifyRole(path, { isGenerated: graph.isGeneratedFile(path, generated) });
}

/** Files over the cap; `readContent` maps a path to its content, or null when the file is gone. */
export function locViolations(changed, rule, readContent, inScope) {
  return changed
    .filter(inScope)
    .flatMap((path) => {
      const content = readContent(path);
      const loc = content === null ? 0 : countLoc(content);
      return loc > rule.max ? [{ path, loc, max: rule.max }] : [];
    });
}

// A test that loads a built file imports none of its sources, so `vitest related` cannot reach it from them (TP-7237).
const BUILT_OUTPUT_TESTS = [
  { prefix: "products/titan/src/sessions/panel/page/", test: "products/titan/src/sessions/panel/page/panel-bundle.test.ts" },
];

export function relatedTestArgs(changed) {
  const sources = changed.filter((path) => SOURCE_EXT.test(path));
  const built = BUILT_OUTPUT_TESTS.filter(({ prefix }) => changed.some((path) => path.startsWith(prefix))).map(({ test }) => test);
  const files = [...new Set([...sources, ...built])];
  return files.length === 0 ? null : ["related", "--run", "--passWithNoTests", ...files];
}

/**
 * Which members lint:types covers, from CI's own test-scope graph so a change reaches the packages that read its
 * types through dist. Inside a member only type inputs count; a path outside every member goes to testScope as is,
 * so one it does not know asks for a full run.
 */
function lintTypesScope(changed, workspace) {
  if (changed.some((path) => LINT_TYPES_INPUTS.includes(path))) return { mode: "full" };
  const inMember = (path) => workspace.some((member) => path.startsWith(member.dir));
  const inputs = changed.filter((path) => !inMember(path) || SOURCE_EXT.test(path) || TYPE_INPUT.test(path));
  const scope = inputs.length === 0 ? { mode: "none" } : testScope(inputs, workspace);
  if (scope.mode === "full") return { mode: "full" };
  // A package's own baseline changes only that package's verdict, so it never reaches the dependents.
  const baselines = workspace.filter((member) => changed.includes(`${member.dir}${TYPED_BASELINE}`)).map((member) => member.dir);
  const reached = (scope.dirs ?? []).filter((dir) => dir !== ROOT_SCRIPTS);
  const dirs = [...new Set([...reached, ...baselines])].map((dir) => dir.replace(/\/$/, "")).sort();
  return dirs.length === 0 ? { mode: "none" } : { mode: "scoped", dirs };
}

function lintTypesCommand(changed, workspace) {
  const scope = lintTypesScope(changed, workspace);
  if (scope.mode === "none") return null;
  const only = scope.mode === "scoped" ? [`--only=${scope.dirs.join(",")}`] : [];
  return { label: "lint:types", cmd: "node", args: ["scripts/lint-types.mjs", ...only], scope: scope.mode === "scoped" ? scope.dirs.join(",") : "all" };
}

// `vitest related` on a root config file reruns everything, which cannot fit the local cap; CI owns that run.
const DEFERRED_LABEL = "vitest related: full suite selected, deferred to CI";

function vitestCommand(changed, workspace, hasTimeout, spool) {
  const related = relatedTestArgs(changed);
  if (!related) return null;
  // Only the files handed to vitest can make it rerun everything; a lockfile or workflow change does not.
  if (testScope(related.slice(related.indexOf("--passWithNoTests") + 1), workspace).mode === "full") return { label: DEFERRED_LABEL, deferred: true };
  const vitest = ["pnpm", "exec", "vitest", ...related];
  // macOS ships without coreutils timeout; an unbounded run beats skipping the tests.
  const [cmd, ...args] = hasTimeout ? ["timeout", String(VITEST_TIMEOUT_SECONDS), ...vitest] : vitest;
  const label = hasTimeout ? "vitest related" : "vitest related (no timeout command, unbounded)";
  // Each pre-push run leaves a timing record in the spool, so the corpus sees local runs too (TP-4465).
  const timing = { TITAN_TEST_TIMING_SPOOL: spool, TITAN_TEST_TIMING_RUNNER: "verify-changed" };
  return { label, cmd, args, env: { NODE_OPTIONS: `--max-old-space-size=${VITEST_HEAP_MB}`, ...timing } };
}

/**
 * Tests that read the source tree off disk: no import reaches a brand-new file, so `vitest related` never selects them
 * for it (TP-7074). verify-changed-tree-scan.test.mjs fails on a tree-walking test that is neither here nor excluded there.
 */
export const TREE_SCAN_TESTS = [
  "products/factory/src/eligibility/shadow/fence.test.ts",
  "products/factory/src/eligibility/sheets/import.test.ts",
  "products/factory/src/event-log/agreement.test.ts",
  "products/factory/src/event-log/no-consumer.test.ts",
  "products/factory/src/github-api/no-consumer.test.ts",
  "products/factory/src/github-sources/importers.test.ts",
  "products/factory/src/head-guard/classify-isolation.test.ts",
  "products/factory/src/head-guard/no-consumer.test.ts",
  "products/factory/src/import-scc.test.ts",
  "products/factory/src/ingress/structure.test.ts",
  "products/factory/src/markers/command.test.ts",
  "products/factory/src/merge-log.test.ts",
  "products/factory/src/needs-caller-boundary.test.ts",
  "products/factory/src/no-sync-agent-chat.test.ts",
  "products/factory/src/owner-identity-seams.test.ts",
  "products/factory/src/recipe-files.test.ts",
  "products/factory/src/shepherd/g10-hold-closure.test.ts",
  "products/factory/src/shepherd/g10-low-tier-closure.test.ts",
  "products/factory/src/shepherd/gate-resolve-sites.test.ts",
  "products/factory/src/shepherd/hold-table-coverage.test.ts",
  "products/factory/src/shepherd/hold-writer-sites.test.ts",
  "products/factory/src/shepherd/visual-delta.test.ts",
  "products/factory/src/test-support/a17/structure.test.ts",
  "products/factory/src/test-support/shared-graph-hooks.test.ts",
  "scripts/fix-proof-runtime.test.mjs",
  "scripts/lint-units.test.mjs",
  "scripts/structure.test.mjs",
  "scripts/sunset-manifest.test.mjs",
  "scripts/verify-changed-tree-scan.test.mjs",
  "scripts/vitest-config.test.mjs",
];
const TREE_SCAN_ROOT = "products/factory/src/";

/** The guard step, or null unless a file was added or renamed under the scanned root. */
function treeScanStep(added, hasTimeout) {
  if (!added.some((path) => path.startsWith(TREE_SCAN_ROOT))) return null;
  const vitest = ["pnpm", "exec", "vitest", "run", ...TREE_SCAN_TESTS];
  const [cmd, ...args] = hasTimeout ? ["timeout", String(VITEST_TIMEOUT_SECONDS), ...vitest] : vitest;
  return { label: "tree-scan guards", cmd, args, env: { NODE_OPTIONS: `--max-old-space-size=${VITEST_HEAP_MB}` } };
}

const FLAKE_CLASSES_PATH = join(ROOT, "scripts/flake-classes.json");
const FLAKE_LABEL = "flake repeat";
const NO_FLAKE_CLASSES = { repeats: 1, classes: [] };

/** The repeat-guard step, or null when no changed file is in a flake class (TP-4657). */
function flakeRepeatStep(changed, flakeClasses, hasTimeout) {
  const targets = flakeTargets(changed, flakeClasses.classes);
  if (targets.length === 0) return null;
  const vitest = ["pnpm", "exec", "vitest", "run"];
  const [cmd, ...prefix] = hasTimeout ? ["timeout", String(VITEST_TIMEOUT_SECONDS), ...vitest] : vitest;
  const label = `${FLAKE_LABEL}: ${flakeClasses.repeats} runs of ${targets.map((t) => `${t.path} [${t.classId}]`).join(", ")}`;
  return { label, flake: true, cmd, prefix, targets, repeats: flakeClasses.repeats, env: { NODE_OPTIONS: `--max-old-space-size=${VITEST_HEAP_MB}` } };
}

/**
 * The graph-root members a change touches. A non-entry module's importers sit in its own package, since other
 * packages import through the manifest entries, so indexing just these members judges their exports as CI does.
 */
function deadCheckDirs(changed, workspace) {
  const touched = workspace.filter((member) => GRAPH_ROOT.test(member.dir) && changed.some((path) => path.startsWith(member.dir)));
  return touched.map((member) => member.dir.replace(/\/$/, "")).sort();
}

// products/active-work's 525 indexed files take about 55 s; the largest products take minutes, so CI owns them.
const DEAD_CHECK_MAX_FILES = 600;
// A local push should not sit behind other worktrees' dag-check runs for the lock's 8-minute default; CI runs it.
const DEAD_CHECK_LOCK_WAIT_MS = "30000";
const DEAD_CHECK_LABEL = "dead:check";
const INDEXED_EXT = /\.(?:[cm]?[jt]sx?|py)$/;

function deadCheckCommand(changed, workspace, base, indexedFiles, seedExists) {
  const dirs = deadCheckDirs(changed, workspace);
  if (dirs.length === 0) return null;
  // A seeded run re-parses only changed files, so the budget guards cold indexes only.
  const files = indexedFiles(dirs);
  const seeded = seedExists();
  if (files > DEAD_CHECK_MAX_FILES && !seeded) {
    return { label: `dead:check: ${files} files in ${dirs.join(", ")} exceed the ${DEAD_CHECK_MAX_FILES}-file local budget, deferred to CI`, deferred: true };
  }
  return { label: DEAD_CHECK_LABEL, cmd: "node", args: ["scripts/dead-code-check.mjs", `--paths=${dirs.join(",")}`], env: { BASE_REF: base, DAG_CHECK_LOCK_WAIT_MS: process.env.DAG_CHECK_LOCK_WAIT_MS || DEAD_CHECK_LOCK_WAIT_MS, ...(files > DEAD_CHECK_MAX_FILES ? { [DEFER_COLD_ENV]: "1" } : {}) } };
}

const pnpmRun = (script) => ({ label: script, cmd: "pnpm", args: ["run", script] });
// A failing turbo run replays every cached task's log; errors-only leaves the failed ones.
const TURBO_ERRORS_ONLY = "--output-logs=errors-only";

// errors-only keeps other worktrees' cache replays out of the output, so a real failure is not truncated away.
const buildStep = () => ({ label: "build", cmd: "pnpm", args: ["run", "build", TURBO_ERRORS_ONLY], captureOutput: true });

const TURBO_FAILED_TASK = /^(?:\s*(\S+#\S+?):\s+(?:ERROR\s+)?command .* exited \(\d+\)|\s*Failed:\s+(\S+#\S+))\s*$/;

/** The `<package>#<task>` names turbo reports as failed, in first-seen order and without repeats. */
export function failedTurboTasks(output) {
  const names = [];
  for (const line of output.split("\n")) {
    const match = TURBO_FAILED_TASK.exec(line);
    const name = match && (match[1] ?? match[2]);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Every ci.yml `run:` step, matched by job and by its command (a string matches the whole command or its leading
 * words). A `label` names the planCommands step that mirrors it; any other disposition says why there is none.
 * verify-changed-coverage.test.mjs fails on a step no row matches and on a labelled row the plan never runs.
 */
export const CI_COVERAGE = [
  { job: ["validate", "dag-check", "perf", "test-shard"], run: "pnpm install --frozen-lockfile", disposition: "setup", reason: "the checkout is installed already" },
  { job: "validate", run: "pnpm env:doctor", disposition: "local", label: "env:doctor" },
  { job: ["validate", "dag-check", "perf", "test-shard"], run: "pnpm build", disposition: "local", label: "build" },
  { job: "validate", run: "pnpm egress:scan range", disposition: "covered-by", reason: "the pre-push hook that prepare installs scans the pushed range" },
  { job: "validate", run: "pnpm merge:lint", disposition: "local", label: "merge:lint" },
  { job: "validate", run: "pnpm migration:drift", disposition: "local", label: "migration:drift" },
  { job: "validate", run: "pnpm sidecar:finds", disposition: "local", label: "sidecar:finds" },
  { job: "validate", run: "pnpm sidecar:kills", disposition: "local", label: "sidecar:kills" },
  { job: "validate", run: "pnpm typecheck", disposition: "local", label: "typecheck" },
  { job: "validate", run: "pnpm lint", disposition: "local", label: "lint" },
  { job: ["validate", "test-shard"], run: /apt-get install|dpkg -i|ImageVersion|playwright-core/, disposition: "setup", reason: "test-runner tooling, not a check" },
  { job: "validate", run: "pnpm test:scope", disposition: "local-subset", label: "vitest related", reason: "the full reverse closure can pass the 600 s cap; CI stays the authority" },
  { job: "validate", run: /^test "\$SHARDS" = success/, disposition: "ci-only", reason: "reads the test-shard jobs' result, which only CI has" },
  { job: "test-shard", run: /^pnpm test:scope --(plan$|run --shard=)/, disposition: "ci-only", reason: "main's full suite, or a pull request's scope past SHARD_ABOVE_FILES, in shards; locally the scoped vitest related row stands in" },
  { job: "validate", run: "pnpm capabilities:check", disposition: "local", label: "capabilities:check" },
  { job: "validate", run: "pnpm metrics:check", disposition: "local", label: "metrics:check" },
  { job: "validate", run: /sunset-manifest\.mjs check/, disposition: "ci-only", reason: "clones agent-chat over the network and only warns" },
  { job: "validate", run: "pnpm docs:build", disposition: "local", label: "docs:build" },
  { job: "validate", run: "pnpm changeset status", disposition: "local", label: "changeset status" },
  { job: "validate", run: "pnpm index-version:check", disposition: "local", label: "index-version:check" },
  { job: "validate", run: "pnpm registry:closure", disposition: "local", label: "registry:closure" },
  { job: "dag-check", run: /INDEX_VERSION|codewatch-summary\.mjs/, disposition: "setup", reason: "cache key and report summary, not a check" },
  { job: "dag-check", run: /^pnpm dag:check:graph /, disposition: "separate-gate", reason: "pnpm dag:check, about 200 s seeded, runs beside verify:changed" },
  { job: "dag-check", run: /^pnpm dead:check /, disposition: "local-scoped", label: "dead:check", reason: "indexes only the touched packages from the machine seed, and defers past a 600-file budget to CI when no seed exists" },
  { job: "dag-check", run: "pnpm lint:types", disposition: "local-scoped", label: "lint:types", reason: "scoped by lintTypesScope over CI's test-scope graph" },
  { job: "perf", run: "pnpm vitest run --project perf", disposition: "ci-only", reason: "timing budgets need a runner with no other test load, so a local run would not be the authority" },
  { job: "hub-compose", run: /[\s\S]/, disposition: "ci-only", reason: "needs Docker; CI already scopes the job by path" },
];

/**
 * The CI_COVERAGE steps in ci.yml order, each argv for spawnSync with optional env. The cheap checks run on every
 * change: a trigger list that misses an input fails silently, and only CI catches it. LOC runs in-process after the
 * build, which produces the code-graph dist it reads.
 */
export function planCommands({ base, changed, added = [], workspace, hasTimeout, spool, flakeClasses = NO_FLAKE_CLASSES, indexedFiles = () => 0, seedExists = () => false }) {
  if (changed.length === 0) return [];
  return [
    pnpmRun("env:doctor"),
    buildStep(),
    { label: LOC_LABEL, inProcess: true },
    pnpmRun("merge:lint"),
    pnpmRun("migration:drift"),
    pnpmRun("sidecar:finds"),
    { label: "sidecar:kills", cmd: "pnpm", args: ["run", "sidecar:kills", "--base", base] },
    { ...pnpmRun("typecheck"), quietArgs: [TURBO_ERRORS_ONLY] },
    pnpmRun("lint"),
    vitestCommand(changed, workspace, hasTimeout, spool),
    treeScanStep(added, hasTimeout),
    flakeRepeatStep(changed, flakeClasses, hasTimeout),
    pnpmRun("capabilities:check"),
    pnpmRun("metrics:check"),
    pnpmRun("docs:build"),
    { label: "changeset status", cmd: "pnpm", args: ["exec", "changeset", "status", `--since=${base}`] },
    { ...pnpmRun("index-version:check"), env: { BASE_REF: base } },
    { ...pnpmRun("registry:closure"), env: { CLOSURE_BASE: base } },
    deadCheckCommand(changed, workspace, base, indexedFiles, seedExists),
    lintTypesCommand(changed, workspace),
  ].filter(Boolean);
}

/** What main prints last and exits with, given the failed steps' messages. */
export function runVerdict(failures) {
  return failures.length > 0 ? { summary: failureSummary(failures), exitCode: 1 } : { summary: null, exitCode: 0 };
}

const gitLines = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);

function changedFiles(base) {
  const files = new Set([
    ...gitLines(["diff", "--name-only", "--diff-filter=d", `${base}...HEAD`]),
    ...gitLines(["diff", "--cached", "--name-only", "--diff-filter=d"]),
    ...gitLines(["ls-files", "--other", "--modified", "--exclude-standard"]),
  ]);
  return [...files].filter((path) => existsSync(join(ROOT, path)));
}

/** Paths the change set adds or renames to, committed, staged or untracked. */
export function addedFiles(base, lines = gitLines) {
  return [...new Set([
    ...lines(["diff", "--name-only", "--diff-filter=AR", `${base}...HEAD`]),
    ...lines(["diff", "--cached", "--name-only", "--diff-filter=AR"]),
    ...lines(["ls-files", "--other", "--exclude-standard"]),
  ])];
}

function timingSpool() {
  const home = process.env.TITAN_TEST_TIMING_HOME || join(homedir(), ".local/share/titan-test-timing");
  return process.env.TITAN_TEST_TIMING_SPOOL || join(home, "spool");
}

// The files under `dirs` the indexer would read, tracked or not.
const indexedFiles = (dirs) =>
  gitLines(["ls-files", "--cached", "--other", "--exclude-standard", "--", ...dirs]).filter((path) => INDEXED_EXT.test(path)).length;

const seedExists = () => workGraphSeed({ argv: [], env: process.env, exists: existsSync }) !== null;

const hasTimeout = () => spawnSync("timeout", ["--version"], { stdio: "ignore" }).error === undefined;

async function overLoc(changed) {
  if (!existsSync(CODE_GRAPH_ENTRY)) throw new Error(`${CODE_GRAPH_ENTRY} not found; run pnpm build first`);
  const graph = await import(CODE_GRAPH_ENTRY);
  const rule = locRuleFrom(JSON.parse(readFileSync(join(ROOT, ".codewatch/check.json"), "utf8")));
  const inScope = locScope(graph, rule, roleClassifier(graph, ROOT));
  return locViolations(changed, rule, (path) => readFileSync(join(ROOT, path), "utf8"), inScope);
}

// A broken build leaves no code-graph dist; report that as this step's failure and keep running the rest.
async function locResult(changed) {
  try {
    const over = await overLoc(changed);
    const output = over.map((v) => `verify:changed: ${v.path} has ${v.loc} lines, max ${v.max}\n`).join("");
    return { status: over.length === 0 ? 0 : 1, output };
  } catch (err) {
    return { status: 1, output: `verify:changed: ${err.message}\n` };
  }
}

/** How a finished step is reported: a kill by the vitest cap is a timeout, never a test failure. */
export function describeOutcome(step, status, signal = null, output = "") {
  if (status === 0) return { ok: true };
  if (status === BUSY_EXIT_CODE && step.label === DEAD_CHECK_LABEL) return { ok: true, note: `${DEAD_CHECK_LABEL} deferred to CI: dag-check lock busy` };
  if (status === COLD_DEFERRED_EXIT_CODE && step.label === DEAD_CHECK_LABEL) return { ok: true, note: `${DEAD_CHECK_LABEL} deferred to CI: seed unusable, cold index over the file budget; run pnpm dag:check to rebuild the seed` };
  if (status === TIMEOUT_EXIT_STATUS && step.cmd === "timeout") {
    return { ok: false, message: `${step.label} timed out after ${VITEST_TIMEOUT_SECONDS} s (no test failed; CI is the authority)` };
  }
  // A signal-killed child has a null status, so the signal is the only thing that says why it stopped.
  const how = signal ? `killed by ${signal}` : `exit status ${status}`;
  const scope = step.scope ? `, scope ${step.scope}` : "";
  const failedTasks = step.captureOutput ? failedTurboTasks(output) : [];
  if (failedTasks.length > 0) return { ok: false, message: `${step.label} failed (${how}): ${failedTasks.join(", ")}`, failedTasks };
  return { ok: false, message: `${step.label} failed (${how}${scope})` };
}

/** The last line of a failing run: later steps' output buries earlier failures, so name them all again. */
export function failureSummary(messages) {
  return `verify:changed: ${messages.length} step${messages.length === 1 ? "" : "s"} failed: ${messages.join("; ")}`;
}

/** Both streams share one file, so a log of any size reads back whole and in the order it was written. */
function spawnLogged(cmd, args, env) {
  const dir = mkdtempSync(join(tmpdir(), "verify-changed-"));
  const log = join(dir, "step.log");
  const fd = openSync(log, "w");
  try {
    const { status, signal } = spawnSync(cmd, args, { cwd: ROOT, stdio: ["inherit", fd, fd], env: { ...process.env, ...env } });
    return { status, signal, output: readFileSync(log, "utf8") };
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}

// Piped so the caller can read the log, then echoed so a --verbose run reads as usual.
function spawnEchoed(cmd, args, env) {
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...env },
  });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  return { status: result.status, signal: result.signal, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function runFlakeStep(step, verbose) {
  const logs = [];
  const run = (files) => {
    const args = [...step.prefix, ...files];
    const result = verbose ? spawnEchoed(step.cmd, args, step.env) : spawnLogged(step.cmd, args, step.env);
    logs.push(result.output);
    return { status: result.status, output: result.output };
  };
  const verdict = repeatGuard({ targets: step.targets, repeats: step.repeats, run });
  return { ok: verdict.ok, status: verdict.ok ? 0 : 1, output: logs.join(""), message: `${FLAKE_LABEL} failed on ${verdict.message}` };
}

function runCommandStep(step, verbose) {
  const { cmd, env } = step;
  const args = verbose ? step.args : [...step.args, ...(step.quietArgs ?? [])];
  let result;
  if (!verbose) result = spawnLogged(cmd, args, env);
  else if (step.captureOutput) result = spawnEchoed(cmd, args, env);
  else result = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } });
  return { ...result, ...describeOutcome(step, result.status, result.signal, result.output ?? "") };
}

async function runStep(step, changed, verbose) {
  if (step.flake) return runFlakeStep(step, verbose);
  if (!step.inProcess) return runCommandStep(step, verbose);
  const result = await locResult(changed);
  if (verbose) process.stderr.write(result.output);
  return { ...result, ok: result.status === 0, message: `${step.label} failed` };
}

function stepLine(step, result, seconds) {
  const exit = result.signal ? `killed by ${result.signal}` : `exit ${result.status}`;
  return `verify:changed: ${step.label} (${exit}, ${seconds.toFixed(1)} s)`;
}

/** Runs one step and prints what it leaves on the terminal; returns its failure message, or null. */
async function reportStep(step, changed, verbose) {
  if (verbose) console.log(`verify:changed: ${step.label}`);
  if (step.deferred) {
    if (!verbose) console.log(`verify:changed: ${step.label} (not run)`);
    return null;
  }
  const started = performance.now();
  const result = await runStep(step, changed, verbose);
  if (!verbose) {
    console.log(stepLine(step, result, (performance.now() - started) / 1000));
    if (!result.ok) process.stdout.write(result.output.replace(/([^\n])$/, "$1\n"));
  }
  for (const task of result.failedTasks ?? []) console.error(`verify:changed: failed task ${task}`);
  if (result.note) console.log(`verify:changed: ${result.note}`);
  if (result.ok) return null;
  console.error(`verify:changed: ${result.message}`);
  return result.message;
}

export async function runPlan(plan, { changed, verbose = false }) {
  const failures = [];
  for (const step of plan) {
    const failure = await reportStep(step, changed, verbose);
    if (failure !== null) failures.push(failure);
  }
  const verdict = runVerdict(failures);
  if (verdict.summary) console.error(verdict.summary);
  process.exitCode = verdict.exitCode;
}

export function parseArgs(argv, env) {
  const positional = argv.filter((arg) => arg !== "--verbose");
  return { base: env.VERIFY_CHANGED_BASE || positional[0] || DEFAULT_BASE, verbose: positional.length < argv.length };
}

async function main() {
  const { base, verbose } = parseArgs(process.argv.slice(2), process.env);
  const changed = changedFiles(base);
  const plan = planCommands({ base, changed, added: addedFiles(base), workspace: readWorkspace(ROOT), hasTimeout: hasTimeout(), spool: timingSpool(), flakeClasses: loadFlakeClasses(FLAKE_CLASSES_PATH), indexedFiles, seedExists });
  if (plan.length === 0) console.log(`verify:changed: nothing changed against ${base}`);
  await runPlan(plan, { changed, verbose });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`error: ${err.message}`);
    process.exitCode = 1;
  });
}
