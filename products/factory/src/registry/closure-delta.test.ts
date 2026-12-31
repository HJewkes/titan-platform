import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitIn, seedRepo } from "@titan-design/test-kit/git";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkChange, closureDeltas } from "./closure-delta.js";
import { closureOf, type BaseLock } from "./closure.js";

const BODY = "products/app/src/body.ts";
const SIBLING = "products/app/src/sibling.ts";
const LEAF = "packages/fake/src/leaf.ts";
const FAKE_MANIFEST = "packages/fake/package.json";
const STEPS = [
  { name: "wide", body: BODY },
  { name: "narrow", body: "products/app/src/narrow.ts" },
];
const ONE_DELTA = [expect.stringMatching(/^delta wide@[0-9a-f]{12}$/)];

const lockRow = (body: string) => ({ body, schemaHash: "schema-1", declaredBump: 0 });

const manifest = (fields: Record<string, unknown> = {}): string =>
  `${JSON.stringify({ name: "@titan-design/fake", type: "module", exports: { ".": { types: "./dist/index.d.ts" } }, ...fields }, null, 2)}\n`;

/** sibling.ts with 20 filler lines, each replaceable by number, so two edits can sit far apart in one file. */
const sibling = (edits: Record<number, string> = {}): string =>
  ['import { leaf } from "@titan-design/fake";', ...Array.from({ length: 20 }, (_, i) => edits[i + 1] ?? `export const line${i + 1} = leaf;`), ""].join("\n");

const SEED = {
  ".gitignore": "node_modules\ndist\n",
  [BODY]: 'import "./sibling.js";\nimport "./picked";\nexport const body = 1;\n',
  [SIBLING]: sibling(),
  "products/app/src/picked.ts": "export const picked = 1;\n",
  "products/app/src/picked/index.ts": "export const picked = 1;\n",
  "products/app/src/narrow.ts": "export const narrow = 1;\n",
  "products/app/src/outside.ts": "export const outside = 1;\n",
  [FAKE_MANIFEST]: manifest(),
  "packages/fake/src/index.ts": 'export { leaf } from "./leaf.js";\n',
  [LEAF]: "export const leaf = 1;\n",
};

let root: string;
let git: (...args: string[]) => string;

