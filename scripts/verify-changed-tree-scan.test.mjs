import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { addedFiles, planCommands, TREE_SCAN_TESTS } from "./verify-changed.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = "products/factory/src/no-sync-agent-chat.test.ts";
const ADDED = "products/factory/src/x.ts";
const WORKSPACE = [{ dir: "products/factory/", name: "factory", deps: [] }];
const guardStep = (added, extra = {}) =>
  planCommands({ base: "b", changed: [ADDED], added, workspace: WORKSPACE, hasTimeout: true, ...extra }).find((step) => step.label === "tree-scan guards");

describe("verify:changed tree-scan guards", () => {
  it("selects no-sync-agent-chat for a change set that only adds a factory source file", () => {
    const step = guardStep([ADDED]);

    expect(step.args).toEqual(expect.arrayContaining(["vitest", "run", GUARD]));
  });

  it("selects every listed guard", () => {
    expect(guardStep([ADDED]).args).toEqual(expect.arrayContaining([...TREE_SCAN_TESTS]));
  });

  it("selects the guards without a timeout command", () => {
    const step = guardStep([ADDED], { hasTimeout: false });

    expect([step.cmd, ...step.args]).toEqual(["pnpm", "exec", "vitest", "run", ...TREE_SCAN_TESTS]);
  });

  it("adds no step when nothing is added or renamed under the factory source", () => {
    expect(guardStep([])).toBeUndefined();
    expect(guardStep(["products/factory/README.md", "packages/a/src/x.ts"])).toBeUndefined();
  });

  it("lists only test files that exist", () => {
    expect(TREE_SCAN_TESTS.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
  });
});

// A test walks a tree when it calls one of these, or imports one of the helpers that walks the source tree for it.
const WALK_CALL = /\b(?:readdirSync|readdir|opendirSync|opendir|globSync)\b|\bls-files\b/;
const WALKING_HELPERS = [
  "products/factory/src/shepherd/g10-hold-closure.test-helpers",
  "products/factory/src/shepherd/g10-low-tier-closure.test-helpers",
  "products/factory/src/shepherd/gate-resolve-repo.test-helpers",
  "products/factory/src/test-support/import-graph",
  "scripts/structure-rules",
  "scripts/sunset-manifest",
];
/** Factory test helpers that read directories, none of them in the source tree. */
const SCRATCH_HELPERS = ["products/factory/src/eligibility/shadow/tick.test-helpers"];

const SCRATCH = "reads only directories the test or the code under test made in a temp dir";
const EXCLUDED = {
  "products/factory/src/blocker/command.test.ts": SCRATCH,
  "products/factory/src/cli-shepherd-task-key-report.test.ts": SCRATCH,
  "products/factory/src/deploy-cli-link.test.ts": SCRATCH,
  "products/factory/src/eligibility/shadow/compare.test.ts": SCRATCH,
  "products/factory/src/markers/gc.test.ts": SCRATCH,
  "products/factory/src/markers/marker-drop.test.ts": SCRATCH,
  "products/factory/src/markers/marker-store.test.ts": SCRATCH,
  "products/factory/src/owner-gates/audit-command.test.ts": SCRATCH,
  "products/factory/src/owner-gates/audit-write.test.ts": SCRATCH,
  "products/factory/src/owner-gates/command.test.ts": SCRATCH,
  "products/factory/src/owner-ops/config-set.test.ts": SCRATCH,
  "products/factory/src/planner/watch.test.ts": SCRATCH,
  "products/factory/src/serve-restart-resume.test.ts": SCRATCH,
  "products/factory/src/shepherd/pr-visual-round.test.ts": SCRATCH,
  "products/factory/src/shepherd/visual-week-visuals.test.ts": SCRATCH,
  "products/factory/src/workflows/chore-prune.test.ts": SCRATCH,
  "products/factory/src/workflows/post-merge-chore.test.ts": SCRATCH,
  "products/factory/src/shepherd/reviewer-reader.test.ts": "ls-files is only a command string it classifies",
  "products/factory/src/required-checks-policy-file.test.ts": "reads .github/workflows, not the source tree",
  "scripts/active-work-pack.test.mjs": SCRATCH,
  "scripts/aw-reinstall.test.mjs": SCRATCH,
  "scripts/closure-lock-merge.test.mjs": SCRATCH,
  "scripts/dag-check-lock.test.mjs": SCRATCH,
  "scripts/dag-check-seed.test.mjs": SCRATCH,
  "scripts/dag-check-self.test.mjs": SCRATCH,
  "scripts/new-package-cleanup.repo.test.mjs": SCRATCH,
  "scripts/step-closure-check.stack.test.mjs": SCRATCH,
  "scripts/test-footprint-watch.test.mjs": "its readdir is an injected fake",
  "scripts/test-timing.test.mjs": SCRATCH,
  "scripts/vitest-tmpdir.test.mjs": SCRATCH,
  "scripts/eslint-recommended.test.mjs": "reads only its own fixture directory",
  "scripts/dead-check-seed.test.mjs": "lists scripts/ only to copy it into a fixture repo",
};

const filesLike = (pattern) => globSync(pattern, { cwd: ROOT }).map((path) => path.split("\\").join("/"));
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const importedModules = (path) =>
  [...read(path).matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)].map(([, specifier]) => posix.join(posix.dirname(path), specifier).replace(/\.(?:m?js|ts)$/, ""));
const walks = (path) => WALK_CALL.test(read(path)) || importedModules(path).some((module) => WALKING_HELPERS.includes(module));

describe("the tree-scan list against the tests on disk", () => {
  const walking = [...filesLike("products/factory/src/**/*.test.{ts,tsx}"), ...filesLike("scripts/**/*.test.mjs")].filter(walks);

  it("lists or excludes every test that walks a tree", () => {
    const unclassified = walking.filter((path) => !TREE_SCAN_TESTS.includes(path) && !Object.hasOwn(EXCLUDED, path));

    expect(unclassified, "add it to TREE_SCAN_TESTS in scripts/verify-changed.mjs, or to EXCLUDED here with a reason").toEqual([]);
  });

  it("finds a test that walks only through a shared helper", () => {
    expect(walking).toContain("products/factory/src/shepherd/hold-writer-sites.test.ts");
  });

  it("keeps no exclusion for a listed test or one that no longer walks", () => {
    expect(Object.keys(EXCLUDED).filter((path) => TREE_SCAN_TESTS.includes(path) || !walking.includes(path))).toEqual([]);
  });

  it("classifies every factory test helper that reads directories", () => {
    const helpers = [...filesLike("products/factory/src/**/*.test-helpers.ts"), ...filesLike("products/factory/src/test-support/**/*.ts")]
      .filter((path) => !path.endsWith(".test.ts") && WALK_CALL.test(read(path)))
      .map((path) => path.replace(/\.ts$/, ""));

    expect([...new Set(helpers)].filter((path) => !WALKING_HELPERS.includes(path) && !SCRATCH_HELPERS.includes(path))).toEqual([]);
  });
});

describe("addedFiles", () => {
  it("collects committed and staged additions and renames, and untracked files", () => {
    const answers = {
      "diff --name-only --diff-filter=AR b...HEAD": ["committed.ts"],
      "diff --cached --name-only --diff-filter=AR": ["staged.ts"],
      "ls-files --other --exclude-standard": ["untracked.ts", "staged.ts"],
    };

    const added = addedFiles("b", (args) => answers[args.join(" ")] ?? []);

    expect(added).toEqual(["committed.ts", "staged.ts", "untracked.ts"]);
  });
});
