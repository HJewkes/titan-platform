#!/usr/bin/env node
// `pnpm registry:closure`: a factory fact step whose import closure changed against the base must change its schema
// hash or bump, or carry an attestation for the new closure (TP-3106 S6). `--write` refreshes the committed lock.
// The closure walk is TypeScript, so this runs the factory's built products/factory/dist/registry/closure-main.js: build first.
// On a pull request, an attestation row the base lacks must name that PR, so one PR cannot attest for another (TP-3110 S5),
// or a parent PR the branch is stacked on, so a child never deletes or copies its parent's file (TP-4840).
// Rows live one file per PR, attestations/<pr>.json, so two PRs adding rows never conflict (TP-4745); a row's pr names its file.
// A PR not yet opened has no number, so its rows may name its head branch instead: attestations/<branch>.json, each "/"
// written "~", which no git ref may hold (TP-6970). The branch must be the PR's own, exactly as a number must.
// Version bumps are rows too, bumps/<pr>.json of { step, pr }, summed into the step's bump by the registry, so two PRs
// bumping one step both count when either lands (TP-5705). Bump rows are append-only and an added one must name this PR.
// Each run also prints `delta <step>@<12 hex>` for every step the change moves: an id of the change itself, which main
// moving the same closure leaves alone. It is a notice only; nothing is decided with it yet (TP-5732).
// Usage: node scripts/step-closure-check.mjs [--write] [base]   (base: argv, CLOSURE_BASE, origin/$GITHUB_BASE_REF on a PR, then origin/main)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const LOCK_PATH = "products/factory/src/registry/closure.lock.json";
export const ATTESTATIONS_DIR = "products/factory/src/registry/attestations";
export const BUMPS_DIR = "products/factory/src/registry/bumps";
/** The one file every PR appended to before TP-4745; read only at a base that predates the directory, refused in the tree. */
export const LEGACY_ATTESTATIONS_PATH = "products/factory/src/registry/attestations.json";
const PR_FILE = /^([1-9][0-9]*)\.json$/;
/** A branch file's name always holds a "~", so it is never a PR number and a stray file is still refused. */
const BRANCH_FILE = /^([A-Za-z0-9._-]+(?:~[A-Za-z0-9._-]+)+)\.json$/;
const CLOSURE_MAIN = join(ROOT, "products/factory/dist/registry/closure-main.js");
const DEFAULT_BASE = "origin/main";

/** The base's committed lock, or undefined when the base has none yet. A base ref that does not exist throws. */
function readBaseLock(git, base) {
  git(["rev-parse", "--verify", `${base}^{commit}`]);
  try {
    return JSON.parse(git(["show", `${base}:${LOCK_PATH}`]));
  } catch {
    return undefined;
  }
}

/** What a row says wrote it: its head branch, a string, or its PR number. Every row past `rowsOfFiles` names exactly one. */
const ownerOf = (row) => row.branch ?? row.pr;
const isOwnRow = (row, prNumber, headBranch) => ownerOf(row) !== undefined && [prNumber, headBranch].includes(ownerOf(row));
const ownerName = (owner) => (typeof owner === "string" ? `branch ${owner}` : `PR ${owner}`);
const ownerFile = (owner) => `${String(owner).replaceAll("/", "~")}.json`;

/** The owner a file's name stands for; undefined for a name no PR writes. Bump rows are summed per PR number, so only attestations may name a branch. */
function ownerOfFile(name, dir) {
  const pr = PR_FILE.exec(name)?.[1];
  if (pr) return Number(pr);
  return dir === ATTESTATIONS_DIR ? BRANCH_FILE.exec(name)?.[1].replaceAll("~", "/") : undefined;
}

/**
 * Why a row names no single owner of the right type, or undefined when it does. A branch spelled in `pr`, say, would be
 * accepted as one owner and judged as another, so such a row is refused before anything reads its owner.
 */
