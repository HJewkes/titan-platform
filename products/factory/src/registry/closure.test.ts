import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkClosures, closureOf, type ChangeFacts, type StepDelta } from "./closure.js";

const ROW = { body: "src/ci-wait.ts", schemaHash: "schema-1", declaredBump: 3 };
const LOCK = { "ci-wait": ROW };
const MOVE: StepDelta = { step: "ci-wait", delta: "a".repeat(64) };
const OTHER: StepDelta = { step: "ci-wait", delta: "b".repeat(64) };

/** The check over a change that moves `ci-wait` and adds nothing, unless `facts` says otherwise. */
function failuresOf(facts: Partial<ChangeFacts> = {}, moved: readonly StepDelta[] = [MOVE]): string[] {
  const committed = facts.committed ?? LOCK;
  return checkClosures({ base: LOCK, committed, computed: committed, added: [], landed: [], bumps: { base: [], head: [] }, ...facts }, moved).failures;
}

const repo = mkdtempSync(join(tmpdir(), "closure-"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

function put(path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

/** A body importing a sibling that imports a workspace package, linked into node_modules as pnpm does. */
function seedWorkspace(): void {
  put("products/app/src/body.ts", 'import { sibling } from "./sibling.js";\nexport const body = sibling;\n');
  put("products/app/src/sibling.ts", 'import { leaf } from "@titan-design/fake";\nimport { z } from "zod";\nexport const sibling = [leaf, z];\n');
  put("packages/fake/package.json", JSON.stringify({ name: "@titan-design/fake", type: "module", exports: { ".": { types: "./dist/index.d.ts" } } }));
  put("packages/fake/dist/index.d.ts", "export declare const leaf: number;\n");
  put("packages/fake/src/index.ts", 'export { leaf } from "./leaf.js";\n');
  put("packages/fake/src/leaf.ts", "export const leaf = 1;\n");
  put("node_modules/zod/package.json", JSON.stringify({ name: "zod", type: "module", exports: { ".": { types: "./index.d.ts" } } }));
  put("node_modules/zod/index.d.ts", "export declare const z: number;\n");
  mkdirSync(join(repo, "node_modules/@titan-design"), { recursive: true });
  symlinkSync(join(repo, "packages/fake"), join(repo, "node_modules/@titan-design/fake"));
}

describe("step closure lint", () => {
  it("a moved step with neither a new version nor a row fails, naming the delta and the command", () => {
    expect(failuresOf()).toEqual([expect.stringContaining(MOVE.delta)]);
    expect(failuresOf()[0]).toContain("--attest ci-wait");
  });

  it("a step the change does not move passes", () => {
    expect(failuresOf({}, [])).toEqual([]);
  });

  it("a moved step passes with a new schema hash, a higher declared bump or an added bump row", () => {
    expect(failuresOf({ committed: { "ci-wait": { ...ROW, schemaHash: "schema-2" } } })).toEqual([]);
    expect(failuresOf({ committed: { "ci-wait": { ...ROW, declaredBump: 4 } } })).toEqual([]);
    expect(failuresOf({ bumps: { base: [], head: [{ step: "ci-wait", pr: 8 }] } })).toEqual([]);
  });

  it("a bump row already on the base does not pass a moved step", () => {
    const landed = [{ step: "ci-wait", pr: 7 }];

    expect(failuresOf({ bumps: { base: landed, head: landed } })).toHaveLength(1);
  });

  it("a lower declared bump does not pass, even beside a bump row that keeps the sum", () => {
    const committed = { "ci-wait": { ...ROW, declaredBump: 2 } };

    expect(failuresOf({ committed })).toHaveLength(1);
    expect(failuresOf({ committed, bumps: { base: [], head: [{ step: "ci-wait", pr: 8 }] } })).toHaveLength(1);
  });

  it("against a base from before lock v2, an unchanged summed bump is no new version", () => {
    const rows = [{ step: "ci-wait", pr: 7 }];
    const base = { "ci-wait": { schemaHash: "schema-1", bump: 4 } };

    expect(failuresOf({ base, bumps: { base: rows, head: rows } })).toHaveLength(1);
    expect(failuresOf({ base, bumps: { base: rows, head: [...rows, { step: "ci-wait", pr: 8 }] } })).toEqual([]);
  });

  it("an added row passes only at exactly the change's delta", () => {
    expect(failuresOf({ added: [MOVE] })).toEqual([]);
    expect(failuresOf({ added: [OTHER] })).toEqual([expect.stringContaining("moves the step's import closure"), expect.stringContaining("not this change's")]);
  });

  it("a landed row for the same delta fails and asks for a bump", () => {
    expect(failuresOf({ landed: [MOVE] })).toEqual([expect.stringContaining("bump the step's version")]);
  });

  it("an added row for a step the change does not move fails", () => {
    expect(failuresOf({ added: [MOVE] }, [])).toEqual([expect.stringContaining("does not move")]);
  });

  it("an added row attesting a step unchanged beside a new version of it fails", () => {
    expect(failuresOf({ added: [MOVE], bumps: { base: [], head: [{ step: "ci-wait", pr: 8 }] } })).toEqual([expect.stringContaining("changes its version")]);
  });

  it("an added row naming no fact step fails", () => {
    expect(failuresOf({ added: [{ ...MOVE, step: "no-such-step" }] }, [])).toEqual([expect.stringContaining("not a fact step")]);
  });

  it("a change in a transitively imported workspace file changes the closure", () => {
    seedWorkspace();
    const before = closureOf(repo, "products/app/src/body.ts");
    put("packages/fake/src/leaf.ts", "export const leaf = 2;\n");
    const after = closureOf(repo, "products/app/src/body.ts");

    expect(before.files).toEqual(["packages/fake/src/index.ts", "packages/fake/src/leaf.ts", "products/app/src/body.ts", "products/app/src/sibling.ts"]);
    expect(after.hash).not.toBe(before.hash);
  });

  it("a stale head lock fails", () => {
    expect(failuresOf({ computed: { "ci-wait": { ...ROW, declaredBump: 9 } } }, [])).toEqual([expect.stringContaining("stale")]);
  });

  it("a missing base lock passes with a notice", () => {
    const result = checkClosures({ base: undefined, committed: LOCK, computed: LOCK, added: [], landed: [], bumps: { base: [], head: [] } }, [MOVE]);

    expect(result).toEqual({ failures: [], notices: [expect.stringContaining("no base")] });
  });
});
