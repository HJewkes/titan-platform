import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { gitChildEnv, type ParkIgnoredFilesPolicy } from "@titan-design/worktree";

/**
 * Dispatch's policy for ignored files. Park, release and the sweep all hand it to
 * `@titan-design/worktree`, which observes the tree and asks only what to keep, so a build output
 * one of them regenerates is not unsaved work to another.
 *
 * A superset of the policy inside that package: `unsaved-work.repo.test.ts` proves this one is
 * never stricter about a file the package would let go.
 */

/** Ignored paths `git worktree remove` would delete that a build or a re-attach puts back. */
const REGENERABLE_DIRS = ["node_modules", "dist", "coverage", ".turbo", ".api-extractor-temp"];

/** Tool caches that sit at any depth as single files. */
const REGENERABLE_FILES = [".eslintcache"];

/** Single files at any depth by suffix; `tsc --incremental` writes these on every build. */
const REGENERABLE_FILE_SUFFIXES = [".tsbuildinfo"];

/** `.claude` only at the top, since re-attach copies it from the repository root. Suffixes apply to files only: a directory so named may hold anything. */
const isRegenerable = (entry: string): boolean => {
  const segments = entry.split("/").filter(Boolean);
  const name = entry.endsWith("/") ? undefined : segments.at(-1);
  if (name !== undefined && REGENERABLE_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix))) return true;
  if (name !== undefined && REGENERABLE_FILES.includes(name)) return true;
  return segments[0] === ".claude" || segments.some((segment) => REGENERABLE_DIRS.includes(segment));
};

/**
 * CC-1582: a repo declares the ignored files its own build writes, one exact tree-relative path per
 * line (`#` comments, no directories or globs). Only the copy committed at HEAD counts, so an ignored
 * or uncommitted declaration waives nothing, and a failed read declares nothing.
 */
const GENERATED_DECLARATION = ".agent-chat/generated";

/** Synchronous because the package refuses a `protectedEntries` that returns a promise. */
function declaredGenerated(worktree: string): ReadonlySet<string> {
  try {
    const text = execFileSync("git", ["show", `HEAD:${GENERATED_DECLARATION}`], {
      cwd: worktree,
      encoding: "utf8",
      env: gitChildEnv(),
      timeout: 10_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const lines = text.split("\n").map((line) => line.trim());
    return new Set(lines.filter((line) => line !== "" && !line.startsWith("#") && !line.endsWith("/")));
  } catch {
    return new Set();
  }
}

function withoutDeclaredGenerated(worktree: string, entries: string[]): string[] {
  if (entries.length === 0) return entries;
  const generated = declaredGenerated(worktree);
  return entries.filter((entry) => !generated.has(entry));
}

/** Codewatch writes its graph index at the git toplevel only, so a nested copy is not matched. */
const CODEWATCH_INDEX = ".codewatch/graph.db";
const CODEWATCH_INDEX_FILES = ["", "-wal", "-shm", "-journal"].map((suffix) => CODEWATCH_INDEX + suffix);

/** Tables re-indexing rebuilds: the code-graph index and store-sqlite's migration ledger. */
const REBUILT_GRAPH_TABLES = [
  "_migration",
  "snapshot",
  "node",
  "edge",
  "metric",
  "id_alias",
  "file_fingerprint",
  "finding",
  "co_change_window",
  "co_change_pair",
];

const tableNames = (db: DatabaseSync): string[] =>
  db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    )
    .all()
    .map((row) => String(row["name"]));

const hasRows = (db: DatabaseSync, table: string): boolean =>
  db.prepare(`SELECT 1 FROM "${table.replaceAll('"', '""')}" LIMIT 1`).get() !== undefined;

/** Loaded on use: this package supports Node 20, which has no `node:sqlite`, and there a tree with an index simply refuses. */
function openReadOnly(file: string): DatabaseSync {
  const { DatabaseSync: Database } = process.getBuiltinModule("node:sqlite");
  return new Database(file, { readOnly: true });
}

/**
 * CC-1163: re-indexing rebuilds the code-graph tables, but not paid output such as triage `verdict` rows or
 * LLM summaries in `blob_cache`. So only a code-graph db (it has a `snapshot` table) whose every other table is
 * empty counts; an unknown table with rows is kept. Any failure to read refuses.
 */
function indexOnlyGraphDb(worktree: string): boolean {
  let db: DatabaseSync | undefined;
  try {
    db = openReadOnly(join(worktree, CODEWATCH_INDEX));
    const open = db;
    const tables = tableNames(open);
    if (!tables.includes("snapshot")) return false;
    return tables.every((table) => REBUILT_GRAPH_TABLES.includes(table) || !hasRows(open, table));
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

function withoutIndexOnlyGraphDb(worktree: string, entries: string[]): string[] {
  if (!entries.some((entry) => CODEWATCH_INDEX_FILES.includes(entry))) return entries;
  if (!indexOnlyGraphDb(worktree)) return entries;
  return entries.filter((entry) => !CODEWATCH_INDEX_FILES.includes(entry));
}

function protectedIgnored(worktree: string, entries: readonly string[]): string[] {
  const kept = entries.filter((entry) => !isRegenerable(entry));
  return withoutIndexOnlyGraphDb(worktree, withoutDeclaredGenerated(worktree, kept));
}

function ignoredRefusal(worktree: string, kept: readonly string[], action: string): string {
  const regenerable = [
    ...REGENERABLE_DIRS,
    ...REGENERABLE_FILES,
    ...REGENERABLE_FILE_SUFFIXES.map((suffix) => `*${suffix}`),
  ];
  return (
    `ignored files in ${worktree} would be deleted (${kept.slice(0, 3).join(", ")}); ` +
    `${action} removes only ignored ${regenerable.join(", ")}, a top-level .claude, an index-only top-level ${CODEWATCH_INDEX}, ` +
    `and paths listed in a committed ${GENERATED_DECLARATION}`
  );
}

const ignoredPolicy = (action: string): ParkIgnoredFilesPolicy => ({
  expandDirectories: true,
  protectedEntries: ({ worktree, entries }) => protectedIgnored(worktree, entries),
  formatRefusal: ({ worktree, entries }) => ignoredRefusal(worktree, entries, action),
});

export const dispatchIgnoredFiles = ignoredPolicy("park");

/** The same rules, with a refusal that names the release. */
export const releaseIgnoredFiles = ignoredPolicy("release");
