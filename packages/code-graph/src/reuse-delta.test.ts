import { describe, expect, it } from "vitest";
import type { ReuseBasis } from "./incremental.js";
import { computeDeltaAffected } from "./reuse-delta.js";
import type { GraphEdge } from "./types.js";

describe("membership delta for a root-level directory import", () => {
  it('marks a root file importing "." as affected when index.ts is added beside index.tsx', () => {
    const edge: GraphEdge = { kind: "imports", srcId: "a.ts", dstId: "index.tsx", attrs: { specifier: "." } };
    const basis: ReuseBasis = {
      snapshotId: 1,
      fingerprints: new Map([["a.ts", "1"], ["index.tsx", "2"]]),
      structuralHashes: new Map(),
      nodesById: new Map(),
      edgesBySrc: new Map([["a.ts", [edge]]]),
      sourceMetricsByFile: new Map(),
      symbolsByFile: new Map(),
    };

    const affected = computeDeltaAffected(basis, new Set(["a.ts", "index.tsx", "index.ts"]));

    expect([...affected]).toEqual(["a.ts"]);
  });
});
