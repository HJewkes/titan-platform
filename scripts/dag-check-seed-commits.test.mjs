import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSeededWorkGraph } from "./dag-check-seed.mjs";

const ENTRY = new URL("../packages/code-graph/dist/index.js", import.meta.url);
const dirs = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe.skipIf(!existsSync(ENTRY))("opening a seed that holds commits (needs pnpm build for code-graph's dist)", () => {
  it("clears the commit of every snapshot in a usable seed", async () => {
    const graph = await import(ENTRY.href);
    const dir = mkdtempSync(path.join(tmpdir(), "dag-check-seed-commits-"));
    dirs.push(dir);
    const db = path.join(dir, "graph.db");
    const seed = graph.openCodeGraph(db);
    seed.createSnapshot({ ref: "head", commitHash: "abc", indexVersion: "" });
    seed.close();

    const store = openSeededWorkGraph(graph, db);

    try {
      // The row must survive: an opener that gave up on the seed would also leave no commit behind.
      expect(store.db.prepare("SELECT ref, commit_hash FROM snapshot").all()).toEqual([{ ref: "head", commit_hash: null }]);
    } finally {
      store.close();
    }
  });
});
