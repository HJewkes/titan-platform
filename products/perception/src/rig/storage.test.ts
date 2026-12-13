import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempRoot } from "../corpus/fixtures.test-helpers.js";
import { checkDisk, checkPrivateRoot, readStorageRule, REFUSED_FOLDERS_ENV } from "./storage.js";

const rule = readStorageRule();
const GIB = 1024 ** 3;

function workTree(): string {
  const repo = tempRoot();
  mkdirSync(join(repo, ".git"));
  return repo;
}

describe("rig private root guard", () => {
  it("refuses a root inside a git work tree, even one not created yet", () => {
    const repo = workTree();

    expect(() => checkPrivateRoot(join(repo, "products", "takes"), rule)).toThrow(`is inside the git work tree ${repo}`);
  });

  it("refuses a root reached through a symlink into a git work tree", () => {
    const repo = workTree();
    const link = join(tempRoot(), "private");
    symlinkSync(repo, link);

    expect(() => checkPrivateRoot(link, rule)).toThrow("is inside the git work tree");
  });

  it("refuses a root under a folder named at run time in the environment, and only that folder", () => {
    const base = tempRoot();
    const env = { [REFUSED_FOLDERS_ENV]: " ^other$ , ^shared-" };

    expect(() => checkPrivateRoot(join(base, "shared-notes", "private"), rule, env)).toThrow("is under the refused folder shared-notes");
    expect(() => checkPrivateRoot(join(base, "notes", "private"), rule, env)).not.toThrow();
  });

  it("ships no refused folder in the public rule file", () => {
    expect(rule.refusedFolderPatterns).toEqual([]);
  });

  it("accepts a root outside any work tree and refused folder", () => {
    expect(() => checkPrivateRoot(join(tempRoot(), "private"), rule, {})).not.toThrow();
  });
});

describe("rig disk guard", () => {
  it("refuses a run over the cap and one that would leave the disk under the floor", async () => {
    const root = tempRoot();
    const plenty = () => Promise.resolve(100 * GIB);
    const tight = () => Promise.resolve(11 * GIB);

    await expect(checkDisk(root, 5 * GIB, rule, plenty)).rejects.toThrow("over the 4 GiB cap");
    await expect(checkDisk(root, 2 * GIB, rule, tight)).rejects.toThrow("under the 10 GiB floor");
    await expect(checkDisk(root, 2 * GIB, rule, plenty)).resolves.toBeUndefined();
  });
});
