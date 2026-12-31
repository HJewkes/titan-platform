import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { resolveRepo } from "@titan-design/session-read";

const LINKED_WORKTREE = /^gitdir:\s*(.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+\s*$/m;

function mainRepoOf(worktree: string): string | null {
  try {
    return LINKED_WORKTREE.exec(readFileSync(join(worktree, ".git"), "utf8"))?.[1] ?? null;
  } catch {
    // In a main checkout `.git` is a directory.
    return null;
  }
}

/** The git repo a session works in. `resolveRepo` names a linked worktree with no origin after its own directory. */
export function repoLabel(cwd: string | null): string | null {
  const repo = resolveRepo(cwd);
  if (repo === null || repo.name !== basename(repo.root)) return repo?.name ?? null;
  const main = mainRepoOf(repo.root);
  return main === null ? repo.name : basename(main);
}
