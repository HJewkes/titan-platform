import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { git, makeRepo, removeTempDirs, tempDir } from "./fixtures/git-repo.js";
import { inspectForRelease } from "./index.js";

vi.setConfig({ testTimeout: 30_000 });
afterEach(removeTempDirs);

const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

function treeWithIndex(sql: string): { repo: string; tree: string } {
  const repo = makeRepo();
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), "\n.codewatch/\n");
  const tree = path.join(tempDir("iso-tree-"), "tree");
  git(["worktree", "add", "-qb", "agent-chat/co-change", tree], repo);
  fs.mkdirSync(path.join(tree, ".codewatch"));
  const db = new DatabaseSync(path.join(tree, ".codewatch", "graph.db"));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
  return { repo, tree };
}

it.each(["co_change_window", "co_change_pair"])("releases a tree whose code-graph index has rows in %s", async (table) => {
  const { repo, tree } = treeWithIndex(
    `CREATE TABLE snapshot(id INTEGER PRIMARY KEY); CREATE TABLE ${table}(value TEXT); INSERT INTO ${table} VALUES('rebuilt');`,
  );

  expect((await inspectForRelease(repo, tree, "agent-chat/co-change", "HEAD")).dirty).toBe(false);
});
