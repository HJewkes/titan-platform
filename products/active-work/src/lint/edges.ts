import path from 'node:path';
import {
  readEdges,
  type EdgeError,
  type EdgeField,
  type Edges,
} from '@titan-design/pm';
import { readInitiativeTasks } from '@titan-design/pm/node';
import { loadEdgeIndex, type EdgeIndex } from '../tasks/edge-index.js';
import type { Shown } from '../sessions/visibility.js';
import type { LintFinding } from './types.js';

export type TaskIndex = EdgeIndex;

/** Built once per lintAll run so each slug does not re-read every other initiative. */
export function loadTaskIndex(activeRoot: string, slugs: string[]): Promise<TaskIndex> {
  // Unlike the write path, lint skips a task file it cannot parse rather than failing the run.
  const readTasks = async (slug: string) =>
    (await readInitiativeTasks(activeRoot, slug)).tasks.map((row) => row.task);
  return loadEdgeIndex({ activeRoot, slugs, readTasks });
}

const file = (id: string): string => path.posix.join('tasks', `${id}.yml`);

type Next = (id: string) => readonly string[];

interface Frame {
  id: string;
  refs: readonly string[];
  at: number;
}

interface Search {
  next: Next;
  order: Map<string, number>;
  low: Map<string, number>;
  open: string[];
  isOpen: Set<string>;
  frames: Frame[];
  components: string[][];
}

function enter(s: Search, id: string): void {
  s.low.set(id, s.order.size);
  s.order.set(id, s.order.size);
  s.open.push(id);
  s.isOpen.add(id);
  s.frames.push({ id, refs: s.next(id), at: 0 });
}

const lower = (s: Search, id: string, to: number): void => {
  s.low.set(id, Math.min(s.low.get(id)!, to));
};

function leave(s: Search, id: string): void {
  s.frames.pop();
  const parent = s.frames.at(-1);
  if (parent) lower(s, parent.id, s.low.get(id)!);
  if (s.low.get(id) !== s.order.get(id)) return;
  const component = s.open.splice(s.open.lastIndexOf(id));
  for (const member of component) s.isOpen.delete(member);
  s.components.push(component);
}

/** Tarjan with its own stack, so a long dep chain cannot overflow the call stack. */
function components(ids: Iterable<string>, next: Next): string[][] {
  const s: Search = {
    next,
    order: new Map(),
    low: new Map(),
    open: [],
    isOpen: new Set(),
    frames: [],
    components: [],
  };
  for (const root of ids) {
    if (!s.order.has(root)) enter(s, root);
    while (s.frames.length > 0) {
      const frame = s.frames.at(-1)!;
      const ref = frame.refs.at(frame.at++);
      if (ref === undefined) leave(s, frame.id);
      else if (!s.order.has(ref)) enter(s, ref);
      else if (s.isOpen.has(ref)) lower(s, frame.id, s.order.get(ref)!);
    }
  }
  return s.components;
}

/** The first path from `start` back to itself, depth first in edge order, inside `members`. */
function cycleFrom(start: string, members: ReadonlySet<string>, next: Next): string[] | null {
  const seen = new Set<string>();
  const frames: Frame[] = [{ id: start, refs: next(start), at: 0 }];
  while (frames.length > 0) {
    const frame = frames.at(-1)!;
    const ref = frame.refs.at(frame.at++);
    if (ref === undefined) frames.pop();
    else if (ref === start) return frames.map((f) => f.id);
    else if (members.has(ref) && !seen.has(ref)) {
      seen.add(ref);
      frames.push({ id: ref, refs: next(ref), at: 0 });
    }
  }
  return null;
}

interface Graph {
  /** Each filed copy's own edges, so a duplicate id is not checked against another copy's. */
  own: ReadonlyMap<EdgeIndex['entries'][number], Edges>;
  /** Edges by id, the last copy winning, as checkEdges keys its graph. */
  edges: ReadonlyMap<string, Edges>;
  /** Cycle errors keyed by the smallest id on the cycle, which owns the report. */
  cycles: ReadonlyMap<string, EdgeError[]>;
}

/**
 * One cycle per strongly connected component, through its smallest id. Overlapping dep cycles
 * therefore give one finding; the next shows up once that one is broken.
 */
function findCycles(edges: ReadonlyMap<string, Edges>): Graph['cycles'] {
  const nextByField: Record<EdgeField, Next> = {
    parent: (id) => {
      const parent = edges.get(id)?.parent ?? null;
      return parent === null ? [] : [parent];
    },
    dep: (id) => edges.get(id)?.dep ?? [],
  };
  const cycles = new Map<string, EdgeError[]>();
  for (const field of ['parent', 'dep'] as const) {
    const next = nextByField[field];
    for (const component of components(edges.keys(), next)) {
      const owner = component.reduce((a, b) => (b < a ? b : a));
      const ids = cycleFrom(owner, new Set(component), next);
      if (ids) cycles.set(owner, [...(cycles.get(owner) ?? []), { kind: 'cycle', field, ids }]);
    }
  }
  return cycles;
}

