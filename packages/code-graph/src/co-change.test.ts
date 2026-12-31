import { openDatabase, runMigrations } from "@titan-design/store-sqlite";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getCoChange, saveCoChange } from "./co-change.js";
import { daysAgo, makeTestRepo, type TestRepo } from "./history/test-repo.js";
import { FIXTURE_TSCONFIG } from "./incremental.test-helpers.js";
import { indexPaths, type IndexOptions } from "./indexer.js";
import { runPrune } from "./prune.js";
import { MIGRATIONS } from "./schema.js";
import { openCodeGraph, type CodeGraphStore } from "./store.js";

const source = (name: string, revision: number) => `export const ${name} = ${revision};\n`;

describe("co-change stored by indexPaths", () => {
  let repo: TestRepo;
  let store: CodeGraphStore;

  beforeEach(async () => {
    repo = await makeTestRepo();
    store = openCodeGraph(path.join(repo.dir, ".git", "graph.sqlite3"));
  });

  afterEach(async () => {
    store.close();
    await repo.cleanup();
  });

  /** a+b change together three times (twice within 30 days), a+c twice, b+c once. */
  function seedHistory(): void {
    const files = (revision: number, names: string[]) =>
      Object.fromEntries(names.map((name) => [`src/${name}.ts`, source(name, revision)]));
    repo.history([
      { message: "one", author: "alice", date: daysAgo(60), files: files(1, ["a", "b", "c"]) },
      { message: "two", author: "bob", date: daysAgo(50), files: files(2, ["a", "c"]) },
      { message: "three", author: "carol", date: daysAgo(3), files: files(3, ["b", "a"]) },
      { message: "four", author: "carol", date: daysAgo(2), files: { ...files(4, ["a", "b"]), "notes.md": "text\n" } },
    ]);
  }

  const index = async (options: Partial<IndexOptions> = {}) =>
    (await indexPaths(store, { paths: [repo.dir], ref: "head", tsConfig: FIXTURE_TSCONFIG, ...options })).snapshotId;

  it("returns each window's pairs at or above two shared commits, strongest first, with its author count", async () => {
    seedHistory();
    const id = await index();

    expect(getCoChange(store, id, 30)).toEqual({
      window: 30,
      minCount: 2,
      authorCount: 1,
      pairs: [{ fileA: "src/a.ts", fileB: "src/b.ts", count: 2 }],
    });
    expect(getCoChange(store, id, 90)).toEqual({
      window: 90,
      minCount: 2,
      authorCount: 3,
      pairs: [
        { fileA: "src/a.ts", fileB: "src/b.ts", count: 3 },
        { fileA: "src/a.ts", fileB: "src/c.ts", count: 2 },
      ],
    });
  });

  it("applies a caller's minimum count and records it", async () => {
    seedHistory();
    const id = await index({ coChangeMinCount: 3 });

    const stored = getCoChange(store, id, 90);
    expect(stored?.minCount).toBe(3);
    expect(stored?.pairs).toEqual([{ fileA: "src/a.ts", fileB: "src/b.ts", count: 3 }]);
  });

  it("measures the lifetime window when the index stores one", async () => {
    repo.history([
      { message: "one", author: "alice", date: "2023-01-01T12:00:00Z", files: { "src/a.ts": source("a", 1), "src/b.ts": source("b", 1) } },
      { message: "two", author: "bob", date: "2023-02-01T12:00:00Z", files: { "src/a.ts": source("a", 2), "src/b.ts": source("b", 2) } },
    ]);
    const id = await index({ lifetime: true });

    expect(getCoChange(store, id, "lifetime")).toMatchObject({ authorCount: 2, pairs: [{ count: 2 }] });
    expect(getCoChange(store, id, 180)).toMatchObject({ authorCount: 0, pairs: [] });
  });

  it("returns null for a window or a snapshot that was not measured", async () => {
    seedHistory();
    const measured = await index({ churnWindows: [30] });
    const withoutChurn = await index({ computeChurn: false });

    expect(getCoChange(store, measured, 90)).toBeNull();
    expect(getCoChange(store, withoutChurn, 30)).toBeNull();
  });

  it("prunes co-change rows with their snapshot", async () => {
    seedHistory();
    const old = await index();
    const latest = await index();

    runPrune(store, { keep: 1 });

    expect(getCoChange(store, old, 90)).toBeNull();
    expect(getCoChange(store, latest, 90)?.pairs).toHaveLength(2);
    expect(store.countRowsByTable(["co_change_pair"])).toEqual({ co_change_pair: 5 });
  });

  it("adds the tables to a version 4 database and keeps its snapshots", () => {
    const dbPath = path.join(repo.dir, ".git", "v4.sqlite3");
    const v4 = openDatabase(dbPath);
    runMigrations(v4, MIGRATIONS.filter((m) => m.version <= 4));
    v4.prepare("INSERT INTO snapshot (ref, index_version, attrs) VALUES ('head', '0.37.0', '{}')").run();
    v4.close();

    const upgraded = openCodeGraph(dbPath);
    try {
      const id = upgraded.listSnapshots()[0]!.id;
      expect(getCoChange(upgraded, id, 30)).toBeNull();
      saveCoChange(upgraded, id, [{ window: 30, minCount: 2, authorCount: 1, pairs: [] }]);
      expect(getCoChange(upgraded, id, 30)).toEqual({ window: 30, minCount: 2, authorCount: 1, pairs: [] });
    } finally {
      upgraded.close();
    }
  });
});
