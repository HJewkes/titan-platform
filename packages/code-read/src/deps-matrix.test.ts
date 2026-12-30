import { EXIT } from "@titan-design/rpc-protocol";
import { describe, expect, it } from "vitest";
import { answer, edge, file, memorySource, snapshotInfo, symbol, type MemorySnapshot } from "./memory-source.js";
import type { CommandResult } from "./query/contract.js";
import { createQueryResolver } from "./query/resolver.js";

type Matrix = CommandResult<"deps.matrix">;

const BEFORE: MemorySnapshot = {
  info: snapshotInfo(1),
  nodes: [file("pkg/ui/a.ts"), file("pkg/core/x.ts"), file("pkg/old/gone.ts"), file("pkg/index.ts")],
  metrics: [],
  edges: [
    edge("pkg/ui/a.ts", "pkg/core/x.ts"),
    edge("pkg/index.ts", "pkg/ui/a.ts"),
    edge("pkg/old/gone.ts", "pkg/core/x.ts"),
  ],
};

const NOW: MemorySnapshot = {
  info: snapshotInfo(2),
  nodes: [
    file("pkg/ui/a.ts"),
    file("pkg/ui/deep/b.ts"),
    file("pkg/ui/a.test.ts", "test"),
    file("pkg/core/x.ts"),
    file("pkg/core/y.ts"),
    file("pkg/index.ts"),
    file("pkg/lonely.ts"),
    file("pkg-extra/z.ts"),
    symbol("pkg/core/x.ts", "run"),
    { id: "npm:zod", kind: "external", name: "zod", parentId: null, attrs: {} },
  ],
  metrics: [],
  edges: [
    // A heavy reference count on one edge is still one file-level edge.
    edge("pkg/ui/a.ts", "pkg/core/x.ts", "imports", 9),
    edge("pkg/ui/a.ts", "pkg/core/y.ts"),
    edge("pkg/ui/deep/b.ts", "pkg/core/x.ts"),
    edge("pkg/ui/a.test.ts", "pkg/core/x.ts"),
    edge("pkg/core/y.ts", "pkg/index.ts"),
    edge("pkg/index.ts", "pkg/core/x.ts", "re-exports"),
    edge("pkg/ui/a.ts", "pkg/ui/deep/b.ts"),
    edge("pkg/ui/a.ts", "pkg-extra/z.ts"),
    edge("pkg/ui/a.ts", "npm:zod"),
    edge("pkg/ui/a.ts", "pkg/core/x.ts#run", "references"),
    edge("pkg/ui/a.test.ts", "pkg/core/y.ts", "mocks"),
  ],
};

const OTHER_VERSION: MemorySnapshot = { ...BEFORE, info: snapshotInfo(3, "other", "0.13.0") };

const resolve = createQueryResolver(memorySource([NOW, BEFORE, OTHER_VERSION]));
const matrix = (args: object = {}): Matrix => answer(resolve)<Matrix>("deps.matrix", { scope: "pkg/", ...args });
const cells = (m: Matrix): unknown[] => m.edges.map((e) => [e.source, e.target, e.weight]);

describe("deps.matrix over a directory", () => {
  it("counts file-level import edges between children, leaving out edges inside a child or leaving the scope", () => {
    const result = matrix();

    expect(result).toMatchObject({ snapshotId: 2, scope: { id: "pkg/", kind: "directory" } });
    expect(result.edges).toEqual([
      { source: "pkg/core/", target: "pkg/index.ts", weight: 1 },
      { source: "pkg/index.ts", target: "pkg/core/", weight: 1 },
      { source: "pkg/ui/", target: "pkg/core/", weight: 4 },
    ]);
  });

  it("lists every child for the axis, one with no edges included, and no baseline fields", () => {
    const result = matrix();

    expect(result.children.map((c) => [c.id, c.kind])).toEqual([
      ["pkg/core/", "directory"], ["pkg/ui/", "directory"], ["pkg/index.ts", "file"], ["pkg/lonely.ts", "file"],
    ]);
    expect(Object.keys(result).sort()).toEqual(["children", "edges", "scope", "snapshotId"]);
  });

  it("defaults to the repo, whose children are the top directories", () => {
    const result = answer(resolve)<Matrix>("deps.matrix", {});

    expect(result.children.map((c) => c.id)).toEqual(["pkg-extra/", "pkg/"]);
    expect(cells(result)).toEqual([["pkg/", "pkg-extra/", 1]]);
  });

  it("takes a package root without its trailing slash", () => {
    expect(matrix({ scope: "pkg" })).toEqual(matrix());
  });

  it("narrows by edge kind and drops files of excluded roles", () => {
    expect(cells(matrix({ edge_kinds: ["re-exports"] }))).toEqual([["pkg/index.ts", "pkg/core/", 1]]);
    expect(cells(matrix({ exclude_roles: ["test"] }))).toContainEqual(["pkg/ui/", "pkg/core/", 3]);
  });

  it("fails DATAERR for a file or symbol scope and NOINPUT for an unknown one", () => {
    expect(resolve("deps.matrix", { scope: "pkg/index.ts" })).toMatchObject({ ok: false, code: EXIT.DATAERR });
    expect(resolve("deps.matrix", { scope: "pkg/core/x.ts#run" })).toMatchObject({ ok: false, code: EXIT.DATAERR });
    expect(resolve("deps.matrix", { scope: "nowhere/" })).toMatchObject({ ok: false, code: EXIT.NOINPUT });
  });
});

describe("deps.matrix against a baseline", () => {
  it("gives each pair its delta, keeping a pair whose edges are all gone at weight 0", () => {
    const result = matrix({ baseline: 1 });

    expect(result).toMatchObject({ baselineSnapshotId: 1, comparable: true });
    expect(result.edges).toEqual([
      { source: "pkg/core/", target: "pkg/index.ts", weight: 1, delta: 1 },
      { source: "pkg/index.ts", target: "pkg/core/", weight: 1, delta: 1 },
      { source: "pkg/index.ts", target: "pkg/ui/", weight: 0, delta: -1 },
      { source: "pkg/old/", target: "pkg/core/", weight: 0, delta: -1 },
      { source: "pkg/ui/", target: "pkg/core/", weight: 4, delta: 3 },
    ]);
  });

  it("names the children only the baseline holds, so every edge end is on an axis", () => {
    const result = matrix({ baseline: 1 });
    const axis = [...result.children, ...result.removedChildren!].map((c) => c.id);

    expect(result.removedChildren!.map((c) => c.id)).toEqual(["pkg/old/"]);
    expect(result.edges.flatMap((e) => [e.source, e.target]).filter((id) => !axis.includes(id))).toEqual([]);
  });

  it("counts everything as new when the baseline does not hold the scope", () => {
    const result = matrix({ scope: "", baseline: 1 });

    expect(result.edges).toEqual([{ source: "pkg/", target: "pkg-extra/", weight: 1, delta: 1 }]);
    expect(matrix({ scope: "pkg/ui/deep/", baseline: 1 })).toMatchObject({ edges: [], removedChildren: [] });
  });

  it("marks a baseline of another index version not comparable", () => {
    expect(matrix({ baseline: "other" })).toMatchObject({ baselineSnapshotId: 3, comparable: false });
  });
});
