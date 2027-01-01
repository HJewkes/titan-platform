import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { parseFile } from "@titan-design/code-parser";
import type { GraphEdge } from "../types.js";
import { TsMorphGraphExtractor } from "./ts-morph-extractor.js";

const APP = 'import { hello } from "@x/lib";\nexport function run() {\n  return hello();\n}\n';
const HELLO = "export function hello() {\n  return 1;\n}\n";
const HELLO_TYPES = "export declare function hello(): number;\n";

interface Layout {
  types: string;
  emitted: string;
  source: string;
  compilerOptions?: Record<string, string>;
  nestedManifest?: string;
}

describe("imports of a workspace package's built types", () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "code-graph-built-output-")));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function write(rel: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), content);
  }

  async function edgesFrom(layout: Layout): Promise<GraphEdge[]> {
    await write("packages/lib/package.json", JSON.stringify({ name: "@x/lib", type: "module", types: layout.types }));
    if (layout.compilerOptions) {
      await write("packages/lib/tsconfig.json", JSON.stringify({ compilerOptions: layout.compilerOptions }));
    }
    if (layout.nestedManifest) await write(layout.nestedManifest, JSON.stringify({ type: "module" }));
    await write(`packages/lib/${layout.emitted}`, HELLO_TYPES);
    await write(`packages/lib/${layout.source}`, HELLO);
    await write("packages/app/src/main.ts", APP);
    await fs.mkdir(path.join(root, "node_modules/@x"), { recursive: true });
    await fs.symlink(path.join(root, "packages/lib"), path.join(root, "node_modules/@x/lib"));
    const parsed = await parseFile(APP, path.join(root, "packages/app/src/main.ts"), "typescript");
    return new TsMorphGraphExtractor({ repoRoot: root }).extract(parsed)[0]!.edges;
  }

  it.each<[string, Layout, string]>([
    [
      "an outDir named by the tsconfig",
      { types: "./build/index.d.ts", emitted: "build/index.d.ts", source: "src/index.ts", compilerOptions: { outDir: "build", rootDir: "src" } },
      "packages/lib/src/index.ts",
    ],
    [
      ".d.mts types",
      { types: "./dist/index.d.mts", emitted: "dist/index.d.mts", source: "src/index.mts" },
      "packages/lib/src/index.mts",
    ],
    [
      "a dist dir with no dirs named by a tsconfig",
      { types: "./dist/index.d.ts", emitted: "dist/index.d.ts", source: "src/index.ts" },
      "packages/lib/src/index.ts",
    ],
    [
      "a manifest inside the output dir",
      { types: "./dist/esm/index.d.ts", emitted: "dist/esm/index.d.ts", source: "src/esm/index.ts", nestedManifest: "packages/lib/dist/esm/package.json" },
      "packages/lib/src/esm/index.ts",
    ],
  ])("point at the source for %s", async (_label, layout, sourceId) => {
    const edges = await edgesFrom(layout);
    const targets = (kind: string) => edges.filter((e) => e.kind === kind).map((e) => e.dstId);

    expect(targets("imports")).toEqual([sourceId]);
    expect(targets("references")).toEqual([`${sourceId}#hello`]);
    expect(targets("calls")).toEqual([`${sourceId}#hello`]);
  });
});
