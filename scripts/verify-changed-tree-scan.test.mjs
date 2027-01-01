import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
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
