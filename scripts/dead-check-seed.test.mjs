import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { machineSeedPath } from "./dag-check-seed.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = new URL("../packages/code-graph/dist/index.js", import.meta.url);
const SPAWN_TIMEOUT = 60_000;

const SOURCES = {
  "packages/a/package.json": '{ "name": "a", "exports": { ".": "./dist/index.js" } }',
  "packages/a/src/index.ts": 'export { first } from "./first.js";\nexport { second } from "./second.js";\n',
  "packages/a/src/first.ts": 'import { b } from "../../b/src/index.js";\nimport { helper } from "./helper.js";\nexport const first = () => helper() + b;\n',
  "packages/a/src/second.ts": 'import { b } from "../../b/src/index.js";\nexport const second = () => b;\n',
  "packages/a/src/helper.ts": "export const helper = () => 1;\n",
  "packages/b/package.json": '{ "name": "b", "exports": { ".": "./dist/index.js" } }',
  "packages/b/src/index.ts": "export const b = 1;\n",
};
const PLANTED = { "packages/a/src/helper.ts": `${SOURCES["packages/a/src/helper.ts"]}export const planted = 2;\n` };
const HELPER_DROPPED = { "packages/a/src/first.ts": 'import { b } from "../../b/src/index.js";\nexport const first = () => b;\n' };

const dirs = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function scratchDir() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "dead-check-seed-")));
  dirs.push(dir);
  return dir;
}

function write(root, sources) {
  for (const [rel, text] of Object.entries(sources)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
}

/** A repo of two packages running its own copy of the real scripts, since the check judges the tree its script sits in. */
function fixtureRepo() {
  const root = scratchDir();
  execFileSync("git", ["init", "-q"], { cwd: root });
  write(root, SOURCES);
  mkdirSync(path.join(root, "scripts"));
  for (const name of readdirSync(path.join(REPO, "scripts"))) {
    if (name.endsWith(".mjs") && !name.endsWith(".test.mjs")) copyFileSync(path.join(REPO, "scripts", name), path.join(root, "scripts", name));
  }
  symlinkSync(path.join(REPO, "packages/code-graph"), path.join(root, "packages/code-graph"));
  symlinkSync(path.join(REPO, "node_modules"), path.join(root, "node_modules"));
  return root;
}

/** Adds a whole-repo snapshot of the tree as it stands to the machine seed under `home`, as dag:check does. */
async function addToSeed(root, home, indexVersion) {
  const graph = await import(ENTRY.href);
  const seedPath = machineSeedPath(graph.SCHEMA_VERSION, path.join(home, ".cache/titan-platform"));
  const store = graph.openCodeGraph(seedPath);
  const { snapshotId } = await graph.indexPaths(store, { paths: ["packages/a", "packages/b"].map((dir) => path.join(root, dir)), ref: "head", computeChurn: false });
  if (indexVersion) store.db.prepare("UPDATE snapshot SET index_version = ? WHERE id = ?").run(indexVersion, snapshotId);
  store.close();
  return seedPath;
}

function deadCheck(root, home, extraEnv = {}) {
  const env = { ...process.env, HOME: home, ...extraEnv };
  delete env.BASE_REF;
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(root, "scripts/dead-code-check.mjs"), "--paths=packages/a"], { env, encoding: "utf8" });
  return { status, stdout, stderr };
}

const reuse = (run) => /\((.* re-parsed, .* reused)\)/.exec(run.stderr)?.[1];

describe.skipIf(!existsSync(ENTRY))("a --paths dead:check seeded from a whole-repo graph (needs pnpm build for code-graph's dist)", () => {
  async function seeded(change) {
    const root = fixtureRepo();
    const home = scratchDir();
    const seedPath = await addToSeed(root, home);
    write(root, change);
    return { root, home, seedPath };
  }

  it("re-parses only the changed file, not every file that imports a package outside the scope", async () => {
    const { root, home } = await seeded({ "packages/a/src/helper.ts": "export const helper = () => 2;\n" });

    expect(reuse(deadCheck(root, home))).toBe("1 re-parsed, 3 reused");
  }, SPAWN_TIMEOUT);

  it("reports an unused export planted in a changed file, as a cold run does", async () => {
    const { root, home } = await seeded(PLANTED);

    const run = deadCheck(root, home);

    expect(run.stderr).toContain("seeded the graph from");
    expect(run.stdout).toContain("NEW    `planted` in `packages/a/src/helper.ts`");
    expect(run.status).toBe(1);
    expect(run.stdout).toBe(deadCheck(root, home, { DAG_CHECK_NO_SEED: "1" }).stdout);
  }, SPAWN_TIMEOUT);

  it("reports an unchanged file's export once its only importer stops using it, as a cold run does", async () => {
    const { root, home } = await seeded(HELPER_DROPPED);

    const run = deadCheck(root, home);

    expect(run.stderr).toContain("seeded the graph from");
    expect(run.stdout).toContain("NEW    `helper` in `packages/a/src/helper.ts`");
    expect(run.status).toBe(1);
    expect(run.stdout).toBe(deadCheck(root, home, { DAG_CHECK_NO_SEED: "1" }).stdout);
  }, SPAWN_TIMEOUT);

  it("reuses the snapshot closest to the tree, not the newest", async () => {
    const { root, home } = await seeded({ ...PLANTED, ...HELPER_DROPPED });
    await addToSeed(root, home);
    write(root, SOURCES);

    expect(reuse(deadCheck(root, home))).toBe("0 re-parsed, 4 reused");
  }, SPAWN_TIMEOUT);

  it("leaves the shared seed as it was, with no sidecar file beside it", async () => {
    const { root, home, seedPath } = await seeded(PLANTED);
    const before = readFileSync(seedPath);

    const run = deadCheck(root, home);

    expect(run.stderr).toContain("seeded the graph from");
    expect(readFileSync(seedPath).equals(before)).toBe(true);
    expect(readdirSync(path.dirname(seedPath)).filter((name) => name.startsWith("dag-check-seed"))).toEqual([path.basename(seedPath)]);
  }, SPAWN_TIMEOUT);

  it("indexes cold when another index version wrote every snapshot, or defers when that is forbidden", async () => {
    const root = fixtureRepo();
    const home = scratchDir();
    await addToSeed(root, home, "0.0.1");
    write(root, PLANTED);

    const cold = deadCheck(root, home);
    const deferred = deadCheck(root, home, { DEAD_CHECK_DEFER_COLD: "1" });

    expect(cold.stdout).toContain("NEW    `planted`");
    expect(reuse(cold)).toBe("4 re-parsed, 0 reused");
    expect(deferred.status).toBe(76);
  }, SPAWN_TIMEOUT);

  it("indexes cold when the seed is not a usable database", async () => {
    const { root, home, seedPath } = await seeded(PLANTED);
    writeFileSync(seedPath, "not a sqlite database, a seed cut short");

    const run = deadCheck(root, home);

    expect(run.stderr).toContain("seed graph unusable");
    expect(run.stdout).toContain("NEW    `planted`");
  }, SPAWN_TIMEOUT);
});
