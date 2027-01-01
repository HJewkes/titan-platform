import { edgeWeight, hashContent, type GraphEdge, type GraphNode, type ProtocolEdge } from "@titan-design/code-graph";
import { collapseToDirectories, dirOf, isSourceFile } from "./collapse-directories.js";
import { collapseToPackages } from "./collapse-packages.js";
import { computeCompoundLayoutStrict } from "./compound-layout.js";
import { byText } from "./elk-graph.js";
import { labelBoxSizing, type LabelMetrics } from "./label-boxes.js";
import { COMPOUND_LAYOUT_OPTIONS } from "./layout-options.js";
import { packageOf, packageRootOf } from "./package-of.js";
import { CONTEXT_LEVEL, planContext, SYS_ID, type RepoMapContext } from "./repo-map-context.js";
import { routeOf } from "./route.js";
import type { MapBox, MapEdge, MapEdgeSource, MapLayout, MapLevel, MapNode } from "./repo-map-types.js";
import type { CompoundLayoutResult, GraphInput, NodeSize, Point } from "./types.js";

/** The pinned elkjs version. It is part of every map's sha, because a release can move every coordinate. */
export const ELK_VERSION = "0.10.2";

/** 44 px labels in a face whose advance is 0.501 em, padded by 0.583 em: legible in a third-of-screen 1080p embed. */
export const MAP_LABEL_METRICS: LabelMetrics = { fontSize: 44, charWidth: 0.501, padding: 26, bodyHeight: 0 };

export interface RepoMapOptions {
  /** At most this many boxes per directory; past it the lowest-degree files fold into one `+N more` box. */
  maxFilesPerBox?: number;
  label?: LabelMetrics;
  layoutOptions?: Record<string, string>;
  /**
   * code-graph's `extractProtocolEdges` edges, drawn as labelled container arrows. An empty
   * list labels the container import arrows "imports only"; leaving it out draws neither.
   */
  protocolEdges?: readonly ProtocolEdge[];
  /** Adds a level-0 context: a `sys` box around every package, with these actors and externals outside it. */
  context?: RepoMapContext;
}

const PACKAGE = 1;
const DIRECTORY = 2;
const FILE = 3;
const LEVELS: readonly MapLevel[] = [
  { id: PACKAGE, name: "containers" },
  { id: DIRECTORY, name: "components" },
  { id: FILE, name: "code" },
];

const CONTEXT_LEVEL_DEF: MapLevel = { id: CONTEXT_LEVEL, name: "context" };

interface Box {
  id: string;
  label: string;
  level: number;
  kind: string;
  /** Ancestor group ids, outermost first. */
  chain: string[];
  hidden?: number;
}

interface PlannedEdge {
  srcId: string;
  dstId: string;
  kind: GraphEdge["kind"];
  level: number;
  weight: number;
  edgeSource: MapEdgeSource;
  /** Set only on a protocol arrow, so it can run beside the import arrow of the same pair. */
  id?: string;
  /** A protocol arrow's kinds joined by `+`, which the map shows in place of `kind`. */
  protocols?: string;
  label?: string;
}

interface MapPlan {
  leaves: Box[];
  groups: Map<string, Box>;
  edges: PlannedEdge[];
}

// Prefixed so a single-package repo's `src` package can never share an id with its `src` directory.
const packageId = (pkg: string): string => `pkg:${pkg}`;
const directoryId = (dir: string): string => `dir:${dir}`;
const overflowId = (dir: string): string => `more:${dir}`;
const edgeId = (srcId: string, dstId: string): string => `${srcId}->${dstId}`;
const IMPORTS_ONLY = "imports only";
const lastSegment = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

function directoryLabel(dir: string, root: string): string {
  const rel = dir === root ? "" : dir.slice(root.length + 1);
  return rel.replace(/^src(?:\/|$)/, "") || lastSegment(root);
}

function groupChain(fileId: string, groups: Map<string, Box>): string[] {
  const pkg = packageOf(fileId);
  const dir = dirOf(fileId);
  const chain = [packageId(pkg), directoryId(dir)];
  const kinds = [
    { level: PACKAGE, kind: "package", label: lastSegment(pkg) },
    { level: DIRECTORY, kind: "directory", label: directoryLabel(dir, packageRootOf(fileId)) },
  ];
  chain.forEach((id, depth) => {
    if (!groups.has(id)) groups.set(id, { id, chain: chain.slice(0, depth), ...kinds[depth]! });
  });
  return chain;
}

