import { z } from "zod";
import { BaselineFields, NodeRef, SnapshotRef } from "./schemas.js";

/** One filled cell: files under `source` import files under `target`. Both are child ids of the scope. */
export const DepsMatrixEdge = z.object({
  source: z.string(),
  target: z.string(),
  /** File-level edges from `source` into `target`; 0 only for a pair that had edges at the baseline and has none now. */
  weight: z.number().int(),
  /** `weight` minus the baseline's; present only with a baseline. A pair the baseline lacks counts as 0 there. */
  delta: z.number().int().optional(),
});

const depsMatrixArgs = z.object({
  snapshot: SnapshotRef.optional(),
  /** A directory id, or a package root with or without its trailing slash; "" is the repo. */
  scope: z.string().default(""),
  baseline: SnapshotRef.optional(),
  edge_kinds: z.array(z.string().min(1)).min(1).default(["imports", "re-exports"]),
  exclude_roles: z.array(z.string()).default([]),
});

const depsMatrixResult = z.object({
  snapshotId: z.number().int(),
  ...BaselineFields,
  scope: NodeRef,
  /** The matrix axis: every direct child, directories first, whether or not it has an edge. */
  children: z.array(NodeRef),
  /** Children the baseline holds and this snapshot does not; present only with a baseline. */
  removedChildren: z.array(NodeRef).optional(),
  /** By `source`, then `target`. */
  edges: z.array(DepsMatrixEdge),
});

export const DEPS_MATRIX = {
  description:
    "The dependency matrix of a directory, a package, or the repo: its direct children and the import edges between them, " +
    "each weighted by its count of file-level edges, with a delta against an optional baseline. Edges inside one child " +
    "or leaving the scope are not counted. The only route to directory-level edges: node.neighbors takes stored nodes only.",
  args: depsMatrixArgs,
  result: depsMatrixResult,
} as const;

export type DepsMatrixEdge = z.infer<typeof DepsMatrixEdge>;
