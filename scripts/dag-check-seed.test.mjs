import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LOCK_DIR } from "./dag-check-lock.mjs";
import { COLD_DEFERRED_EXIT_CODE, ColdFallbackDeferred, machineSeed, machineSeedPath, openSeededWorkGraph, refreshSeed, runWithColdRetry, seedArgs, seedKeep } from "./dag-check-seed.mjs";
import { seedDbPath } from "./dag-check-self.mjs";

const ENTRY = new URL("../packages/code-graph/dist/index.js", import.meta.url);
const dirs = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function scratchDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "dag-check-seed-test-"));
  dirs.push(dir);
  return dir;
}

describe("seedArgs", () => {
  const always = () => true;

  it("seeds from the machine graph when one exists", () => {
    expect(seedArgs(["--json"], {}, always, "/cache/seed.db")).toEqual(["--json", "--seed-db", "/cache/seed.db"]);
  });

  it("leaves an explicit --seed-db to win, as CI's cache does", () => {
    const argv = ["--seed-db", "/ci/graph.db"];
    expect(seedArgs(argv, {}, always, "/cache/seed.db")).toEqual(argv);
  });

  it("does not seed when DAG_CHECK_NO_SEED is set or no seed file exists yet", () => {
    expect(seedArgs(["--json"], { DAG_CHECK_NO_SEED: "1" }, always, "/cache/seed.db")).toEqual(["--json"]);
    expect(seedArgs(["--json"], {}, () => false, "/cache/seed.db")).toEqual(["--json"]);
  });

  it("does not seed when the schema version is unknown for want of a build", () => {
    expect(seedArgs(["--json"], {}, always, null)).toEqual(["--json"]);
  });
});

describe("seedKeep", () => {
  it("keeps several trees in the shared machine seed and one head with its baseline in any other", () => {
    expect(seedKeep(machineSeedPath(5))).toBeGreaterThan(2);
    expect(seedKeep(path.join(tmpdir(), "graph.db"))).toBe(2);
  });
});

describe("machineSeedPath", () => {
  it("names one seed per schema version, beside the lock by default", () => {
    expect(machineSeedPath(4, "/cache")).toBe("/cache/dag-check-seed.v4.db");
    expect(machineSeedPath(5, "/cache")).toBe("/cache/dag-check-seed.v5.db");
    expect(path.dirname(machineSeedPath(5))).toBe(path.dirname(DEFAULT_LOCK_DIR));
  });

  it.each([undefined, 0, "5", 1.5])("refuses the schema version %s rather than share a seed", (version) => {
    expect(() => machineSeedPath(version, "/cache")).toThrow(/schema version/);
  });
});

describe.skipIf(!existsSync(ENTRY))("machineSeed (needs pnpm build for code-graph's dist)", () => {
  it("is keyed by the schema version of the built code-graph", async () => {
    const { SCHEMA_VERSION } = await import(ENTRY.href);
    expect(machineSeed()).toBe(machineSeedPath(SCHEMA_VERSION));
  });

  it("is null in a tree with no build", () => {
    expect(machineSeed(path.join(scratchDir(), "missing.js"))).toBeNull();
  });
});

describe("asking for the seed while verify:changed plans, before the build", () => {
  function fixtureDist(source) {
    const entry = path.join(scratchDir(), "index.mjs");
    writeFileSync(entry, source);
    return entry;
  }

  it("answers no seed for a dist that cannot be loaded, so the plan still reaches the build step", () => {
    const entry = fixtureDist('export * from "./missing-dependency.mjs";\n');
    expect(machineSeed(entry)).toBeNull();
  });

  it("leaves the dist unloaded, so a later import sees what the build wrote", () => {
    const entry = fixtureDist("export const SCHEMA_VERSION = 4;\n");
    // A real node process: vitest's own module cache is not the one the planning process would poison.
    const script = `
      const [seedModule, entry] = process.argv.slice(1);
      const { writeFileSync } = await import("node:fs");
      const { pathToFileURL } = await import("node:url");
      const { machineSeed } = await import(seedModule);
      const planned = machineSeed(entry);
      writeFileSync(entry, "export const SCHEMA_VERSION = 5;\\n");
      const built = await import(pathToFileURL(entry).href);
      console.log(planned.endsWith(".v4.db"), built.SCHEMA_VERSION);
    `;
    const seedModule = new URL("./dag-check-seed.mjs", import.meta.url).href;

    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script, seedModule, entry], { encoding: "utf8" });

    expect(out.trim()).toBe("true 5");
  });
});

