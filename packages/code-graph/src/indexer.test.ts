import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { openDatabase } from "@titan-design/store-sqlite";
import { FIXTURE_TSCONFIG, fullIndexSnapshot, openTestStore, readSnapshot } from "./incremental.test-helpers.js";
import { indexPaths } from "./indexer.js";
import type { CodeGraphStore } from "./store.js";

const A_TS = "export const A = 1;\n";
const B_TS = `import { A } from "./a.js";
import * as nodePath from "node:path";

export function classify(n: number): string {
  if (n > A) return nodePath.sep;
  return "none";
}
`;
const INDEX_TS = 'export { classify } from "./b.js";\n';
const TSX = `export function List({ items, loading }: { items: string[]; loading: boolean }) {
  if (loading) return <span aria-busy="true" />;
  return (
    <>
      {items.length === 0 && <p>empty</p>}
      <ul>
        {items.map((item) => (
          <li key={item}>{item.length > 3 ? <b>{item}</b> : item}</li>
        ))}
      </ul>
    </>
  );
}

function count(items: string[]): number {
  return items.length;
}
`;
const GEN_MJS = `import { A } from "./a.js";

export function run(argv) {
  return argv.includes("--check") ? A : 0;
}
`;
const LEGACY_CJS = `function pad(text) {
  return text.padStart(4);
}

module.exports = { pad };
`;
const PY = `import json


def load(text):
    return json.loads(text)
`;

/** A fresh non-git tree, so ids root at the tree itself and git rename detection stays out. */
async function makeProject(): Promise<{ root: string; store: CodeGraphStore }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "code-graph-"));
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  await fs.writeFile(path.join(root, "src/a.ts"), A_TS);
  await fs.writeFile(path.join(root, "src/b.ts"), B_TS);
  await fs.writeFile(path.join(root, "src/index.ts"), INDEX_TS);
  return { root, store: openTestStore(path.join(root, "graph.sqlite3")) };
}