interface FoldedPair {
  srcId: string;
  dstId: string;
  weight: number;
  allCalls: boolean;
}

/** One edge per ordered file pair: summed weight, and `calls` only when every folded edge is a call. */
function foldFileEdges(edges: readonly GraphEdge[], files: ReadonlySet<string>): FoldedPair[] {
  const pairs = new Map<string, FoldedPair>();
  for (const e of edges) {
    if (e.srcId === e.dstId || !files.has(e.srcId) || !files.has(e.dstId)) continue;
    const key = JSON.stringify([e.srcId, e.dstId]);
    const pair = pairs.get(key) ?? { srcId: e.srcId, dstId: e.dstId, weight: 0, allCalls: true };
    pair.weight += edgeWeight(e);
    pair.allCalls &&= e.kind === "calls";
    pairs.set(key, pair);
  }
  return [...pairs.values()];
}

function degrees(pairs: readonly FoldedPair[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of pairs) {
    for (const id of [p.srcId, p.dstId]) out.set(id, (out.get(id) ?? 0) + p.weight);
  }
  return out;
}

/** The highest-degree files of one directory (id breaks ties), plus a `+N more` box for the rest. */
function pruneDirectory(dir: string, files: string[], degree: Map<string, number>, max: number): Box[] {
  const chain = [packageId(packageOf(files[0]!)), directoryId(dir)];
  const ranked = [...files].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || byText(a, b));
  const keep = ranked.length > max ? ranked.slice(0, max - 1) : ranked;
  const boxes = keep.map((id) => ({ id, label: lastSegment(id), level: FILE, kind: "file", chain }));
  const hidden = ranked.length - keep.length;
  if (hidden === 0) return boxes;
  const more = { id: overflowId(dir), label: `+${hidden} more`, level: FILE, kind: "overflow", chain, hidden };
  return [...boxes, more];
}

function fileEdge(p: FoldedPair): PlannedEdge {
  const kind = p.allCalls ? "calls" : "imports";
  return { srcId: p.srcId, dstId: p.dstId, kind, level: FILE, weight: p.weight, edgeSource: p.allCalls ? "call" : "import" };
}

/** A collapse's edges between the group boxes; an end that names no group is a bug, so it throws. */
function aggregateEdges(
  collapsed: GraphInput,
  level: number,
  idOf: (id: string) => string,
  groups: Map<string, Box>,
): PlannedEdge[] {
  return collapsed.edges.map((e) => {
    const [srcId, dstId] = [idOf(e.srcId), idOf(e.dstId)];
    for (const id of [srcId, dstId]) {
      if (groups.get(id)?.level !== level) throw new Error(`repo-map: level ${level} edge end ${id} is not a group box`);
    }
    return { srcId, dstId, kind: "imports", level, weight: edgeWeight(e), edgeSource: "import" };
  });
}

/** Each kind's labels as its first label plus `+N` for the rest, kinds joined by ` · `. */
function protocolLabel(edges: readonly ProtocolEdge[]): string {
  const kinds = [...new Set(edges.map((e) => e.kind))].sort(byText);
  return kinds
    .map((kind) => {
      const labels = [...new Set(edges.filter((e) => e.kind === kind).map((e) => e.label))].sort(byText);
      return labels.length > 1 ? `${labels[0]} +${labels.length - 1}` : labels[0];
    })
    .join(" · ");
}

/** One arrow per ordered container pair; a call inside one container, or from a file off the map, draws none. */
function protocolArrows(edges: readonly ProtocolEdge[], groups: Map<string, Box>): PlannedEdge[] {
  const byPair = new Map<string, { srcId: string; dstId: string; folded: ProtocolEdge[] }>();
  for (const e of edges) {
    const [srcId, dstId] = [packageId(packageOf(e.srcId)), packageId(packageOf(e.dstId))];
    if (srcId === dstId || !groups.has(srcId) || !groups.has(dstId)) continue;
    const key = JSON.stringify([srcId, dstId]);
    const pair = byPair.get(key) ?? { srcId, dstId, folded: [] };
    byPair.set(key, { ...pair, folded: [...pair.folded, e] });
  }
  return [...byPair.values()].map(({ srcId, dstId, folded }) => {
    const protocols = [...new Set(folded.map((e) => e.kind))].sort(byText).join("+");
    const [id, label] = [`protocol:${edgeId(srcId, dstId)}`, protocolLabel(folded)];
    return { srcId, dstId, kind: "calls", level: PACKAGE, weight: folded.length, edgeSource: "protocol", id, protocols, label };
  });
}

