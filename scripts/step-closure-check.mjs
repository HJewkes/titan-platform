#!/usr/bin/env node
// `pnpm registry:closure`: a factory fact step whose import closure this change edits must change its schema hash or
// bump, or carry an attestation for exactly this change's edit, its delta (TP-3106 S6, TP-5732). Main moving the same
// closure changes neither the delta nor the lock, so it asks nothing of an open pull request.
// `--write` refreshes the committed lock. `--attest <step>` writes the row for this change's delta; commit the change first.
// The closure walk is TypeScript, so this runs the factory's built products/factory/dist/registry/closure-main.js: build first.
// A delta row lives in attestations/<step>-<first 12 hex>.json and names no PR, so it can be committed before one opens. Only
// a row the base lacks counts. attestations/<pr>.json and <branch>.json, each "/" written "~", hold the closure rows from before
// lock v2: they stay, and none may be added.
// Version bumps are rows too, bumps/<pr>.json of { step, pr }, counted on top of the lock's declared bump, so two PRs
// bumping one step both count when either lands (TP-5705). They are append-only, and an added one must name this PR or a
// parent PR the branch is stacked on (TP-4840).
// Usage: node scripts/step-closure-check.mjs [--write | --attest <step>] [base]   (base: argv, CLOSURE_BASE, origin/$GITHUB_BASE_REF on a PR, then origin/main)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const LOCK_PATH = "products/factory/src/registry/closure.lock.json";
export const ATTESTATIONS_DIR = "products/factory/src/registry/attestations";
export const BUMPS_DIR = "products/factory/src/registry/bumps";
const REGISTRY_DIR = dirname(LOCK_PATH);
/** The one file every PR appended to before TP-4745; read only at a base that predates the directory, refused in the tree. */
export const LEGACY_ATTESTATIONS_PATH = "products/factory/src/registry/attestations.json";
const PR_FILE = /^([1-9][0-9]*)\.json$/;
/** A branch file's name always holds a "~", so it is never a PR number or a delta file (TP-6970). */
const BRANCH_FILE = /^([A-Za-z0-9._-]+(?:~[A-Za-z0-9._-]+)+)\.json$/;
const DELTA_FILE = /^([a-z0-9-]+)-([0-9a-f]{12})\.json$/;
const DELTA = /^[0-9a-f]{64}$/;
const CLOSURE_MAIN = join(ROOT, "products/factory/dist/registry/closure-main.js");
const DEFAULT_BASE = "origin/main";

const filesUnder = (git, ref, path) => git(["ls-tree", "--name-only", ref, path]).split("\n").filter(Boolean);

/** The base's committed lock, or undefined when the base has none yet. A base or lock that cannot be read throws. */
function readBaseLock(git, base) {
  git(["rev-parse", "--verify", `${base}^{commit}`]);
  return filesUnder(git, base, LOCK_PATH).length > 0 ? JSON.parse(git(["show", `${base}:${LOCK_PATH}`])) : undefined;
}

/** What a closure or bump row says wrote it: its head branch, a string, or its PR number. */
const ownerOf = (row) => row.branch ?? row.pr;
const ownerName = (owner) => (typeof owner === "string" ? `branch ${owner}` : `PR ${owner}`);
const ownerFile = (owner) => `${String(owner).replaceAll("/", "~")}.json`;

/** The rows of a file named for `owner`, with a failure for each row naming another owner or both kinds. */
function ownerFileRows(name, read, dir, owner) {
  const rows = JSON.parse(read(`${dir}/${name}`));
  const isOwn = (row) => (typeof owner === "string" ? row.branch === owner && row.pr === undefined : row.pr === owner && row.branch === undefined);
  return { rows, failures: rows.filter((row) => !isOwn(row)).map((row) => `${dir}/${name}: a row names ${ownerName(ownerOf(row))}; it belongs in ${ownerFile(ownerOf(row))}`) };
}