describe("indexPaths", () => {
  let root: string;
  let store: CodeGraphStore;

  beforeEach(async () => {
    ({ root, store } = await makeProject());
  });

  afterEach(async () => {
    store.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const index = () =>
    indexPaths(store, { paths: [root], ref: "wd", detectRenames: false, tsConfig: FIXTURE_TSCONFIG });

  // TP-729: loading the full TS lib per program is what timed these suites out under load.
  it("indexes under a fixture tsconfig that loads no TS lib or @types", async () => {
    const config = JSON.parse(await fs.readFile(FIXTURE_TSCONFIG, "utf8"));
    expect(config.compilerOptions).toMatchObject({ noLib: true, types: [] });
  });

  it("builds file, module, symbol, and external nodes with import edges", async () => {
    const result = await index();
    expect(result.files).toBe(3);
    const nodes = store.listNodes(result.snapshotId, { includeSymbols: true });
    expect(nodes.find((n) => n.id === "src/a.ts")).toMatchObject({ kind: "file", language: "typescript" });
    expect(nodes.find((n) => n.id === "src/index.ts")?.role).toBe("barrel");
    expect(nodes.map((n) => n.id)).toContain("src/a.ts#A");
    expect(nodes.find((n) => n.id === "node:path")).toMatchObject({ kind: "external" });

    const edges = store.listEdges(result.snapshotId);
    expect(edges).toContainEqual(
      expect.objectContaining({ srcId: "src/b.ts", dstId: "src/a.ts", kind: "imports" }),
    );
    expect(edges).toContainEqual(
      expect.objectContaining({ srcId: "src/index.ts", dstId: "src/b.ts", kind: "re-exports" }),
    );
  });

  it("computes source metrics at index time", async () => {
    const result = await index();
    const metrics = store.listMetrics(result.snapshotId);
    const loc = metrics.find((m) => m.nodeId === "src/b.ts" && m.name === "loc");
    expect(loc?.value).toBeGreaterThan(0);
    expect(metrics.some((m) => m.name === "fan_in" && m.nodeId === "src/a.ts")).toBe(true);
  });

  it("reuses every unchanged file on a second run", async () => {
    await index();
    const second = await index();
    expect(second.reused).toBe(3);
    expect(second.reparsed).toBe(0);
  });

  // 0.38.0 graphs hold pre-#4348 edges into built declaration files, so none of them may seed a run (TP-7192).
  it("reparses every file when the prior snapshot was stamped 0.38.0", async () => {
    const first = await index();
    const db = openDatabase(path.join(root, "graph.sqlite3"));
    db.prepare("UPDATE snapshot SET index_version = ? WHERE id = ?").run("0.38.0", first.snapshotId);
    db.close();

    const next = await index();

    expect(next.reused).toBe(0);
    expect(next.reparsed).toBe(3);
  });

  it("takes the structural tier for a cosmetic edit and re-extracts a real one", async () => {
    await index();

    await fs.writeFile(path.join(root, "src/b.ts"), `// a new comment\n${B_TS}`);
    const cosmetic = await index();
    expect(cosmetic.reparsed).toBe(1);
    expect(cosmetic.cosmetic).toBe(1);

    await fs.writeFile(path.join(root, "src/b.ts"), `${B_TS}export const extra = 2;\n`);
    const structural = await index();
    // The index.ts barrel re-exports only `classify` from b.ts and never names `extra`, so it stays reused (TP-3676).
    expect(structural.reparsed).toBe(1);
    expect(readSnapshot(store, structural.snapshotId)).toEqual(await fullIndexSnapshot(root));
    expect(structural.cosmetic).toBe(0);
    const symbols = store.listNodes(structural.snapshotId, { includeSymbols: true });
    expect(symbols.map((n) => n.id)).toContain("src/b.ts#extra");
  });

  it("re-extracts a file whose barrel changed membership rather than reusing it", async () => {
    await index();
    await fs.writeFile(path.join(root, "src/c.ts"), 'export { A } from "./a.js";\n');
    const after = await index();
    expect(after.files).toBe(4);
    expect(store.listNodes(after.snapshotId).map((n) => n.id)).toContain("src/c.ts");
  });

  it("computes a JSX component's complexity from a clean .tsx parse", async () => {
    await fs.writeFile(path.join(root, "src/List.tsx"), TSX);

    const result = await index();

    const metric = (nodeId: string, name: string) =>
      store.listMetrics(result.snapshotId).find((m) => m.nodeId === nodeId && m.name === name)?.value;
    expect(metric("src/List.tsx", "function_count")).toBe(2);
    expect(metric("src/List.tsx#List", "symbol_cyclomatic")).toBe(4);
    expect(metric("src/List.tsx#count", "symbol_cyclomatic")).toBe(1);
  });

  // TP-4161: each case goes red if its extension is dropped from code-parser's typescript filter.
  it("indexes a .mjs script's symbols and its import of a .ts module", async () => {
    await fs.writeFile(path.join(root, "src/gen.mjs"), GEN_MJS);

    const result = await index();

    const nodes = store.listNodes(result.snapshotId, { includeSymbols: true });
    expect(nodes.find((n) => n.id === "src/gen.mjs")).toMatchObject({ kind: "file", language: "typescript" });
    expect(nodes.map((n) => n.id)).toContain("src/gen.mjs#run");
    expect(store.listEdges(result.snapshotId)).toContainEqual(
      expect.objectContaining({ srcId: "src/gen.mjs", dstId: "src/a.ts", kind: "imports" }),
    );
  });

  it("indexes a .cjs module's function symbol", async () => {
    await fs.writeFile(path.join(root, "src/legacy.cjs"), LEGACY_CJS);

    const result = await index();

    const nodes = store.listNodes(result.snapshotId, { includeSymbols: true });
    expect(nodes.find((n) => n.id === "src/legacy.cjs")).toMatchObject({ kind: "file", language: "typescript" });
    expect(nodes.map((n) => n.id)).toContain("src/legacy.cjs#pad");
  });

  it("links a co-located test to its source (linked_test_count)", async () => {
    await fs.writeFile(path.join(root, "src/calc.ts"), "export const add = (a: number, b: number) => a + b;\n");
    await fs.writeFile(path.join(root, "src/calc.test.ts"), 'import { add } from "./calc.js";\nadd(1, 2);\n');
    const result = await index();
    const metrics = store.listMetrics(result.snapshotId);
    const count = metrics.find((m) => m.nodeId === "src/calc.ts" && m.name === "linked_test_count");
    expect(count?.value).toBe(1);
    // The metric is keyed on the source, never the test file itself.
    const onTest = metrics.some((m) => m.nodeId === "src/calc.test.ts" && m.name === "linked_test_count");
    expect(onTest).toBe(false);
  });

  it("gives abstract classes and generators symbol nodes with line spans", async () => {
    const src = [
      "abstract class Shape {}",
      "function* walk() { yield 1; }",
      "const pairs = function* () { yield 2; };",
      "",
    ].join("\n");
    await fs.writeFile(path.join(root, "src/forms.ts"), src);
    const result = await index();

    const nodes = new Map(store.listNodes(result.snapshotId, { includeSymbols: true }).map((n) => [n.id, n]));
    expect(nodes.get("src/forms.ts#Shape")?.attrs).toMatchObject({ startLine: 1 });
    expect(nodes.get("src/forms.ts#walk")?.attrs).toMatchObject({ startLine: 2 });
    expect(nodes.get("src/forms.ts#pairs")?.attrs).toMatchObject({ startLine: 3 });
  });

  it("indexes a Python file into nodes and edges", async () => {
    await fs.writeFile(path.join(root, "src/loader.py"), PY);
    await fs.writeFile(path.join(root, "src/util.py"), "def helper():\n    return 1\n");
    await fs.writeFile(
      path.join(root, "src/app.py"),
      "from util import helper\n\n\ndef main():\n    return helper()\n",
    );
    const result = await index();

    const nodes = store.listNodes(result.snapshotId, { includeSymbols: true });
    expect(nodes.find((n) => n.id === "src/loader.py")).toMatchObject({ kind: "file", language: "python" });
    expect(nodes.map((n) => n.id)).toContain("src/loader.py#load");
    expect(nodes.find((n) => n.id === "python:json")).toMatchObject({ kind: "external" });

    const edges = store.listEdges(result.snapshotId);
    expect(edges).toContainEqual(
      expect.objectContaining({ srcId: "src/app.py", dstId: "src/util.py", kind: "imports" }),
    );
  });

  it("gives a .ts and a .py file with the same stem a module each, in its own language", async () => {
    await fs.writeFile(path.join(root, "src/sample.ts"), A_TS);
    await fs.writeFile(path.join(root, "src/sample.py"), PY);
    const result = await index();

    const nodes = new Map(store.listNodes(result.snapshotId).map((n) => [n.id, n]));
    const tsFile = nodes.get("src/sample.ts");
    const pyFile = nodes.get("src/sample.py");
    expect(tsFile?.parentId).not.toBe(pyFile?.parentId);
    expect(nodes.get(tsFile!.parentId!)).toMatchObject({ kind: "module", language: "typescript", parentId: "src" });
    expect(nodes.get(pyFile!.parentId!)).toMatchObject({ kind: "module", language: "python", parentId: "src" });
  });
});