function withProtocol(edges: PlannedEdge[], protocolEdges: readonly ProtocolEdge[] | undefined, groups: Map<string, Box>): PlannedEdge[] {
  if (protocolEdges === undefined) return edges;
  const arrows = protocolArrows(protocolEdges, groups);
  if (arrows.length > 0) return [...edges, ...arrows];
  return edges.map((e) => (e.level === PACKAGE ? { ...e, label: IMPORTS_ONLY } : e));
}

function planRepoMap(input: GraphInput, max: number, protocolEdges?: readonly ProtocolEdge[]): MapPlan {
  const files = input.nodes.filter(isSourceFile);
  const groups = new Map<string, Box>();
  const byDir = new Map<string, string[]>();
  for (const f of files) {
    groupChain(f.id, groups);
    byDir.set(dirOf(f.id), [...(byDir.get(dirOf(f.id)) ?? []), f.id]);
  }
  const pairs = foldFileEdges(input.edges, new Set(files.map((f) => f.id)));
  const degree = degrees(pairs);
  const leaves = [...byDir].flatMap(([dir, ids]) => pruneDirectory(dir, ids, degree, max));
  const shown = new Set(leaves.map((l) => l.id));
  const source = { ...input, nodes: input.nodes.filter((n) => n.kind !== "file" || isSourceFile(n)) };
  const edges = [
    ...pairs.filter((p) => shown.has(p.srcId) && shown.has(p.dstId)).map(fileEdge),
    ...aggregateEdges(collapseToPackages(source), PACKAGE, packageId, groups),
    ...aggregateEdges(collapseToDirectories(source), DIRECTORY, directoryId, groups),
  ];
  assertDistinctIds(leaves, groups);
  return { leaves, groups, edges: withProtocol(edges, protocolEdges, groups) };
}

function assertDistinctIds(leaves: readonly Box[], groups: Map<string, Box>): void {
  const clash = leaves.find((l) => groups.has(l.id));
  if (clash) throw new Error(`repo-map: file ${clash.id} has the same id as a group box`);
}

/** Nest every box under the `sys` group and add the level-0 actors, externals and arrows. */
function withContext(plan: MapPlan, context: RepoMapContext, nodes: readonly GraphNode[]): MapPlan {
  const nest = (b: Box): Box => ({ ...b, chain: [SYS_ID, ...b.chain] });
  const groups = new Map([...plan.groups].map(([id, b]) => [id, nest(b)]));
  const packageIds = new Set([...groups.values()].filter((g) => g.kind === "package").map((g) => g.id));
  // Every input file, not only the drawn ones: a file folded into `+N more` still owns its id.
  const fileIds = new Set(nodes.filter((n) => n.kind === "file").map((n) => n.id));
  const { system, outsiders, edges } = planContext(context, packageIds, fileIds);
  groups.set(SYS_ID, system);
  const leaves = [...plan.leaves.map(nest), ...outsiders];
  assertDistinctIds(leaves, groups);
  return { leaves, groups, edges: [...plan.edges, ...edges] };
}

function labelSizes(boxes: Iterable<Box>, metrics: LabelMetrics): Map<string, NodeSize> {
  return labelBoxSizing(new Map([...boxes].map((b) => [b.id, b.label])), metrics);
}

function boxAt(centre: Point, size: NodeSize): MapBox {
  return { x: centre.x - size.width / 2, y: centre.y - size.height / 2, w: size.width, h: size.height };
}

function toMapNodes(laid: CompoundLayoutResult, plan: MapPlan): MapNode[] {
  const boxes = [...plan.leaves, ...plan.groups.values()];
  const placed = new Map([...laid.nodes, ...laid.groups].map((n) => [n.id, n]));
  return boxes
    .map((b) => {
      const at = placed.get(b.id);
      if (!at) throw new Error(`repo-map: ELK returned no box for ${b.id}`);
      const parentId = b.chain.at(-1);
      const node: MapNode = { id: b.id, label: b.label, level: b.level, kind: b.kind, box: boxAt(at, at) };
      return { ...node, ...(parentId && { parentId }), ...(b.hidden && { hidden: b.hidden }) };
    })
    .sort((a, b) => a.level - b.level || byText(a.id, b.id));
}