function ownerFault(row) {
  const { pr, branch } = row ?? {};
  if (pr !== undefined && branch !== undefined) return `a row names both PR ${pr} and branch ${branch}; keep one`;
  const typed = branch === undefined ? Number.isInteger(pr) && pr > 0 : typeof branch === "string" && branch !== "";
  return typed ? undefined : "a row must name its owner as a positive integer pr or a branch name";
}

const FILE_SHAPES = { [ATTESTATIONS_DIR]: "<pr>.json or <branch>.json", [BUMPS_DIR]: "<pr>.json" };

/** The rows of each named file in `dir` that name one owner, with a failure for each other row, a name no PR file could have, or a row naming another owner. */
function rowsOfFiles(names, read, dir = ATTESTATIONS_DIR) {
  const rows = [];
  const failures = [];
  for (const name of names) {
    const owner = ownerOfFile(name, dir);
    if (owner === undefined) failures.push(`${dir}/${name}: not a ${FILE_SHAPES[dir]} ${dir.split("/").at(-1)} file`);
    if (owner === undefined) continue;
    const written = JSON.parse(read(`${dir}/${name}`));
    failures.push(...written.map(ownerFault).filter(Boolean).map((fault) => `${dir}/${name}: ${fault}`));
    const fileRows = written.filter((row) => !ownerFault(row));
    rows.push(...fileRows);
    failures.push(...fileRows.filter((row) => ownerOf(row) !== owner).map((row) => `${dir}/${name}: a row names ${ownerName(ownerOf(row))}; it belongs in ${ownerFile(ownerOf(row))}`));
  }
  return { rows, failures };
}

/** The rows of the base's PR files in `dir`, undefined when it has none; throws when the base cannot be read. */
function readBaseRows(git, base, dir) {
  const names = git(["ls-tree", "--name-only", base, `${dir}/`]).split("\n").filter(Boolean).map((path) => path.slice(dir.length + 1));
  return names.length > 0 ? rowsOfFiles(names, (path) => git(["show", `${base}:${path}`]), dir).rows : undefined;
}

/** The base's attestation rows: its PR files, else its legacy file, else none. */
export function readBaseAttestations(git, base) {
  try {
    return readBaseRows(git, base, ATTESTATIONS_DIR) ?? JSON.parse(git(["show", `${base}:${LEGACY_ATTESTATIONS_PATH}`]));
  } catch {
    return [];
  }
}

/** The base's bump rows; an unreadable base has none, so every tree row is judged as added. */
function readBaseBumps(git, base) {
  try {
    return readBaseRows(git, base, BUMPS_DIR) ?? [];
  } catch {
    return [];
  }
}

/** The working tree's rows from its PR files; a legacy file left in the tree fails, as a PR appending to it conflicts again. */
export function readTreeAttestations(listDir, readFile) {
  const { rows, failures } = rowsOfFiles(listDir(ATTESTATIONS_DIR), readFile);
  const legacy = listDir(dirname(LEGACY_ATTESTATIONS_PATH)).includes("attestations.json");
  return { rows, failures: legacy ? [`${LEGACY_ATTESTATIONS_PATH} is retired; move its rows to ${ATTESTATIONS_DIR}/<pr>.json`, ...failures] : failures };
}

const readPullRequest = (env, readFile) => (env.GITHUB_EVENT_PATH ? JSON.parse(readFile(env.GITHUB_EVENT_PATH)).pull_request : undefined);

/** The pull request number from the Actions event payload; undefined off a pull request. */
export const readPrNumber = (env, readFile) => readPullRequest(env, readFile)?.number;

/** The pull request's head branch from the same payload. */
export const readHeadBranch = (env, readFile) => readPullRequest(env, readFile)?.head?.ref;

const sameRow = (a, b) => a.step === b.step && a.closure === b.closure && a.pr === b.pr && a.branch === b.branch;

/**
 * The newest commit of `owner` this branch holds, when `owner` is a parent it is stacked on, else undefined: the commit
 * in base..HEAD that last wrote the owner's file is in the owner's own head, fetched from GitHub's refs/pull/<pr>/head or the
 * named branch. Resolved from git, not the PR body, so it is the same on every run; a commit of this branch's own that
 * writes the file, or a fetch that fails, judges it foreign. Once the parent has merged main, a main commit is a merge base
 * too, so the commit returned must contain the one that last wrote the file, which main does not hold.
 */
