// A machine-wide warm graph for local dag:check runs, beside the lock (TP-2695 c). Code-graph file ids are repo-relative,
// so a graph any worktree indexed lets the next holder re-parse only the files that differ.
// There is one seed per database schema version: a tree cannot open a newer schema, so sharing one file made trees evict each other.
// Readers and writers hold dag-check lock slots, possibly several at once; tmp+rename means a reader copies a whole seed, old or new,
// and a killed refresh leaves no partial one. Concurrent refreshes race harmlessly: the last finished graph wins.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_LOCK_DIR } from "./dag-check-lock.mjs";

const SEED_DIR = path.dirname(DEFAULT_LOCK_DIR);
const SEED_NAME = /^dag-check-seed\.v(\d+)\.db$/;
const UNVERSIONED_SEED = "dag-check-seed.db";
const SEED_VERSIONS_KEPT = 3;
const CODE_GRAPH_ENTRY = fileURLToPath(new URL("../packages/code-graph/dist/index.js", import.meta.url));

export function machineSeedPath(schemaVersion, dir = SEED_DIR) {
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) throw new Error(`no code-graph schema version to key the seed by: ${schemaVersion}`);
  return path.join(dir, `dag-check-seed.v${schemaVersion}.db`);
}

// Run in a child: loaded here, verify:changed's planner would hold the pre-build module for the LOC step that follows its build.
const PRINT_SCHEMA_VERSION = "process.stdout.write(String((await import(process.argv[1])).SCHEMA_VERSION))";
const SCHEMA_READ_TIMEOUT_MS = 60_000;

/** This tree's seed, keyed by the built code-graph that will open it; null before a build or when that build does not load. */
export function machineSeed(entry = CODE_GRAPH_ENTRY) {
  if (!existsSync(entry)) return null;
  const args = ["--input-type=module", "-e", PRINT_SCHEMA_VERSION, pathToFileURL(entry).href];
  const read = spawnSync(process.execPath, args, { encoding: "utf8", timeout: SCHEMA_READ_TIMEOUT_MS });
  const version = Number(read.stdout);
  return read.status === 0 && Number.isInteger(version) && version > 0 ? machineSeedPath(version) : null;
}

/**
 * Snapshots a seeded graph keeps for the next run. CI's cache holds one tree's head and its baseline. The machine seed
 * is shared by every worktree and overwritten by whichever run finishes last, so it keeps several recent trees: the
 * indexer reuses whichever matches the tree best, and a worktree's own last run survives a few runs elsewhere (TP-4398).
 */
export function seedKeep(seedPath) {
  return SEED_NAME.test(path.basename(seedPath)) ? 8 : 2;
}

/** verify:changed sets this on a dead:check run past its file budget: a cold index there is CI's job, not the local run's. */
export const DEFER_COLD_ENV = "DEAD_CHECK_DEFER_COLD";
/** dead:check's exit when DEFER_COLD_ENV forbade the cold index it would otherwise have fallen back to. */
export const COLD_DEFERRED_EXIT_CODE = 76;

/** True when this run owns the machine seed: no explicit --seed-db (CI keeps its own cache) and no opt-out. */
export function usesMachineSeed(argv, env) {
  return !argv.includes("--seed-db") && !env.DAG_CHECK_NO_SEED;
}

/** argv with `--seed-db <seedPath>` appended when this run uses the machine seed and one exists. */
export function seedArgs(argv, env, exists, seedPath) {
  return usesMachineSeed(argv, env) && seedPath && exists(seedPath) ? [...argv, "--seed-db", seedPath] : argv;
}

/** Keeps the seed just written and the highest other versions; the unversioned seed goes with the first versioned one. */
function evictSeeds(seedPath, isFirst) {
  const dir = path.dirname(seedPath);
  const version = (name) => Number(SEED_NAME.exec(name)[1]);
  const others = readdirSync(dir).filter((name) => SEED_NAME.test(name) && name !== path.basename(seedPath));
  const stale = others.sort((a, b) => version(b) - version(a)).slice(SEED_VERSIONS_KEPT - 1);
  if (isFirst) stale.push(UNVERSIONED_SEED);
  for (const name of stale) rmSync(path.join(dir, name), { force: true });
}

/** Replaces the seed with a finished graph; exit 2 (an OOM or a crash) may have left a partial graph and keeps the old seed. */
export function refreshSeed({ workDb, seedPath, code }) {
  if (!seedPath || (code !== 0 && code !== 1)) return false;
  const isVersioned = SEED_NAME.test(path.basename(seedPath));
  const isFirst = isVersioned && !readdirSync(path.dirname(seedPath)).some((name) => SEED_NAME.test(name));
  const tmp = `${seedPath}.tmp-${process.pid}`;
  try {
    copyFileSync(workDb, tmp);
    renameSync(tmp, seedPath);
    if (isVersioned) evictSeeds(seedPath, isFirst);
    return true;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Runs the indexer; when it hits the heap cap on a seeded graph, clears the work dir and runs it once more cold.
 * A seed carries every snapshot it ever held, so it can need more heap than the cold index it speeds up.
 * `seeded` names a seed the caller copied itself, so no --seed-db marker has to ride in argv.
 */
export async function runWithColdRetry({ argv, runWorker, clearWork, log, deferCold = false, seeded = argv.includes("--seed-db") }) {
  const first = await runWorker(argv);
  if (!first.heapAbort || !seeded) return first.code;
  if (deferCold) {
    log("seeded index ran out of memory; not retrying cold, deferred to CI (run pnpm dag:check to rebuild the seed)");
    return COLD_DEFERRED_EXIT_CODE;
  }
  log("seeded index ran out of memory; retrying once without the seed");
  clearWork();
  const at = argv.indexOf("--seed-db");
  const cold = at === -1 ? argv : [...argv.slice(0, at), ...argv.slice(at + 2)];
  return (await runWorker(cold)).code;
}

/** Thrown by the seeded opener when DEFER_COLD_ENV forbade the cold index it would have fallen back to. */
export class ColdFallbackDeferred extends Error {}

/** Removes a graph database with its WAL and shared-memory sidecars. */
export function removeDb(dbPath) {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
}

/**
 * A seeded snapshot may feed the reuse basis but never snapshot identity: with a commit it becomes the alias base
 * of the head index, so rename aliases (and the baseline's carry-over) would differ from a cold run's.
 */
export function forgetSeedCommits(store) {
  store.db.prepare("UPDATE snapshot SET commit_hash = NULL").run();
}

/**
 * Opens the work graph a seed was copied to. A seed written by another schema or truncated mid-save costs a cold index,
 * never a failed check: the half-opened store is closed, its files removed, and an empty graph opened (or, with
 * deferCold, ColdFallbackDeferred thrown). A usable seed has its snapshot commits cleared.
 */
export function openSeededWorkGraph(graph, dbPath, { deferCold = false } = {}) {
  let store;
  try {
    store = graph.openCodeGraph(dbPath);
    store.listSnapshots({ limit: 1 });
    forgetSeedCommits(store);
    return store;
  } catch (err) {
    console.error(`seed graph unusable, indexing cold: ${err instanceof Error ? err.message : String(err)}`);
    // A db that opens but fails to read is still held open; its files must not be removed under it.
    store?.close();
    removeDb(dbPath);
    if (deferCold) throw new ColdFallbackDeferred("seed graph unusable; cold index deferred to CI (run pnpm dag:check to rebuild the seed)");
    return graph.openCodeGraph(dbPath);
  }
}
