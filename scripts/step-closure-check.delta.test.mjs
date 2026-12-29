import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { gitIn, seedRepo, withHistory } from "../packages/test-kit/dist/git.js";
import { deltaNotices } from "../products/factory/src/registry/closure-delta.ts";
import { LOCK_PATH, resolveBase, runCheck } from "./step-closure-check.mjs";

const BODY = "products/app/src/body.ts";
const MEMBER = "products/app/src/member.ts";
const STEPS = [{ name: "ci-wait", body: BODY }];
const LOCK = JSON.stringify({ "ci-wait": { closure: "closure-1", schemaHash: "schema-1", bump: 0 } });
const PR_ENV = { GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "main" };

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "closure-check-delta-"));
  seedRepo(root, { [LOCK_PATH]: LOCK, [BODY]: 'import "./member.js";\n', [MEMBER]: "export const member = 1;\n" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The check over the merge ref GitHub builds for `pr`; `failures` stands in for today's verdict. */
function runOnMergeRef(failures = []) {
  const git = gitIn(root);
  git("checkout", "-q", "--detach", "main");
  git("merge", "-q", "--no-ff", "-m", "merge ref", "pr");
  const run = (args) => git(...args);
  const check = ({ base, baseRef }) => ({ failures, notices: deltaNotices(root, baseRef, STEPS, base) });
  const readFile = (path) => readFileSync(join(root, path), "utf8");
  return runCheck({ git: run, readFile, listDir: () => [], check, base: resolveBase([], PR_ENV, run), prNumber: 5 });
}

it("a pull request run prints one delta per moved step, the same after main moves the closure", () => {
  withHistory(root, [{ branch: "pr", from: "main", files: { [MEMBER]: "export const member = 2;\n" } }]);
  const before = runOnMergeRef();
  withHistory(root, [{ files: { [BODY]: 'import "./member.js";\nexport const body = 1;\n' } }]);

  expect(before).toEqual({ failures: [], notices: [expect.stringMatching(/^delta ci-wait@[0-9a-f]{12}$/)] });
  expect(runOnMergeRef()).toEqual(before);
});

it("a delta neither fails a passing check nor clears a failing one", () => {
  withHistory(root, [{ branch: "pr", from: "main", files: { [MEMBER]: "export const member = 2;\n" } }]);

  expect(runOnMergeRef().failures).toEqual([]);
  expect(runOnMergeRef(["ci-wait: its import closure changed"]).failures).toEqual(["ci-wait: its import closure changed"]);
});
