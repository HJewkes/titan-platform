import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitIn, seedRepo, withHistory } from "@titan-design/test-kit/git";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkChange } from "./closure-delta.js";

const BODY = "products/app/src/body.ts";
const SIBLING = "products/app/src/sibling.ts";
const LEAF = "packages/fake/src/leaf.ts";
const STEPS = [{ name: "ci-wait", body: BODY }];
const LOCK = { "ci-wait": { body: BODY, schemaHash: "schema-1", declaredBump: 0 } };
const SEED = {
  ".gitignore": "node_modules\ndist\n",
  [BODY]: 'import "node:fs";\nimport "./sibling.js";\n',
  [SIBLING]: 'import "@titan-design/fake";\n',
  "packages/fake/package.json": JSON.stringify({ name: "@titan-design/fake", type: "module", exports: { ".": { types: "./dist/index.d.ts" } } }),
  "packages/fake/src/index.ts": 'export { leaf } from "./leaf.js";\n',
  [LEAF]: "export const leaf = 1;\n",
};

let dir: string;
let root: string;
let link: string;

/** Whole-check failures of the last commit, with nothing versioned or attested. */
function checkFailures(): string[] {
  return checkChange(root, "HEAD^1", STEPS, { base: LOCK, committed: LOCK, computed: LOCK, added: [], landed: [], bumps: { base: [], head: [] } }).failures;
}

/** A built, linked workspace whose last commit edits a file only the workspace import reaches. */
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "closure-unresolved-"));
  root = join(dir, "repo");
  link = join(root, "node_modules/@titan-design/fake");
  mkdirSync(root);
  seedRepo(root, SEED);
  mkdirSync(join(root, "packages/fake/dist"));
  writeFileSync(join(root, "packages/fake/dist/index.d.ts"), "export declare const leaf: number;\n");
  mkdirSync(join(root, "node_modules/@titan-design"), { recursive: true });
  symlinkSync(join(root, "packages/fake"), link);
  withHistory(root, [{ files: { [LEAF]: "export const leaf = 2;\n" } }]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("a built tree judges the move, node builtins aside", () => {
  expect(checkFailures()).toEqual([expect.stringContaining("moves the step's import closure")]);
});

it("a workspace import with no built dist fails the check rather than dropping its files", () => {
  rmSync(join(root, "packages/fake/dist"), { recursive: true });

  expect(checkFailures()).toEqual([expect.stringContaining("sibling.ts imports @titan-design/fake, which does not resolve")]);
});

it("a workspace import with no node_modules link fails the check", () => {
  rmSync(link);

  expect(checkFailures()).toEqual([expect.stringContaining("sibling.ts imports @titan-design/fake, which does not resolve")]);
});

it("a relative import of a missing file fails the check", () => {
  gitIn(root)("rm", "-q", SIBLING);
  gitIn(root)("commit", "-q", "-m", "drop the sibling");

  expect(checkFailures()).toEqual([expect.stringContaining("body.ts imports ./sibling.js, which does not resolve")]);
});

it("a workspace import that resolves into another checkout fails the check", () => {
  const other = join(dir, "other");
  cpSync(join(root, "packages/fake"), other, { recursive: true });
  rmSync(link);
  symlinkSync(other, link);

  expect(checkFailures()).toEqual([expect.stringContaining("is outside the repo")]);
});