describe("seeds of several schema versions", () => {
  function cache() {
    const dir = scratchDir();
    const workDb = path.join(scratchDir(), "graph.db");
    const write = (version, text) => {
      writeFileSync(workDb, text);
      return refreshSeed({ workDb, seedPath: machineSeedPath(version, dir), code: 0 });
    };
    const read = (version) => readFileSync(machineSeedPath(version, dir), "utf8");
    return { dir, write, read, files: () => readdirSync(dir).sort() };
  }

  it("keeps two versions side by side, neither rewriting the other", () => {
    const { write, read } = cache();
    write(4, "schema four");
    write(5, "schema five");
    expect(read(4)).toBe("schema four");
    write(4, "schema four again");
    expect(read(5)).toBe("schema five");
    expect(read(4)).toBe("schema four again");
  });

  it("keeps the newest three versions, comparing them as numbers", () => {
    const { write, files } = cache();
    for (const version of [8, 9, 10, 11]) write(version, "g");
    expect(files()).toEqual(["dag-check-seed.v10.db", "dag-check-seed.v11.db", "dag-check-seed.v9.db"]);
  });

  it("never evicts the version just written, even the oldest", () => {
    const { write, files } = cache();
    for (const version of [5, 6, 7, 4]) write(version, "g");
    expect(files()).toEqual(["dag-check-seed.v4.db", "dag-check-seed.v6.db", "dag-check-seed.v7.db"]);
  });

  it("leaves files that are not seeds alone", () => {
    const { dir, write, files } = cache();
    writeFileSync(path.join(dir, "dag-check-seed.v1.db.tmp-9"), "another run's copy");
    for (const version of [2, 3, 4, 5]) write(version, "g");
    expect(files()).toContain("dag-check-seed.v1.db.tmp-9");
  });

  it("deletes the unversioned seed when the first versioned one is written, and ignores it afterwards", () => {
    const { dir, write, files } = cache();
    const legacy = path.join(dir, "dag-check-seed.db");
    writeFileSync(legacy, "old");
    write(5, "g");
    expect(files()).toEqual(["dag-check-seed.v5.db"]);
    writeFileSync(legacy, "rewritten by an older checkout");
    write(5, "g2");
    expect(readFileSync(legacy, "utf8")).toBe("rewritten by an older checkout");
  });

  it("evicts nothing after a run whose graph may be partial", () => {
    const { dir, write, files } = cache();
    writeFileSync(path.join(dir, "dag-check-seed.db"), "old");
    expect(refreshSeed({ workDb: "/unused", seedPath: machineSeedPath(5, dir), code: 2 })).toBe(false);
    expect(files()).toEqual(["dag-check-seed.db"]);
    write(5, "g");
    expect(files()).toEqual(["dag-check-seed.v5.db"]);
  });
});