/** The one row of a `<step>-<delta12>.json`; any other content fails and holds no row, as Shepherd reads the same shape strictly. */
function deltaFileRows(name, read) {
  const path = `${ATTESTATIONS_DIR}/${name}`;
  const [, step, delta12] = DELTA_FILE.exec(name);
  const rows = JSON.parse(read(path));
  const [row] = Array.isArray(rows) && rows.length === 1 ? rows : [];
  const named = row?.step === step && DELTA.test(row.delta) && row.delta.startsWith(delta12) && Object.keys(row).length === 2;
  return named ? { rows, failures: [] } : { rows: [], failures: [`${path}: must hold one { step, delta } row whose step and delta its name gives`] };
}

function joined(reads) {
  return { rows: reads.flatMap(({ rows }) => rows), failures: reads.flatMap(({ failures }) => failures) };
}

const bumpRowsOf = (names, read) =>
  joined(names.map((name) => (PR_FILE.test(name) ? ownerFileRows(name, read, BUMPS_DIR, Number(PR_FILE.exec(name)[1])) : { rows: [], failures: [`${BUMPS_DIR}/${name}: not a <pr>.json bumps file`] })));

const attestationRowsOf = (names, read) =>
  joined(
    names.map((name) => {
      const branch = BRANCH_FILE.exec(name)?.[1].replaceAll("~", "/");
      if (branch) return ownerFileRows(name, read, ATTESTATIONS_DIR, branch);
      if (PR_FILE.test(name)) return ownerFileRows(name, read, ATTESTATIONS_DIR, Number(PR_FILE.exec(name)[1]));
      if (DELTA_FILE.test(name)) return deltaFileRows(name, read);
      return { rows: [], failures: [`${ATTESTATIONS_DIR}/${name}: not a <step>-<delta12>.json or <pr>.json attestations file`] };
    }),
  );

/** The base's files in `dir` through `rowsOf`; an unreadable base throws, since a row missed here would count as added. */
function readBaseRows(git, base, dir, rowsOf) {
  const names = filesUnder(git, base, `${dir}/`).map((path) => path.slice(dir.length + 1));
  return names.length > 0 ? rowsOf(names, (path) => git(["show", `${base}:${path}`])).rows : undefined;
}

/** The base's attestation rows: its row files, else its legacy file, else none. */
export function readBaseAttestations(git, base) {
  const rows = readBaseRows(git, base, ATTESTATIONS_DIR, attestationRowsOf);
  if (rows) return rows;
  return filesUnder(git, base, LEGACY_ATTESTATIONS_PATH).length > 0 ? JSON.parse(git(["show", `${base}:${LEGACY_ATTESTATIONS_PATH}`])) : [];
}

/** The working tree's attestation rows; a legacy file left in the tree fails, as a PR appending to it conflicts again. */
export function readTreeAttestations(listDir, readFile) {
  const { rows, failures } = attestationRowsOf(listDir(ATTESTATIONS_DIR), readFile);
  const legacy = listDir(REGISTRY_DIR).includes("attestations.json");
  return { rows, failures: legacy ? [`${LEGACY_ATTESTATIONS_PATH} is retired; move its rows to ${ATTESTATIONS_DIR}/<pr>.json`, ...failures] : failures };
}

/** The pull request number from the Actions event payload; undefined off a pull request. */
export function readPrNumber(env, readFile) {
  if (!env.GITHUB_EVENT_PATH) return undefined;
  return JSON.parse(readFile(env.GITHUB_EVENT_PATH)).pull_request?.number;
}

/**
 * Whether PR `pr` is a parent this branch is stacked on: the commit in base..HEAD that last wrote its bump file is in
 * that PR's own head, fetched from GitHub's refs/pull/<pr>/head. Resolved from git, not the PR body, so it is the same
 * on every run; a commit of this branch's own that writes the file, or a fetch that fails, judges it foreign.
 */
