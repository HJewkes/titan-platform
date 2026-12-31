import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { gitIn, seedRepo, withHistory } from "../packages/test-kit/dist/git.js";
import { checkChange, closureDeltas } from "../products/factory/src/registry/closure-delta.ts";
import { ATTESTATIONS_DIR, BUMPS_DIR, LOCK_PATH, attestationFor, resolveBase, runCheck } from "./step-closure-check.mjs";

const BODY = "products/app/src/body.ts";
const MOVED_BODY = "products/app/src/moved-body.ts";
const MEMBER = "products/app/src/member.ts";
const STEPS = [{ name: "ci-wait", body: BODY }];
const PR_ENV = { GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "main" };
const lockOf = (steps) => Object.fromEntries(steps.map(({ name, body }) => [name, { body, schemaHash: "schema-1", declaredBump: 0 }]));
const lockText = (steps) => `${JSON.stringify(lockOf(steps), null, 2)}\n`;
/** member.ts with 20 lines, each replaceable by number, so two pull requests can edit it far apart. */
const member = (edits = {}) => `${Array.from({ length: 20 }, (_, i) => edits[i + 1] ?? `export const line${i + 1} = 0;`).join("\n")}\n`;

let root;
let git;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "closure-check-delta-"));
  seedRepo(root, { [LOCK_PATH]: lockText(STEPS), [BODY]: 'import "./member.js";\n', [MEMBER]: member() });
  git = gitIn(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const branch = (name, files) => withHistory(root, [{ branch: name, from: "main", files }]);
const amend = (name, files) => withHistory(root, [{ branch: name, files }]);

/** Checks out the merge ref GitHub builds for `name`; a text conflict throws, as it would block the pull request. */
function onMergeRef(name) {
  git("checkout", "-q", "--detach", "main");
  git("merge", "-q", "--no-ff", "-m", "merge ref", name);
}

/** The check a pull request's CI run makes for `name`; `prNumber` is undefined before one opens. */
function ciCheck(name, { steps = STEPS, prNumber = 5 } = {}) {
  onMergeRef(name);
  const run = (args) => git(...args);
  const check = ({ baseRef, ...facts }) => checkChange(root, baseRef, steps, { ...facts, computed: lockOf(steps) });
  const readFile = (path) => readFileSync(join(root, path), "utf8");
  const listDir = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : []);
  return runCheck({ git: run, readFile, listDir, check, base: resolveBase([], PR_ENV, run), prNumber });
}

/** What `--attest ci-wait` writes on branch `name`, as files to commit. */
function attestation(name) {
  git("checkout", "-q", name);
  const { path, content } = attestationFor("ci-wait", closureDeltas(root, "main", STEPS), []);
  return { [path]: content };
}

/** Squash-lands `name` on main, as the lander does. */
function land(name) {
  git("checkout", "-q", "main");
  git("merge", "-q", "--squash", name);
  git("commit", "-q", "-m", `land ${name}`);
}

it("two PRs that change one step's closure land in turn with no edit to the second", () => {
  branch("first", { [MEMBER]: member({ 2: "export const line2 = 1;" }) });
  amend("first", attestation("first"));
  branch("second", { [MEMBER]: member({ 15: "export const line15 = 1;" }) });
  amend("second", attestation("second"));
  const before = ciCheck("second");

  expect(ciCheck("first").failures).toEqual([]);
  land("first");

  expect(before.failures).toEqual([]);
  expect(ciCheck("second")).toEqual(before);
  land("second");
  expect(git("show", `main:${LOCK_PATH}`)).toBe(lockText(STEPS).trim());
});

it("two PRs that bump one step merge with no lock conflict", () => {
  const bump = (pr) => ({ [`${BUMPS_DIR}/${pr}.json`]: JSON.stringify([{ step: "ci-wait", pr }]) });
  branch("first", { [MEMBER]: member({ 2: "export const line2 = 1;" }), ...bump(5) });
  branch("second", { [MEMBER]: member({ 15: "export const line15 = 1;" }), ...bump(6) });

  expect(ciCheck("first", { prNumber: 5 }).failures).toEqual([]);
  land("first");

  expect(ciCheck("second", { prNumber: 6 }).failures).toEqual([]);
});

it("a moved step with no bump and no delta row fails and names the delta to attest", () => {
  branch("pr", { [MEMBER]: member({ 2: "export const line2 = 1;" }) });
  git("checkout", "-q", "pr");
  const { delta } = closureDeltas(root, "main", STEPS).moved[0];

  const result = ciCheck("pr");

  expect(result.failures).toEqual([expect.stringContaining(`attest delta ${delta} with \`pnpm registry:closure --attest ci-wait\``)]);
  expect(result.notices).toEqual([`delta ci-wait@${delta.slice(0, 12)}`]);
});

it("a delta row already on the base does not pass a reapplied change", () => {
  const change = { [MEMBER]: member({ 2: "export const line2 = 1;" }) };
  branch("pr", change);
  amend("pr", attestation("pr"));
  land("pr");
  withHistory(root, [{ files: { [MEMBER]: member() }, message: "revert the change, keep its row" }]);
  branch("reapply", change);

  expect(ciCheck("reapply").failures).toEqual([expect.stringContaining("the base already holds a row for this delta")]);
});

it("the same line added elsewhere in the file shares a landed row's delta, so it needs a bump", () => {
  const withLineAfter = (after) => ({ [MEMBER]: member({ [after]: `export const line${after} = 0;\nexport const added = 1;` }) });
  branch("pr", withLineAfter(2));
  amend("pr", attestation("pr"));
  land("pr");
  withHistory(root, [{ files: { [MEMBER]: member() }, message: "revert the change, keep its row" }]);
  branch("elsewhere", withLineAfter(15));

  expect(ciCheck("elsewhere").failures).toEqual([expect.stringContaining("bump the step's version")]);
});

it("a row for another PR's delta fails", () => {
  branch("other", { [MEMBER]: member({ 15: "export const line15 = 1;" }) });
  const others = attestation("other");
  branch("pr", { [MEMBER]: member({ 2: "export const line2 = 1;" }), ...others });

  expect(ciCheck("pr").failures).toEqual([expect.stringContaining("moves the step's import closure"), expect.stringContaining("attests a delta that is not this change's")]);
});

it("a step whose body moves to another module fails without a bump or a row", () => {
  const steps = [{ name: "ci-wait", body: MOVED_BODY }];
  withHistory(root, [{ files: { [MOVED_BODY]: 'import "./member.js";\n' } }]);
  branch("pr", { [LOCK_PATH]: lockText(steps) });

  expect(ciCheck("pr", { steps }).failures).toEqual([expect.stringContaining("moves the step's import closure")]);
});

it("an attestation committed before the PR opens passes on the first push", () => {
  branch("pr", { [MEMBER]: member({ 2: "export const line2 = 1;" }) });
  const files = attestation("pr");
  amend("pr", files);

  const [path] = Object.keys(files);
  expect(path).toMatch(new RegExp(`^${ATTESTATIONS_DIR}/ci-wait-[0-9a-f]{12}\\.json$`));
  expect(ciCheck("pr", { prNumber: undefined }).failures).toEqual([]);
  expect(ciCheck("pr", { prNumber: 41 }).failures).toEqual([]);
});