function stackedParentCommit(git, base, owner, dir = ATTESTATIONS_DIR) {
  const source = typeof owner === "string" ? `heads/${owner}` : `pull/${owner}/head`;
  const parentHead = `refs/closure-parent/${source}`;
  try {
    git(["fetch", "--quiet", "--no-tags", "origin", `+refs/${source}:${parentHead}`]);
    const writer = git(["log", "-1", "--topo-order", "--format=%H", `${base}..HEAD`, "--", `${dir}/${ownerFile(owner)}`]).trim();
    if (!writer) return undefined;
    const held = git(["merge-base", "--all", "HEAD", parentHead]).split("\n").filter(Boolean);
    return held.find((commit) => git(["rev-list", "--max-count=1", writer, `^${commit}`]) === "");
  } catch {
    return undefined;
  }
}

/** Rows the working tree adds over the base: each must name this PR, by number or head branch, or a stacked parent's. Skipped when there is no PR. */
export function judgeAddedRows(baseRows, rows, prNumber, isParent = () => false, headBranch = undefined) {
  const added = rows.filter((row) => !baseRows.some((old) => sameRow(old, row)));
  const label = (row) => `${row.step}@${String(row.closure).slice(0, 12)}`;
  const notices = added.map((row) => `attest required: ${label(row)}`);
  if (prNumber === undefined) return { failures: [], notices };
  const foreign = added.filter((row) => !isOwnRow(row, prNumber, headBranch));
  const parents = new Set([...new Set(foreign.map(ownerOf))].filter((owner) => isParent(owner)));
  const failures = foreign.filter((row) => !parents.has(ownerOf(row))).map((row) => `${label(row)}: an added attestation row names ${ownerName(ownerOf(row))}, not this PR #${prNumber}`);
  const parentName = (owner) => (typeof owner === "string" ? owner : `#${owner}`);
  return { failures, notices: [...notices, ...[...parents].map((owner) => `rows of ${parentName(owner)} accepted: this branch is stacked on it`)] };
}

/**
 * A row claims its step's behaviour is unchanged at the row's closure. An added row whose closure is not the step's
 * closure in the committed lock attests a closure the step does not have, so it would land vouching for nothing; one for
 * a step whose version or schema hash this branch changes contradicts the change it ships beside (TP-6480). A numbered
 * parent's rows are judged on that pull request; a branch parent's are judged by `judgeBranchParentRows`.
 */
function judgeAttestedClosures(baseLock = {}, committed, addedRows) {
  return addedRows.flatMap((row) => {
    const label = `${row.step}@${String(row.closure).slice(0, 12)}`;
    const head = committed[row.step];
    if (!head) return [`${label}: attests ${row.step}, which is not a fact step of ${LOCK_PATH}`];
    if (head.closure !== row.closure) return [`${label}: attests ${row.step} unchanged at a closure it does not have; its closure is ${head.closure}, so attest that or drop the row`];
    const before = baseLock[row.step];
    if (before && (before.schemaHash !== head.schemaHash || before.bump !== head.bump)) return [`${label}: attests ${row.step} unchanged, but this branch changes its version; drop the row`];
    return [];
  });
}

/**
 * A pushed branch proves no pull request that would judge its rows, so they are judged here (TP-6970): against the lock at
 * `commit`, the parent as this branch holds it, not this branch's own, since a child may move a step its parent attested.
 */
function judgeBranchParentRows(git, base, { branch, commit }, addedRows) {
  const commitBase = git(["merge-base", base, commit]).trim();
  const rows = addedRows.filter((row) => ownerOf(row) === branch);
  const failures = judgeAttestedClosures(readBaseLock(git, commitBase), readBaseLock(git, commit) ?? {}, rows);
  return failures.map((failure) => `branch ${branch} at ${commit.slice(0, 12)}: ${failure}`);
}

