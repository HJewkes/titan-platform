import { baselineFields, openBaseline } from "./baseline.js";
import type { CommandArgs, CommandResult } from "./contract.js";
import type { DepsMatrixEdge } from "./contract-deps-matrix.js";
import type { ReadModel } from "./model.js";
import { isStoredKind } from "./schemas.js";
import { modelFor } from "./snapshot-ref.js";
import { invalidArgs, nodeNotFound, type ReadSource } from "./source.js";
import { directoryId, treeFor, type Tree, type TreeNode } from "./tree.js";

type MatrixArgs = CommandArgs<"deps.matrix">;
type MatrixResult = CommandResult<"deps.matrix">;
/** Source child id to target child id to its count of file-level edges. */
type Weights = Map<string, Map<string, number>>;

function scopeNode(model: ReadModel, tree: Tree, scope: string): TreeNode {
  // packages.stats names a package root without the slash a directory id carries.
  const node = tree.byId.get(scope) ?? tree.byId.get(directoryId(scope));
  if (!node) throw nodeNotFound(scope, model.snapshot.id);
  if (isStoredKind(node.ref.kind)) throw invalidArgs(`${scope} is a ${node.ref.kind}; deps.matrix needs a directory, a package root, or the repo`);
  return node;
}

/** The scope's direct child holding the file, or undefined for a non-file or a file outside the scope. */
function childOf(tree: Tree, scopeId: string, fileId: string): string | undefined {
  if (!fileId.startsWith(scopeId) || tree.byId.get(fileId)?.ref.kind !== "file") return undefined;
  const slash = fileId.indexOf("/", scopeId.length);
  return slash < 0 ? fileId : fileId.slice(0, slash + 1);
}

function weigh(model: ReadModel, tree: Tree, scopeId: string, kinds: ReadonlySet<string>): Weights {
  const weights: Weights = new Map();
  for (const edge of model.edges) {
    if (!kinds.has(edge.kind)) continue;
    const source = childOf(tree, scopeId, edge.srcId);
    const target = childOf(tree, scopeId, edge.dstId);
    if (source === undefined || target === undefined || source === target) continue;
    const row = weights.get(source) ?? new Map<string, number>();
    row.set(target, (row.get(target) ?? 0) + 1);
    weights.set(source, row);
  }
  return weights;
}

const sortedUnion = (a: Iterable<string> = [], b: Iterable<string> = []): string[] => [...new Set([...a, ...b])].sort();

function toEdges(now: Weights, before?: Weights): DepsMatrixEdge[] {
  return sortedUnion(now.keys(), before?.keys()).flatMap((source) =>
    sortedUnion(now.get(source)?.keys(), before?.get(source)?.keys()).map((target) => {
      const weight = now.get(source)?.get(target) ?? 0;
      if (!before) return { source, target, weight };
      return { source, target, weight, delta: weight - (before.get(source)?.get(target) ?? 0) };
    }),
  );
}

/** `deps.matrix`: file-level edges between a directory's direct children, counted per ordered pair. */
export function getDepsMatrix(source: ReadSource, args: MatrixArgs): MatrixResult {
  const model = modelFor(source, args.snapshot);
  const tree = treeFor(model, args.exclude_roles);
  const scope = scopeNode(model, tree, args.scope);
  const baseline = openBaseline(source, args.baseline, args.exclude_roles);
  const kinds = new Set(args.edge_kinds);
  const now = weigh(model, tree, scope.ref.id, kinds);
  const before = baseline && weigh(baseline.model, baseline.tree, scope.ref.id, kinds);
  const result: MatrixResult = {
    snapshotId: model.snapshot.id,
    ...baselineFields(model, baseline),
    scope: scope.ref,
    children: scope.children.map((c) => c.ref),
    edges: toEdges(now, before),
  };
  if (baseline) {
    const held = baseline.tree.byId.get(scope.ref.id)?.children ?? [];
    result.removedChildren = held.filter((c) => !tree.byId.has(c.ref.id)).map((c) => c.ref);
  }
  return result;
}
