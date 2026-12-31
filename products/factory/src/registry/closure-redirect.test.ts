import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitIn, seedRepo } from "@titan-design/test-kit/git";
import { afterEach, beforeEach, expect, it } from "vitest";
import { closureDeltas } from "./closure-delta.js";

const BODY = "products/app/src/body.ts";
const SIBLING = "products/app/src/sibling.ts";
const LEAF = "packages/fake/src/leaf.ts";
const SHADOW = "products/app/src/node_modules/@titan-design/fake";
const MANIFEST = { name: "@titan-design/fake", type: "module", exports: { ".": { types: "./dist/index.d.ts" }, "./x.js": { types: "./dist/x.d.ts" } } };
const SEED = {
  [BODY]: 'import "./sibling.js";\nimport "@titan-design/fake";\nimport "@titan-design/fake/x.js";\n',
  [SIBLING]: "export const sibling = 1;\n",
  "packages/fake/package.json": JSON.stringify(MANIFEST),
  "packages/fake/src/index.ts": 'export { leaf } from "./leaf.js";\n',
  "packages/fake/src/x.ts": "export const x = 1;\n",
  [LEAF]: "export const leaf = 1;\n",
};

let root: string;

function put(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** Commits `files` past the ignore rules; null deletes a path. */
function commit(files: Record<string, string | null>): void {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) rmSync(join(root, path));
    else put(path, text);
    gitIn(root)("add", "-A", "-f", "--", path);
  }
  gitIn(root)("commit", "-q", "-m", "change");
}

/** The steps the last commit moves. */
function movedSteps(): string[] {
  const { moved, failures } = closureDeltas(root, "HEAD^1", [{ name: "ci-wait", body: BODY }]);
  expect(failures).toEqual([]);
  return moved.map(({ step }) => step);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "closure-redirect-"));
  seedRepo(root, { ".gitignore": "node_modules\ndist\n", ...SEED });
  put("packages/fake/dist/index.d.ts", "export declare const leaf: number;\n");
  put("packages/fake/dist/x.d.ts", "export declare const x: number;\n");
  mkdirSync(join(root, "node_modules/@titan-design"), { recursive: true });
  symlinkSync(join(root, "packages/fake"), join(root, "node_modules/@titan-design/fake"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each([["x.d.ts", "x.js"], ["index.ts"], ["index.d.ts"], ["index.js"]])("a committed node_modules shadow with no package.json moves the step: %s", (...names) => {
  commit(Object.fromEntries(names.map((name) => [`${SHADOW}/${name}`, "export const x = 666;\n"])));

  expect(movedSteps()).toEqual(["ci-wait"]);
});

it("deleting a committed node_modules shadow moves the step", () => {
  commit({ [`${SHADOW}/index.ts`]: "export const leaf = 666;\n" });
  commit({ [`${SHADOW}/index.ts`]: null });

  expect(movedSteps()).toEqual(["ci-wait"]);
});

it("an edit reached only through a landed node_modules shadow moves the step", () => {
  commit({ "products/app/src/deep.ts": "export const deep = 1;\n", [`${SHADOW}/index.ts`]: 'export * from "../../../deep.js";\n' });
  commit({ "products/app/src/deep.ts": "export const deep = 2;\n" });

  expect(movedSteps()).toEqual(["ci-wait"]);
});

it("a committed workspace dist file moves the step", () => {
  commit({ "packages/fake/dist/index.js": "export const leaf = 666;\n" });

  expect(movedSteps()).toEqual(["ci-wait"]);
});

it("a .js file added beside a .ts member moves the step", () => {
  commit({ "products/app/src/sibling.js": "export const sibling = 666;\n" });

  expect(movedSteps()).toEqual(["ci-wait"]);
});

it("a new file no import can reach moves no step", () => {
  commit({ "products/app/src/other.ts": "export const other = 1;\n" });

  expect(movedSteps()).toEqual([]);
});