function isStackedParent(git, base, pr) {
  const parentHead = `refs/closure-parent/${pr}`;
  try {
    git(["fetch", "--quiet", "--no-tags", "origin", `+refs/pull/${pr}/head:${parentHead}`]);
    const writer = git(["log", "-1", "--topo-order", "--format=%H", `${base}..HEAD`, "--", `${BUMPS_DIR}/${pr}.json`]).trim();
    if (!writer) return false;
    git(["merge-base", "--is-ancestor", writer, parentHead]);
    return true;
  } catch {
    return false;
  }
}

const rowKey = ({ step, delta, closure, pr, branch }) => JSON.stringify([step, delta, closure, pr, branch]);
const isDeltaRow = (row) => "delta" in row && !("pr" in row) && !("branch" in row);

/** The attestation rows the tree adds over the base. Only a delta row can vouch for a change; an added closure row fails. */
export function judgeAddedRows(baseRows, rows) {
  const landed = new Set(baseRows.map(rowKey));
  const added = rows.filter((row) => !landed.has(rowKey(row)));
  const failures = added.filter((row) => !isDeltaRow(row)).map((row) => `${row.step}: ${ATTESTATIONS_DIR}/${ownerFile(ownerOf(row))} adds a closure row, a form that no longer counts; delete it and run \`pnpm registry:closure --attest ${row.step}\``);
  const deltas = added.filter(isDeltaRow);
  return { deltas, failures, notices: deltas.map((row) => `attest required: ${row.step}@${row.delta.slice(0, 12)}`) };
}

const sameBump = (a, b) => a.step === b.step && a.pr === b.pr;

/**
 * A base bump row gone from the tree would lower the sum and pass as a version change, so rows are append-only; a row
 * must name a fact step of the lock; an added row must name this PR or a stacked parent's.
 */
function judgeBumps({ baseRows, rows, steps, prNumber, isParent = () => false }) {
  const removed = baseRows.filter((old) => !rows.some((row) => sameBump(row, old))).map((old) => `${old.step}: the bump row of PR ${old.pr} was removed; bump rows are append-only`);
  const unknown = rows.filter((row) => !steps.includes(row.step)).map((row) => `${BUMPS_DIR}/${row.pr}.json: ${row.step} is not a fact step`);
  const added = rows.filter((row) => !baseRows.some((old) => sameBump(old, row)));
  const foreign = prNumber === undefined ? [] : added.filter((row) => row.pr !== prNumber && !isParent(row.pr));
  return [...removed, ...unknown, ...foreign.map((row) => `${row.step}: an added bump row names PR ${row.pr}, not this PR #${prNumber}`)];
}

/** Base from git, the committed lock, attestation and bump files from the working tree; `check` computes the deltas and judges. */
export function runCheck({ git, readFile, listDir, check, base, prNumber }) {
  const committed = JSON.parse(readFile(LOCK_PATH));
  const baseLock = readBaseLock(git, base);
  const tree = readTreeAttestations(listDir, readFile);
  const landed = readBaseAttestations(git, base);
  const added = judgeAddedRows(landed, tree.rows);
  const bumps = bumpRowsOf(listDir(BUMPS_DIR), readFile);
  const baseBumps = readBaseRows(git, base, BUMPS_DIR, bumpRowsOf) ?? [];
  const bumpFailures = judgeBumps({ baseRows: baseBumps, rows: bumps.rows, steps: Object.keys(committed), prNumber, isParent: (pr) => isStackedParent(git, base, pr) });
  const result = check({ baseRef: base, base: baseLock, committed, added: added.deltas, landed: landed.filter((row) => "delta" in row), bumps: { base: baseBumps, head: bumps.rows } });
  const failures = [...result.failures, ...tree.failures, ...added.failures, ...bumps.failures, ...bumpFailures];
  return { failures, notices: [...result.notices, ...added.notices] };
}