const sameBump = (a, b) => a.step === b.step && a.pr === b.pr;

/**
 * A base bump row gone from the tree would lower the sum and pass as a version change, so rows are append-only; a row
 * must name a fact step of the lock; an added row must name this PR or a stacked parent's, as attestations must.
 */
function judgeBumps({ baseRows, rows, steps, prNumber, isParent = () => false }) {
  const removed = baseRows.filter((old) => !rows.some((row) => sameBump(row, old))).map((old) => `${old.step}: the bump row of PR ${old.pr} was removed; bump rows are append-only`);
  const unknown = rows.filter((row) => !steps.includes(row.step)).map((row) => `${BUMPS_DIR}/${row.pr}.json: ${row.step} is not a fact step`);
  const added = rows.filter((row) => !baseRows.some((old) => sameBump(old, row)));
  const foreign = prNumber === undefined ? [] : added.filter((row) => row.pr !== prNumber && !isParent(row.pr));
  return [...removed, ...unknown, ...foreign.map((row) => `${row.step}: an added bump row names PR ${row.pr}, not this PR #${prNumber}`)];
}

/** Base from git, the committed lock, attestation and bump files from the working tree; `check` computes and judges. */
export function runCheck({ git, readFile, listDir, check, base, prNumber, headBranch }) {
  const tree = readTreeAttestations(listDir, readFile);
  const committed = JSON.parse(readFile(LOCK_PATH));
  const baseLock = readBaseLock(git, base);
  const result = check({ base: baseLock, baseRef: base, committed, attestations: tree.rows });
  const baseAttestations = readBaseAttestations(git, base);
  const branchParents = [];
  const isParent = (owner) => {
    const commit = stackedParentCommit(git, base, owner);
    if (commit && typeof owner === "string") branchParents.push({ branch: owner, commit });
    return commit !== undefined;
  };
  const added = judgeAddedRows(baseAttestations, tree.rows, prNumber, isParent, headBranch);
  const addedRows = tree.rows.filter((row) => !baseAttestations.some((old) => sameRow(old, row)));
  const ownRows = addedRows.filter((row) => prNumber === undefined || isOwnRow(row, prNumber, headBranch));
  const attested = [...judgeAttestedClosures(baseLock, committed, ownRows), ...branchParents.flatMap((parent) => judgeBranchParentRows(git, base, parent, addedRows))];
  const bumps = rowsOfFiles(listDir(BUMPS_DIR), readFile, BUMPS_DIR);
  const isBumpParent = (pr) => stackedParentCommit(git, base, pr, BUMPS_DIR) !== undefined;
  const bumpFailures = judgeBumps({ baseRows: readBaseBumps(git, base), rows: bumps.rows, steps: Object.keys(committed), prNumber, isParent: isBumpParent });
  const failures = [...result.failures, ...tree.failures, ...added.failures, ...attested, ...bumps.failures, ...bumpFailures];
  return { ...result, failures, notices: [...result.notices, ...added.notices] };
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

function main(argv = process.argv.slice(2), env = process.env) {
  if (argv.includes("--write")) {
    writeFileSync(join(ROOT, LOCK_PATH), closureMain(["--print"]));
    return;
  }
  const git = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const readFile = (path) => readFileSync(join(ROOT, path), "utf8");
  const listDir = (path) => (existsSync(join(ROOT, path)) ? readdirSync(join(ROOT, path)) : []);
  const check = (input) => JSON.parse(closureMain([], JSON.stringify(input)));
  const readEvent = (path) => readFileSync(path, "utf8");
  const pullRequest = { prNumber: readPrNumber(env, readEvent), headBranch: readHeadBranch(env, readEvent) };
  const { failures, notices } = runCheck({ git, readFile, listDir, check, base: resolveBase(argv, env, git), ...pullRequest });
  for (const notice of notices) console.log(`registry:closure: ${notice}`);
  for (const failure of failures) console.error(`registry:closure: ${failure}`);
  if (failures.length > 0) process.exitCode = 1;
  else console.log("registry:closure: every fact step's closure is versioned or attested");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