const graphs = new WeakMap<TaskIndex, Graph>();

/** Built once per index, which lintAll shares across every slug. */
function graphOf(index: TaskIndex): Graph {
  let graph = graphs.get(index);
  if (!graph) {
    const own = new Map(index.entries.map((entry) => [entry, readEdges(entry.task)]));
    const edges = new Map([...own].map(([{ task }, read]) => [task.id, read]));
    graph = { own, edges, cycles: findCycles(edges) };
    graphs.set(index, graph);
  }
  return graph;
}

type DuplicateRef = { kind: 'duplicate-id'; field: EdgeField; ref: string; homes: string[] };
type Finding = EdgeError | DuplicateRef;

function errorsFor(
  entry: EdgeIndex['entries'][number],
  { own, edges, cycles }: Graph,
  homes: EdgeIndex['homes'],
): Finding[] {
  const { id } = entry.task;
  const { parent, dep } = own.get(entry)!;
  const refs: { field: EdgeField; ref: string }[] = [
    ...(parent === null ? [] : [{ field: 'parent' as const, ref: parent }]),
    ...dep.map((ref) => ({ field: 'dep' as const, ref })),
  ];
  const unknown = refs
    .filter(({ ref }) => !edges.has(ref))
    .map(({ field, ref }): EdgeError => ({ kind: 'unknown-id', id, field, ref }));
  const duplicated = refs.flatMap(({ field, ref }): DuplicateRef[] => {
    const filed = homes.get(ref) ?? [];
    return filed.length < 2 ? [] : [{ kind: 'duplicate-id', field, ref, homes: filed }];
  });
  return [...unknown, ...duplicated, ...(cycles.get(id) ?? [])];
}

/** Names the homes the caller may see; the rest are only counted (TP-5556). */
function describeHomes(homes: readonly string[], shown: Shown): string {
  const named = homes.filter((slug) => shown(slug));
  const hidden = homes.length - named.length;
  if (hidden === 0) return named.join(', ');
  const counted = `${hidden} hidden ${hidden === 1 ? 'initiative' : 'initiatives'}`;
  return named.length === 0 ? counted : `${named.join(', ')} and ${counted}`;
}

type MayName = (id: string) => boolean;

/**
 * An id is named when the linted task references it, or every initiative filing it is shown, since a
 * withheld copy may be where its edges came from (TP-5556).
 */
function mayNameFor(
  entry: EdgeIndex['entries'][number],
  { own }: Graph,
  homes: EdgeIndex['homes'],
  shown: Shown,
): MayName {
  const edges = own.get(entry)!;
  const referenced = new Set([entry.task.id, edges.parent, ...edges.dep]);
  return (id) => referenced.has(id) || (homes.get(id)?.every((slug) => shown(slug)) ?? false);
}

/** A cycle path with each run of ids the caller may not see collapsed into its count. */
function describePath(ids: readonly string[], mayName: MayName): string {
  const steps: string[] = [];
  let hidden = 0;
  for (const id of ids) {
    if (!mayName(id)) {
      hidden++;
      continue;
    }
    if (hidden > 0) steps.push(`${hidden} hidden ${hidden === 1 ? 'task' : 'tasks'}`);
    hidden = 0;
    steps.push(id);
  }
  return steps.join(' -> ');
}

function describe(id: string, error: Finding, shown: Shown, mayName: MayName): string {
  if (error.kind === 'duplicate-id') {
    const homes = describeHomes(error.homes, shown);
    return `task ${id} ${error.field} ${error.ref} is filed in more than one initiative: ${homes}`;
  }
  if (error.kind === 'unknown-id') {
    return `task ${id} ${error.field} ${error.ref} is not a known task id`;
  }
  const steps = describePath([...error.ids, ...error.ids.slice(0, 1)], mayName);
  return `task ${id} is in a ${error.field} cycle: ${steps}`;
}

/**
 * Warn about parent or dep ids that are unknown or filed twice, and about parent or dep cycles. Edges come through pm
 * `readEdges`, so tag-only edges count. A cycle is reported only by the slug that holds its
 * smallest id, so a cycle across initiatives appears once.
 */
export function lintEdges(slug: string, index: TaskIndex, shown: Shown): LintFinding[] {
  const graph = graphOf(index);
  const findings: LintFinding[] = [];
  for (const entry of index.entries) {
    if (entry.slug !== slug) continue;
    const { task } = entry;
    const mayName = mayNameFor(entry, graph, index.homes, shown);
    for (const error of errorsFor(entry, graph, index.homes)) {
      if (error.kind === 'unknown-id' && index.archived.has(error.ref)) continue;
      const message = describe(task.id, error, shown, mayName);
      findings.push({ level: 'warn', slug, file: file(task.id), message });
    }
  }
  return findings;
}