describe("refreshSeed", () => {
  function finishedRun() {
    const dir = scratchDir();
    const workDb = path.join(dir, "graph.db");
    const seedPath = path.join(dir, "seed.db");
    writeFileSync(workDb, "new graph");
    writeFileSync(seedPath, "old graph");
    return { dir, workDb, seedPath };
  }

  it.each([0, 1])("replaces the seed after exit %i and leaves no temp file", (code) => {
    const { dir, workDb, seedPath } = finishedRun();
    expect(refreshSeed({ workDb, seedPath, code })).toBe(true);
    expect(readFileSync(seedPath, "utf8")).toBe("new graph");
    expect(readdirSync(dir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });

  it.each([2, 75, null])("keeps the old seed after exit %s, whose graph may be partial", (code) => {
    const { dir, workDb, seedPath } = finishedRun();
    expect(refreshSeed({ workDb, seedPath, code })).toBe(false);
    expect(readFileSync(seedPath, "utf8")).toBe("old graph");
    expect(readdirSync(dir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });
});

function gitIn(dir, ...args) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir });
}

function fixtureRepo() {
  const dir = scratchDir();
  gitIn(dir, "init", "-q");
  mkdirSync(path.join(dir, "packages/src"), { recursive: true });
  for (const name of ["a", "b", "c"]) writeFileSync(path.join(dir, `packages/src/${name}.ts`), `export const ${name} = 1;\n`);
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-qm", "x");
  return dir;
}

/** What indexUnderLock does: start from the seed seedArgs names, index, refresh the seed from the finished graph. */
async function seededIndex(graph, root, seedPath) {
  const workDb = path.join(scratchDir(), "graph.db");
  const seed = seedDbPath(seedArgs([], {}, existsSync, seedPath));
  if (seed) copyFileSync(seed, workDb);
  const store = graph.openCodeGraph(workDb);
  const run = await graph.indexPaths(store, { paths: [path.join(root, "packages")], ref: "head", computeChurn: false });
  store.close();
  refreshSeed({ workDb, seedPath, code: 0 });
  return run;
}

describe.skipIf(!existsSync(ENTRY))("a seeded index (needs pnpm build for code-graph's dist)", () => {
  it("reuses every file a run in another worktree of the same repo indexed", async () => {
    const graph = await import(ENTRY.href);
    const repo = fixtureRepo();
    const other = path.join(scratchDir(), "other");
    gitIn(repo, "worktree", "add", "-q", "--detach", other);
    const seedPath = path.join(scratchDir(), "seed.db");

    const cold = await seededIndex(graph, repo, seedPath);
    const warm = await seededIndex(graph, other, seedPath);

    expect(cold.reused).toBe(0);
    expect(warm.reused).toBe(3);
  }, 60_000);
});

describe("retrying a seeded index that ran out of memory", () => {
  const setup = (results) => {
    const calls = [];
    const logs = [];
    let cleared = 0;
    const runWorker = async (argv) => {
      calls.push(argv);
      return results.shift();
    };
    return { calls, logs, cleared: () => cleared, run: (argv, deferCold, seeded) => runWithColdRetry({ argv, runWorker, clearWork: () => cleared++, log: (m) => logs.push(m), deferCold, ...(seeded === undefined ? {} : { seeded }) }) };
  };

  it("runs once more without the seed and returns that run's exit code", async () => {
    const t = setup([{ code: 2, heapAbort: true }, { code: 0, heapAbort: false }]);
    const code = await t.run(["--json", "--seed-db", "/seed.db"]);
    expect(code).toBe(0);
    expect(t.calls).toEqual([["--json", "--seed-db", "/seed.db"], ["--json"]]);
    expect(t.cleared()).toBe(1);
    expect(t.logs).toHaveLength(1);
  });

  it("defers instead of retrying cold when the caller forbids a cold index", async () => {
    const t = setup([{ code: 2, heapAbort: true }, { code: 0, heapAbort: false }]);
    const code = await t.run(["--json", "--seed-db", "/seed.db"], true);
    expect(code).toBe(COLD_DEFERRED_EXIT_CODE);
    expect(t.logs.join("\n")).toContain("run pnpm dag:check to rebuild the seed");
    expect(t.calls).toHaveLength(1);
    expect(t.cleared()).toBe(0);
  });

  it("does not retry an unseeded run that ran out of memory", async () => {
    const t = setup([{ code: 2, heapAbort: true }]);
    expect(await t.run(["--json"])).toBe(2);
    expect(t.calls).toHaveLength(1);
  });

  it("does not retry a seeded run that failed for another reason", async () => {
    const t = setup([{ code: 1, heapAbort: false }]);
    expect(await t.run(["--seed-db", "/seed.db"])).toBe(1);
    expect(t.calls).toHaveLength(1);
  });

  it("retries cold from plain argv when the caller names the seed it copied", async () => {
    const t = setup([{ code: 2, heapAbort: true }, { code: 0, heapAbort: false }]);
    const code = await t.run(["--json"], false, true);
    expect(code).toBe(0);
    expect(t.calls).toEqual([["--json"], ["--json"]]);
    expect(t.cleared()).toBe(1);
  });

  it("stops after one retry", async () => {
    const t = setup([{ code: 2, heapAbort: true }, { code: 2, heapAbort: true }]);
    expect(await t.run(["--seed-db", "/seed.db"])).toBe(2);
    expect(t.calls).toHaveLength(2);
  });
});

describe("opening a seeded work graph", () => {
  it("falls back to an empty graph when the seed is not a usable database", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dead-seed-"));
    const db = path.join(dir, "graph.db");
    writeFileSync(db, "not a sqlite database, a seed cut short");
    const graph = await import(ENTRY.href);
    const store = openSeededWorkGraph(graph, db);
    try {
      expect(store.listSnapshots({ limit: 1 })).toEqual([]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("closes a store that opens but fails to list snapshots before removing the db files", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dead-seed-"));
    const db = path.join(dir, "graph.db");
    const events = [];
    const opened = { listSnapshots: () => { throw new Error("schema mismatch"); }, close: () => events.push(existsSync(db) ? "close-with-db-present" : "close-after-removal") };
    const graph = { openCodeGraph: () => { if (events.length === 0 && !existsSync(`${db}.opened`)) { writeFileSync(db, "seed"); writeFileSync(`${db}.opened`, ""); return opened; } return { listSnapshots: () => [] }; } };
    try {
      const store = openSeededWorkGraph(graph, db);
      expect(events).toEqual(["close-with-db-present"]);
      expect(existsSync(db)).toBe(false);
      expect(store.listSnapshots()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("clears the commit of every snapshot in a usable seed", async () => {
    const graph = await import(ENTRY.href);
    const dir = mkdtempSync(path.join(tmpdir(), "dead-seed-"));
    dirs.push(dir);
    const db = path.join(dir, "graph.db");
    const seed = graph.openCodeGraph(db);
    seed.db.prepare("UPDATE snapshot SET commit_hash = 'abc'").run();
    seed.close();
    const store = openSeededWorkGraph(graph, db);
    try {
      expect(store.db.prepare("SELECT COUNT(*) AS n FROM snapshot WHERE commit_hash IS NOT NULL").get().n).toBe(0);
    } finally {
      store.close();
    }
  });

  it("refuses the cold fallback when a verify:changed run over the budget forbids it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dead-seed-"));
    const db = path.join(dir, "graph.db");
    writeFileSync(db, "not a sqlite database, a seed cut short");
    const graph = await import(ENTRY.href);
    try {
      let thrown;
      try {
        openSeededWorkGraph(graph, db, { deferCold: true });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(ColdFallbackDeferred);
      expect(thrown.message).toContain("run pnpm dag:check to rebuild the seed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