/** The attestation file for `step` at this change's delta, or why there is none to write; `read` is what `--moved` answers. */
export function attestationFor(step, read, landed) {
  if (read.failures.length > 0) return { failures: read.failures };
  const move = read.moved.find((moved) => moved.step === step);
  if (!move) return { failures: [`no committed change moves ${step}; moved steps: ${read.moved.map((moved) => moved.step).join(", ") || "none"}`] };
  if (landed.some((row) => row.step === step && row.delta === move.delta)) return { failures: [`the base already holds a row for ${step} at this delta, which never passes a later change; bump the step's version`] };
  return { failures: [], path: `${ATTESTATIONS_DIR}/${step}-${move.delta.slice(0, 12)}.json`, content: `${JSON.stringify([{ step, delta: move.delta }], null, 2)}\n` };
}

/** Whether HEAD is a merge commit with two parents, as GitHub builds refs/pull/<n>/merge; decided from git's structure alone. */
function isPullRequestMergeCommit(git, env) {
  if (env.GITHUB_EVENT_NAME !== "pull_request") return false;
  try {
    return git(["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ").length === 3;
  } catch {
    return false;
  }
}

/**
 * argv, then CLOSURE_BASE, then the first parent of a pull request's merge commit (the base GitHub built it on, which a
 * later move of the base branch cannot change), then the pull request's base branch (so a stacked PR is judged against
 * its parent), then origin/main.
 */
export function resolveBase(argv, env, git = () => "") {
  const prBase = env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : undefined;
  const mergeBase = isPullRequestMergeCommit(git, env) ? "HEAD^1" : undefined;
  return argv[0] || env.CLOSURE_BASE || mergeBase || prBase || DEFAULT_BASE;
}

function closureMain(args, input) {
  if (!existsSync(CLOSURE_MAIN)) throw new Error(`${CLOSURE_MAIN} is missing; run pnpm build first`);
  return execFileSync(process.execPath, [CLOSURE_MAIN, ROOT, ...args], { encoding: "utf8", input });
}

const gitAtRoot = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function report(failures, notices, passed) {
  for (const notice of notices) console.log(`registry:closure: ${notice}`);
  for (const failure of failures) console.error(`registry:closure: ${failure}`);
  if (failures.length > 0) process.exitCode = 1;
  else console.log(`registry:closure: ${passed}`);
}

function writeAttestation(step, base) {
  // The delta reads commits while the closure walk reads files, so an uncommitted edit would attest the wrong change.
  if (gitAtRoot(["status", "--porcelain", "--untracked-files=no"]) !== "") return report(["commit your changes first; a delta is read from commits"], [], "");
  const read = JSON.parse(closureMain(["--moved"], JSON.stringify({ baseRef: base, base: readBaseLock(gitAtRoot, base) })));
  const file = attestationFor(step, read, readBaseAttestations(gitAtRoot, base));
  if (file.path) writeFileSync(join(ROOT, file.path), file.content);
  report(file.failures, read.notices, `wrote ${file.path}; commit it`);
}

function main(argv = process.argv.slice(2), env = process.env) {
  if (argv[0] === "--write") return writeFileSync(join(ROOT, LOCK_PATH), closureMain(["--print"]));
  if (argv[0] === "--attest" && !argv[1]) throw new Error("--attest needs a step name");
  if (argv[0] === "--attest") return writeAttestation(argv[1], resolveBase(argv.slice(2), env, gitAtRoot));
  const readFile = (path) => readFileSync(join(ROOT, path), "utf8");
  const listDir = (path) => (existsSync(join(ROOT, path)) ? readdirSync(join(ROOT, path)) : []);
  const check = (input) => JSON.parse(closureMain([], JSON.stringify(input)));
  const prNumber = readPrNumber(env, (path) => readFileSync(path, "utf8"));
  const { failures, notices } = runCheck({ git: gitAtRoot, readFile, listDir, check, base: resolveBase(argv, env, gitAtRoot), prNumber });
  report(failures, notices, "every fact step this change moves is versioned or attested");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
