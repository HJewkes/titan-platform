import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkClosures } from "../products/factory/src/registry/closure.ts";
import { ATTESTATIONS_DIR, BUMPS_DIR, LOCK_PATH, readHeadBranch, readPrNumber, runCheck } from "./step-closure-check.mjs";

// A row may name the PR's head branch, which exists before the PR has a number (TP-6970).
const PR = 8;
const BRANCH = "agent-chat/impl-a";
const PARENT = "agent-chat/impl-parent";
const GROWN = "bbbbbbbbbbbb1111111111111111";
const lockAt = (closure) => ({ "ci-wait": { closure, schemaHash: "schema-1", bump: 0 } });
const rowBy = (owner, closure = GROWN) => ({ step: "ci-wait", closure, ...owner });
const BRANCH_FILE = `${ATTESTATIONS_DIR}/agent-chat~impl-a.json`;

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Main, and a PR branch whose commit grows ci-wait's closure and adds `files`; the repo is its own origin. */
function repoWith(files) {
  const root = mkdtempSync(join(tmpdir(), "closure-branch-"));
  roots.push(root);
  const git = (args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const commit = (added) => {
    for (const [path, value] of Object.entries(added)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), JSON.stringify(value));
    }
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "change"]);
  };
  git(["init", "-q", "-b", "main"]);
  git(["remote", "add", "origin", root]);
  commit({ [LOCK_PATH]: lockAt("aaaaaaaaaaaa0000000000000000") });
  git(["checkout", "-q", "-b", BRANCH]);
  commit({ [LOCK_PATH]: lockAt(GROWN), ...files });
  return { root, git, commit };
}

/** The check as CI runs it once the PR is open: its number and head branch come from the event, the verdict is the real one. */
function checkInCi({ root, git }) {
  const event = JSON.stringify({ pull_request: { number: PR, head: { ref: BRANCH } } });
  const env = { GITHUB_EVENT_PATH: "/event.json" };
  const readFile = (path) => readFileSync(join(root, path), "utf8");
  const listDir = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : []);
  const check = (input) => checkClosures({ ...input, computed: input.committed });
  return runCheck({ git, readFile, listDir, check, base: "main", prNumber: readPrNumber(env, () => event), headBranch: readHeadBranch(env, () => event) });
}

it("an attestation committed before the PR is opened satisfies registry:closure", () => {
  const result = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH })] }));

  expect(result.failures).toEqual([]);
  expect(result.notices).toEqual(["attest required: ci-wait@bbbbbbbbbbbb"]);
});

it("a closure growth with no attestation in the PR still fails registry:closure", () => {
  const result = checkInCi(repoWith({}));

  expect(result.failures).toEqual([`ci-wait: its import closure changed; bump its version or attest closure ${GROWN}`]);
});

it("an existing PR-number attestation still satisfies the check", () => {
  const result = checkInCi(repoWith({ [`${ATTESTATIONS_DIR}/${PR}.json`]: [rowBy({ pr: PR })] }));

  expect(result.failures).toEqual([]);
});

it("an added row naming a branch that is not the PR's own fails", () => {
  const result = checkInCi(repoWith({ [`${ATTESTATIONS_DIR}/feat~other.json`]: [rowBy({ branch: "feat/other" })] }));

  expect(result.failures).toEqual([`ci-wait@bbbbbbbbbbbb: an added attestation row names branch feat/other, not this PR #${PR}`]);
});

it("a branch row at a closure the step does not have fails, as a numbered one does", () => {
  const stale = rowBy({ branch: BRANCH }, "cccccccccccc2222222222222222");

  const result = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH }), stale] }));

  expect(result.failures).toEqual([expect.stringContaining("ci-wait@cccccccccccc: attests ci-wait unchanged at a closure it does not have")]);
});

it("a branch row in another owner's file, or naming a PR as well, fails", () => {
  const misplaced = checkInCi(repoWith({ [`${ATTESTATIONS_DIR}/${PR}.json`]: [rowBy({ branch: BRANCH })] }));
  const both = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH, pr: PR })] }));

  expect(misplaced.failures).toEqual([`${ATTESTATIONS_DIR}/${PR}.json: a row names branch ${BRANCH}; it belongs in agent-chat~impl-a.json`]);
  expect(both.failures).toEqual([`${BRANCH_FILE}: a row names both PR ${PR} and branch ${BRANCH}; keep one`]);
});