function toMapEdges(laid: CompoundLayoutResult, plan: MapPlan): MapEdge[] {
  const routes = new Map(laid.edges.map((e) => [edgeId(e.srcId, e.dstId), routeOf(e)]));
  return plan.edges
    .map((e) => {
      const id = e.id ?? edgeId(e.srcId, e.dstId);
      const route = routes.get(edgeId(e.srcId, e.dstId));
      if (!route || route.length < 2) throw new Error(`repo-map: ELK returned no route for ${id}`);
      const { srcId: source, dstId: target, level, edgeSource, weight, label } = e;
      const points = route.map((p) => [p.x, p.y] as const);
      const kind = e.protocols ?? e.kind;
      return { id, source, target, level, kind, edgeSource, ...(label && { label }), weight, route: points };
    })
    .sort((a, b) => a.level - b.level || byText(a.id, b.id));
}

// The frame keeps the same margin on the right and bottom as ELK left on the left and top.
function extent(nodes: readonly MapNode[]): { width: number; height: number } {
  if (nodes.length === 0) return { width: 0, height: 0 };
  const left = Math.min(...nodes.map((n) => n.box.x));
  const top = Math.min(...nodes.map((n) => n.box.y));
  const right = Math.max(...nodes.map((n) => n.box.x + n.box.w));
  const bottom = Math.max(...nodes.map((n) => n.box.y + n.box.h));
  return { width: Math.ceil(right + left), height: Math.ceil(bottom + top) };
}

/** A sha over everything ELK is given (sorted, so input order cannot change it) plus the ELK version. */
function planSha(plan: MapPlan, label: LabelMetrics, layoutOptions: Record<string, string>): string {
  const boxes = [...plan.leaves, ...plan.groups.values()].sort((a, b) => byText(a.id, b.id));
  const edges = [...plan.edges].sort((a, b) => byText(a.srcId, b.srcId) || byText(a.dstId, b.dstId));
  const options = Object.entries(layoutOptions).sort(([a], [b]) => byText(a, b));
  return hashContent(JSON.stringify({ version: "repo-map/v1", elk: ELK_VERSION, label, options, boxes, edges }));
}

/**
 * Lay a file-level snapshot out as one repo-map/v1: packages hold directories, directories
 * hold files, and every level's edges are routed in the same ELK pass, so every zoom level
 * reads one frame. Rejects, rather than falling back to a grid, when ELK throws or leaves a
 * box or an edge unplaced, because a map without routes breaks every consumer downstream.
 */
export async function emitRepoMap(input: GraphInput, options: RepoMapOptions = {}): Promise<MapLayout> {
  const { maxFilesPerBox = 6, label = MAP_LABEL_METRICS, layoutOptions = COMPOUND_LAYOUT_OPTIONS } = options;
  const base = planRepoMap(input, Math.max(2, maxFilesPerBox), options.protocolEdges);
  const plan = options.context ? withContext(base, options.context, input.nodes) : base;
  const chains = new Map(plan.leaves.map((l) => [l.id, l.chain]));
  const laid = await computeCompoundLayoutStrict(
    { snapshotId: input.snapshotId, nodes: plan.leaves.map(asGraphNode), edges: plan.edges.map(asGraphEdge) },
    {
      sizing: labelSizes(plan.leaves, label),
      groupOf: (n) => chains.get(n.id) ?? [],
      layoutOptions,
      groupHeaders: labelSizes(plan.groups.values(), label),
    },
  );
  const nodes = toMapNodes(laid, plan);
  const sha = planSha(plan, label, layoutOptions);
  const edges = toMapEdges(laid, plan);
  return { version: "repo-map/v1", ...extent(nodes), levels: options.context ? [CONTEXT_LEVEL_DEF, ...LEVELS] : LEVELS, nodes, edges, flows: [], cards: [], sha };
}

function asGraphNode(b: Box): GraphNode {
  return { id: b.id, kind: "file", name: b.label };
}

function asGraphEdge(e: PlannedEdge): GraphEdge {
  return { srcId: e.srcId, dstId: e.dstId, kind: e.kind };
}