function put(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** Commits `files` on `branch`, cut from `from` when it does not exist yet; null deletes a path. */
function commit(branch: string, files: Record<string, string | null>, from = "main"): void {
  const exists = git("branch", "--list", branch) !== "";
  git("checkout", "-q", ...(exists ? [branch] : ["-b", branch, from]));
  for (const [path, text] of Object.entries(files)) {
    if (text === null) rmSync(join(root, path));
    else put(path, text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "change");
}

/** The read as lines: `delta <step>@<12 hex>` per moved step, then its notices and failures. */
function deltaLines(baseRef: string, baseLock?: BaseLock): string[] {
  const { moved, notices, failures } = closureDeltas(root, baseRef, STEPS, baseLock);
  return [...moved.map(({ step, delta }) => `delta ${step}@${delta.slice(0, 12)}`), ...notices, ...failures];
}

/** What a pull request's CI run prints: `branch` merged into `base`, judged against the merge's first parent. */
function ciNotices(branch: string, base = "main"): string[] {
  git("checkout", "-q", "--detach", base);
  git("merge", "-q", "--no-ff", "-m", "merge ref", branch);
  return deltaLines("HEAD^1");
}

function mergeUp(branch: string): void {
  git("checkout", "-q", branch);
  git("merge", "-q", "--no-ff", "-m", "merge main", "main");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "closure-delta-"));
  seedRepo(root, SEED);
  git = gitIn(root);
  put("packages/fake/dist/index.d.ts", "export declare const leaf: number;\n");
  mkdirSync(join(root, "node_modules/@titan-design"), { recursive: true });
  symlinkSync(join(root, "packages/fake"), join(root, "node_modules/@titan-design/fake"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("main changing another closure member leaves the delta unchanged", () => {
  commit("pr", { [SIBLING]: sibling({ 5: "export const line5 = 0;" }) });
  const before = ciNotices("pr");
  const closureBefore = closureOf(root, BODY).hash;
  commit("main", { [LEAF]: "export const leaf = 2;\n" });

  const after = ciNotices("pr");
  mergeUp("pr");

  expect(before).toEqual(ONE_DELTA);
  expect(closureOf(root, BODY).hash).not.toBe(closureBefore);
  expect(after).toEqual(before);
  expect(ciNotices("pr")).toEqual(before);
});

it("main changing another part of the same file leaves the delta unchanged", () => {
  commit("pr", { [SIBLING]: sibling({ 15: "export const line15 = 0;" }) });
  const before = ciNotices("pr");
  commit("main", { [SIBLING]: sibling({ 2: "export const line2 = 0;\nexport const added = 0;" }) });

  expect(before).toEqual(ONE_DELTA);
  expect(ciNotices("pr")).toEqual(before);
});

it("a merge resolved inside the PR's own hunk changes the delta", () => {
  commit("pr", { [SIBLING]: sibling({ 5: "export const line5 = 0;" }) });
  const before = ciNotices("pr");
  commit("main", { [SIBLING]: sibling({ 5: "export const line5 = 1;" }) });
  git("checkout", "-q", "pr");
  expect(() => git("merge", "-q", "main")).toThrow();
  put(SIBLING, sibling({ 5: "export const line5 = 0 + 1;" }));
  git("commit", "-q", "-a", "-m", "resolve");

  const after = ciNotices("pr");

  expect(after).toEqual(ONE_DELTA);
  expect(after).not.toEqual(before);
});

it("a whitespace change inside a string changes the delta", () => {
  commit("spaced", { [SIBLING]: sibling({ 5: 'export const line5 = "a b";' }) });
  commit("joined", { [SIBLING]: sibling({ 5: 'export const line5 = "ab";' }) });

  const spaced = ciNotices("spaced");
  const joined = ciNotices("joined");

  expect(spaced).toEqual(ONE_DELTA);
  expect(joined).toEqual(ONE_DELTA);
  expect(joined).not.toEqual(spaced);
});

it("a member marked -diff in .gitattributes still changes the delta", () => {
  commit("plain", { [SIBLING]: sibling({ 5: "export const line5 = 0;" }) });
  commit("hidden", { ".gitattributes": "*.ts -diff\n", [SIBLING]: sibling({ 5: "export const line5 = 0;" }) });
  commit("other", { ".gitattributes": "*.ts -diff\n", [SIBLING]: sibling({ 5: "export const line5 = 9;" }) });

  const hidden = ciNotices("hidden");

  expect(hidden).toEqual(ONE_DELTA);
  expect(hidden).toEqual(ciNotices("plain"));
  expect(ciNotices("other")).not.toEqual(hidden);
});

it("a changed package exports field moves every step", () => {
  commit("pr", { [FAKE_MANIFEST]: manifest({ exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } }) });

  expect(ciNotices("pr")).toEqual([...ONE_DELTA, expect.stringMatching(/^delta narrow@[0-9a-f]{12}$/)]);
});

it("a package version change moves no step", () => {
  commit("pr", { [FAKE_MANIFEST]: manifest({ version: "1.0.0" }) });

  expect(ciNotices("pr")).toEqual([]);
});

it("deleting x.ts so an import resolves to x/index.ts moves the step", () => {
  commit("pr", { "products/app/src/picked.ts": null });

  const notices = ciNotices("pr");

  expect(closureOf(root, BODY).files).toContain("products/app/src/picked/index.ts");
  expect(notices).toEqual(ONE_DELTA);
});

it("a child of a squash-landed parent has only its own change in its delta", () => {
  commit("parent", { [LEAF]: "export const leaf = 2;\n", [SIBLING]: sibling({ 3: "export const line3 = 0;" }) });
  commit("child", { [SIBLING]: sibling({ 3: "export const line3 = 0;", 15: "export const line15 = 0;" }) }, "parent");
  const onParent = ciNotices("child", "parent");
  git("checkout", "-q", "main");
  git("merge", "-q", "--squash", "parent");
  git("commit", "-q", "-m", "land parent");

  expect(onParent).toEqual(ONE_DELTA);
  expect(ciNotices("child")).toEqual(onParent);
});

it("a changed file beside the members but imported by none of them moves no step", () => {
  commit("pr", { "products/app/src/outside.ts": "export const outside = 2;\n" });

  expect(ciNotices("pr")).toEqual([]);
});

it("replacing a member with a symlink to an unchanged file moves every step", () => {
  git("checkout", "-q", "-b", "pr");
  rmSync(join(root, SIBLING));
  symlinkSync("outside.ts", join(root, SIBLING));
  git("commit", "-q", "-a", "-m", "link");

  const notices = ciNotices("pr");

  expect(closureOf(root, BODY).files).not.toContain(SIBLING);
  expect(notices).toHaveLength(2);
});

it("a body that differs from the base lock moves its step alone", () => {
  commit("pr", { "products/app/src/outside.ts": "export const outside = 2;\n" });
  ciNotices("pr");

  expect(deltaLines("HEAD^1", { wide: lockRow("products/app/src/old.ts"), narrow: lockRow(STEPS[1]!.body) })).toEqual(ONE_DELTA);
});

it("a branch behind its base prints the merge's delta and says where the closure was walked", () => {
  commit("pr", { [SIBLING]: sibling({ 5: "export const line5 = 0;" }) });
  commit("main", { [LEAF]: "export const leaf = 2;\n" });
  const merged = ciNotices("pr");
  git("checkout", "-q", "pr");

  expect(deltaLines("main")).toEqual([...merged, expect.stringContaining("walked on HEAD")]);
});

it("a branch that conflicts with its base prints no delta", () => {
  commit("pr", { [SIBLING]: sibling({ 5: "export const line5 = 0;" }) });
  commit("main", { [SIBLING]: sibling({ 5: "export const line5 = 1;" }) });
  git("checkout", "-q", "pr");

  expect(deltaLines("main")).toEqual(["delta not computed: HEAD conflicts with main; merge it first"]);
});

/** The whole check with nothing claimed and every lock row as the base has it. */
function checkFailures(baseRef: string): string[] {
  const lock = Object.fromEntries(STEPS.map(({ name, body }) => [name, lockRow(body)]));
  return checkChange(root, baseRef, STEPS, { base: lock, committed: lock, computed: lock, added: [], landed: [], bumps: { base: [], head: [] } }).failures;
}

it("a base that cannot be read fails the check rather than reading as nothing moved", () => {
  expect(checkFailures("no-such-ref")).toEqual([expect.stringContaining("delta not computed")]);
});

it("a git error while the delta is computed fails the check", () => {
  commit("pr", { [FAKE_MANIFEST]: "{ not json\n" });
  ciNotices("pr");

  expect(checkFailures("HEAD^1")).toEqual([expect.stringContaining("delta not computed")]);
});

it("a branch that conflicts with its base fails the check", () => {
  commit("pr", { [SIBLING]: sibling({ 5: "export const line5 = 0;" }) });
  commit("main", { [SIBLING]: sibling({ 5: "export const line5 = 1;" }) });
  git("checkout", "-q", "pr");

  expect(checkFailures("main")).toEqual([expect.stringContaining("HEAD conflicts with main")]);
});

const lockfile = (version: string): string => JSON.stringify({ importers: { ".": {}, "products/app": { dependencies: { "@titan-design/fake": { specifier: "*", version } } } } });

it("a workspace dependency that resolves to a published version moves the step that imports it", () => {
  commit("main", { "pnpm-lock.yaml": lockfile("link:../../packages/fake") });
  commit("published", { "pnpm-lock.yaml": lockfile("1.0.0") });
  commit("newer", { "pnpm-lock.yaml": lockfile("2.0.0") });

  const published = ciNotices("published");

  // Both steps' members sit in products/app, the importer whose link changed.
  expect(published).toEqual([...ONE_DELTA, expect.stringMatching(/^delta narrow@/)]);
  expect(ciNotices("newer")).not.toEqual(published);
});