it("a bump file named for a branch fails, since bumps are summed per PR number", () => {
  const result = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH })], [`${BUMPS_DIR}/agent-chat~impl-a.json`]: [{ step: "ci-wait", branch: BRANCH }] }));

  expect(result.failures).toEqual([`${BUMPS_DIR}/agent-chat~impl-a.json: not a <pr>.json bumps file`]);
});

it("a child stacked on an open parent keeps the parent's branch rows, and fails once it edits them", () => {
  const parentFile = `${ATTESTATIONS_DIR}/agent-chat~impl-parent.json`;
  const repo = repoWith({ [parentFile]: [rowBy({ branch: PARENT })] });
  repo.git(["branch", PARENT]);

  const kept = checkInCi(repo);
  repo.commit({ [parentFile]: [rowBy({ branch: PARENT }), { ...rowBy({ branch: PARENT }), step: "merge" }] });
  const edited = checkInCi(repo);

  expect(kept.failures).toEqual([]);
  expect(kept.notices).toContain(`rows of ${PARENT} accepted: this branch is stacked on it`);
  expect(edited.failures).toContain(`merge@bbbbbbbbbbbb: an added attestation row names branch ${PARENT}, not this PR #${PR}`);
});

const GHOST = "x/ghost";
const ghostFile = `${ATTESTATIONS_DIR}/x~ghost.json`;

/** The PR's commit also pushed as a branch with no pull request of its own, whose rows no other check run judges. */
function checkWithGhost(files) {
  const repo = repoWith(files);
  repo.git(["branch", GHOST]);
  return checkInCi(repo);
}

it("rows naming a pushed branch with no PR fail at a closure the step does not have or for an unknown step", () => {
  const stale = rowBy({ branch: GHOST }, "cccccccccccc2222222222222222");
  const unknown = { ...rowBy({ branch: GHOST }), step: "no-such-step" };

  const result = checkWithGhost({ [ghostFile]: [rowBy({ branch: GHOST }), stale, unknown] });

  expect(result.failures).toEqual([
    expect.stringContaining(`branch ${GHOST}: ci-wait@cccccccccccc: attests ci-wait unchanged at a closure it does not have`),
    expect.stringContaining(`branch ${GHOST}: no-such-step@bbbbbbbbbbbb: attests no-such-step, which is not a fact step`),
  ]);
});

it("a row naming a pushed branch with no PR fails for a step whose version the branch changes", () => {
  const bumped = { "ci-wait": { ...lockAt(GROWN)["ci-wait"], bump: 1 } };

  const result = checkWithGhost({ [LOCK_PATH]: bumped, [ghostFile]: [rowBy({ branch: GHOST })] });

  expect(result.failures).toEqual([expect.stringContaining(`branch ${GHOST}: ci-wait@bbbbbbbbbbbb: attests ci-wait unchanged, but this branch changes its version`)]);
});

it("a child that moves the step again keeps its branch parent's row, after the parent and main have moved on", () => {
  const regrown = "dddddddddddd3333333333333333";
  const repo = repoWith({ [`${ATTESTATIONS_DIR}/agent-chat~impl-parent.json`]: [rowBy({ branch: PARENT })] });
  repo.git(["checkout", "-q", "-b", PARENT]);
  repo.commit({ [LOCK_PATH]: lockAt("eeeeeeeeeeee4444444444444444") });
  repo.git(["checkout", "-q", "main"]);
  repo.commit({ [LOCK_PATH]: { "ci-wait": { ...lockAt("aaaaaaaaaaaa0000000000000000")["ci-wait"], bump: 1 } } });
  repo.git(["checkout", "-q", BRANCH]);
  repo.commit({ [LOCK_PATH]: lockAt(regrown), [BRANCH_FILE]: [rowBy({ branch: BRANCH }, regrown)] });

  const parentFailures = checkInCi(repo).failures.filter((failure) => failure.includes(PARENT));

  expect(parentFailures).toEqual([]);
});

it("a file in the attestations directory named for neither a PR nor a branch with a slash fails", () => {
  const result = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH })], [`${ATTESTATIONS_DIR}/notes.json`]: [] }));

  expect(result.failures).toEqual([`${ATTESTATIONS_DIR}/notes.json: not a <pr>.json or <branch>.json attestations file`]);
});
