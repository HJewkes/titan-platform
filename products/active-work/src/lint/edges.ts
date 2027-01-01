import path from 'node:path';
import {
  readEdges,
  type EdgeError,
  type EdgeField,
  type Edges,
  type Task,
} from '@titan-design/pm';
import { readInitiativeTasks } from '@titan-design/pm/node';
import type { LintFinding } from './types.js';

/** Every live task under the active root, plus ids that resolve only because they are archived. */
export interface TaskIndex {
  tasks: { slug: string; task: Task }[];
  archivedIds: ReadonlySet<string>;
}

/** Built once per lintAll run so each slug does not re-read every other initiative. */
export async function loadTaskIndex(activeRoot: string, slugs: string[]): Promise<TaskIndex> {
  const tasks: TaskIndex['tasks'] = [];
  const archivedIds = new Set<string>();
  for (const slug of slugs) {
    const all = await readInitiativeTasks(activeRoot, slug, { archive: true });
    const live = await readInitiativeTasks(activeRoot, slug);
    const liveIds = new Set(live.tasks.map((row) => row.task.id));
    for (const row of live.tasks) tasks.push({ slug, task: row.task });
    for (const row of all.tasks) if (!liveIds.has(row.task.id)) archivedIds.add(row.task.id);
  }
  return { tasks, archivedIds };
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
    const edges = new Map(index.tasks.map(({ task }) => [task.id, readEdges(task)]));
    graph = { edges, cycles: findCycles(edges) };
    graphs.set(index, graph);
  }
  return graph;
}

function errorsFor(id: string, { edges, cycles }: Graph): EdgeError[] {
  const { parent, dep } = edges.get(id)!;
  const refs: { field: EdgeField; ref: string }[] = [
    ...(parent === null ? [] : [{ field: 'parent' as const, ref: parent }]),
    ...dep.map((ref) => ({ field: 'dep' as const, ref })),
  ];
  const unknown = refs
    .filter(({ ref }) => !edges.has(ref))
    .map(({ field, ref }): EdgeError => ({ kind: 'unknown-id', id, field, ref }));
  return [...unknown, ...(cycles.get(id) ?? [])];
}

function describe(id: string, error: EdgeError): string {
  if (error.kind === 'unknown-id') {
    return `task ${id} ${error.field} ${error.ref} is not a known task id`;
  }
  return `task ${id} is in a ${error.field} cycle: ${[...error.ids, error.ids[0]].join(' -> ')}`;
}

/**
 * Warn about unknown parent or dep ids and about parent or dep cycles. Edges come through pm
 * `readEdges`, so tag-only edges count. A cycle is reported only by the slug that holds its
 * smallest id, so a cycle across initiatives appears once.
 */
export function lintEdges(slug: string, index: TaskIndex): LintFinding[] {
  const graph = graphOf(index);
  const findings: LintFinding[] = [];
  for (const { slug: home, task } of index.tasks) {
    if (home !== slug) continue;
    for (const error of errorsFor(task.id, graph)) {
      if (error.kind === 'unknown-id' && index.archivedIds.has(error.ref)) continue;
      const message = describe(task.id, error);
      findings.push({ level: 'warn', slug, file: file(task.id), message });
    }
  }
  return findings;
}
