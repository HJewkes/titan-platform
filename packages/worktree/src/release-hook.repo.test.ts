import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixtureEnv, seedRepo } from "@titan-design/test-kit/git";
import { afterEach, describe, expect, it } from "vitest";
import type { ParkIgnoredFilesPolicy } from "./park-ignored-files.js";
import { inspectReleaseDetails } from "./release-safety.js";
import { sweepWorktrees } from "./sweep.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const git = (args: string[], cwd: string): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", env: fixtureEnv() }).trim();

/** A clean tree on an agent branch whose .gitignore hides a generated doc and a scratch note. */
function repoWithIgnored(): string {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ignored-files-")));
  roots.push(repo);
  seedRepo(repo);
  fs.writeFileSync(path.join(repo, ".gitignore"), "docs/generated/\nnotes.txt\n");
  git(["add", ".gitignore"], repo);
  git(["commit", "-m", "ignore"], repo);
  git(["checkout", "-b", "agent-chat/bob"], repo);
  fs.mkdirSync(path.join(repo, "docs/generated"), { recursive: true });
  fs.writeFileSync(path.join(repo, "docs/generated/cli-reference.md"), "generated\n");
  fs.writeFileSync(path.join(repo, "notes.txt"), "mine\n");
  return repo;
}

/** A caller hook that keeps only `notes.txt`, judging the files inside a collapsed directory. */
const keepNotes: ParkIgnoredFilesPolicy = {
  expandDirectories: true,
  protectedEntries: ({ entries }) => entries.filter((entry) => entry === "notes.txt"),
  formatRefusal: ({ entries }) => `kept ${entries.join(", ")}`,
};

describe("a protected-entries hook on release and sweep", () => {
  const release = (repo: string, ignoredFiles: ParkIgnoredFilesPolicy) =>
    inspectReleaseDetails(repo, repo, "agent-chat/bob", "HEAD", "git", undefined, ignoredFiles);

  it("refuses with the caller's wording for the entries the hook keeps", async () => {
    const { safety, refusalCode } = await release(repoWithIgnored(), keepNotes);
    expect(safety.checked[0]).toEqual({ name: "dirty", ok: false, detail: "kept notes.txt" });
    expect(refusalCode).toBeUndefined();
  });

  it("releases when the hook keeps nothing of what it was shown", async () => {
    const repo = repoWithIgnored();
    fs.rmSync(path.join(repo, "notes.txt"));
    expect((await release(repo, keepNotes)).safety.dirty).toBe(false);
  });

  it("does not let the hook waive uncommitted work", async () => {
    const repo = repoWithIgnored();
    fs.writeFileSync(path.join(repo, "scratch.ts"), "mine\n");
    const { safety, refusalCode } = await release(repo, { protectedEntries: () => [] });
    expect(safety.dirty).toBe(true);
    expect(refusalCode).toBe("unsaved-changes");
  });

  it("refuses a hook that answers with something other than the entries it was shown", async () => {
    const { safety } = await release(repoWithIgnored(), { protectedEntries: () => ["elsewhere"] });
    expect(safety.dirty).toBe(true);
    expect(safety.checked[0]?.detail).toContain("invalid ignored-file policy result");
  });

  it("classifies a swept tree by the hook", async () => {
    const repo = repoWithIgnored();
    const list = async () => `worktree ${repo}\nbranch refs/heads/agent-chat/bob\n`;
    const classify = async () => (await sweepWorktrees({ roots: [repo], list, ignoredFiles: keepNotes }))[0]?.status;

    expect(await classify()).toBe("holds-work");
    fs.rmSync(path.join(repo, "notes.txt"));

    expect(await classify()).toBe("reclaimable");
  });
});
