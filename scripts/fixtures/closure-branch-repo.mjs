import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";
import { checkClosures } from "../../products/factory/src/registry/closure.ts";
import { ATTESTATIONS_DIR, LOCK_PATH, readHeadBranch, readPrNumber, runCheck } from "../step-closure-check.mjs";

export const PR = 8;
export const BRANCH = "agent-chat/impl-a";
export const PARENT = "agent-chat/impl-parent";
export const GROWN = "bbbbbbbbbbbb1111111111111111";
export const lockAt = (closure) => ({ "ci-wait": { closure, schemaHash: "schema-1", bump: 0 } });
export const rowBy = (owner, closure = GROWN) => ({ step: "ci-wait", closure, ...owner });
export const BRANCH_FILE = `${ATTESTATIONS_DIR}/agent-chat~impl-a.json`;

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Main, and a PR branch whose commit grows ci-wait's closure and adds `files`; the repo is its own origin. */
export function repoWith(files) {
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
export function checkInCi({ root, git }) {
  const event = JSON.stringify({ pull_request: { number: PR, head: { ref: BRANCH } } });
  const env = { GITHUB_EVENT_PATH: "/event.json" };
  const readFile = (path) => readFileSync(join(root, path), "utf8");
  const listDir = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : []);
  const check = (input) => checkClosures({ ...input, computed: input.committed });
  return runCheck({ git, readFile, listDir, check, base: "main", prNumber: readPrNumber(env, () => event), headBranch: readHeadBranch(env, () => event) });
}
