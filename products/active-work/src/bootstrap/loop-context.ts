import { estimateTokens, planContext, type ContextCandidate } from '@titan-design/retrieval';
import { readIfSuffix } from '../notes/read-if.js';
import type { OpenLoop } from '../sessions/open-loops.js';
import {
  RELATED_CONTEXT_CANDIDATES,
  RELATED_DEFAULT_CLASSES,
  relatedContext,
  type RelatedDegradation,
  type RelatedHit,
  type RelatedInput,
  type RelatedResult,
} from '../search/related.js';

/**
 * What the workspace already knows about each open loop (TP-85).
 *
 * A loop is an unfinished thread, and the text that describes it is already a
 * query; nobody has to think to search. The notes section answers a different
 * question (what bears on the top task), so a hit it already shows is excluded
 * here rather than printed twice.
 */

export type LoopRetriever = (input: RelatedInput) => Promise<RelatedResult>;

/** Across all loops. */
export const LOOP_CONTEXT_TOKENS = 300;

/** Launch waits on these queries, so a slow index costs a bounded delay, not an unbounded one. */
const LOOP_RETRIEVAL_BUDGET_MS = 1500;

export interface LoopHit extends RelatedHit {
  /** 1-based within this loop's lines. */
  rank: number;
}

export interface LoopContext {
  /** Keyed by loop ref. A loop with no hits has no entry. */
  hits: Map<string, LoopHit[]>;
  degraded: RelatedDegradation[];
}

interface LoopContextInput {
  loops: OpenLoop[];
  /** Each loop's rendered label, the query it is searched with. Parallel to `loops`. */
  labels: string[];
  slug: string;
  /** Refs rendered elsewhere in the prompt. */
  shown: string[];
  retriever?: LoopRetriever;
  /** Shared with every query so none opens the graph or recomputes visibility itself. */
  graph?: RelatedInput['graph'];
  visible?: RelatedInput['visible'];
  /** Wall-clock allowance for all loop queries together. */
  budgetMs?: number;
  /** Millisecond clock; injected so tests never sleep. */
  now?: () => number;
}

export function renderSeeLine(hit: RelatedHit, slug: string): string {
  const foreign =
    hit.initiative !== null && hit.initiative !== slug ? `[from \`${hit.initiative}\`] ` : '';
  return `    see: ${foreign}${hit.ref} "${hit.title ?? hit.ref}"${readIfSuffix(hit.readIf)}`;
}

/** The loop's own session record and the task it targets are what the loop already is. */
function ownRefs(loop: OpenLoop): string[] {
  const refs = [`session:${loop.sessionId}`];
  if (loop.kind === 'task' && loop.targetRef !== undefined) {
    refs.push(`task:${loop.targetRef.toUpperCase()}`);
  }
  return refs;
}

async function queryLoop(
  input: LoopContextInput,
  index: number,
  context: LoopContext,
): Promise<RelatedHit[]> {
  const retriever = input.retriever ?? relatedContext;
  const text = input.labels.at(index);
  const loop = input.loops.at(index);
  if (text === undefined || loop === undefined) return [];
  try {
    const result = await retriever({
      text,
      initiative: input.slug,
      classes: RELATED_DEFAULT_CLASSES,
      limit: RELATED_CONTEXT_CANDIDATES,
      ...(input.graph ? { graph: input.graph } : {}),
      ...(input.visible ? { visible: input.visible } : {}),
      // The plan below is the only budget; a per-query cut would hide a loop's next hit.
      budget: Number.POSITIVE_INFINITY,
      exclude: [...input.shown, ...ownRefs(loop)],
    });
    addDegraded(context, result.degraded);
    return result.hits;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    addDegraded(context, [{ source: 'loop-retriever', reason: 'error', message }]);
    return [];
  }
}

function addDegraded(context: LoopContext, entries: RelatedDegradation[]): void {
  for (const entry of entries) {
    const seen = context.degraded.some(
      (known) => known.source === entry.source && known.message === entry.message,
    );
    if (!seen) context.degraded.push(entry);
  }
}

function budgetDegradation(budgetMs: number): RelatedDegradation {
  return {
    source: 'loop-retriever',
    reason: 'budget',
    message: `stopped querying loops after ${budgetMs} ms`,
  };
}

interface DealtHit {
  loop: OpenLoop;
  hit: RelatedHit;
}

/**
 * Gives each ref to one loop, every loop's next untaken hit per round. Ranking by
 * that order alone would let one loop claim its second hit before a later loop,
 * whose best was taken, is offered the same ref.
 */
function dealHits(loops: OpenLoop[], perLoop: RelatedHit[][]): DealtHit[] {
  const dealt = new Map<string, DealtHit>();
  let before: number;
  do {
    before = dealt.size;
    perLoop.forEach((hits, i) => {
      const hit = hits.find((candidate) => !dealt.has(candidate.ref));
      const loop = loops.at(i);
      if (hit !== undefined && loop !== undefined) dealt.set(hit.ref, { loop, hit });
    });
  } while (dealt.size > before);
  return [...dealt.values()];
}

const seeLine = (hit: RelatedHit, slug: string) => `${renderSeeLine(hit, slug)}\n`;

/** True once the queried loops' first lines leave no room for one as short as the shortest of them. */
function tokensSpent(input: LoopContextInput, perLoop: RelatedHit[][]): boolean {
  const counted = new Set<OpenLoop>();
  let spent = 0;
  let shortest = Number.POSITIVE_INFINITY;
  for (const { loop, hit } of dealHits(input.loops, perLoop)) {
    if (counted.has(loop)) continue;
    counted.add(loop);
    const cost = estimateTokens(seeLine(hit, input.slug));
    shortest = Math.min(shortest, cost);
    if (spent + cost <= LOOP_CONTEXT_TOKENS) spent += cost;
  }
  return counted.size > 0 && LOOP_CONTEXT_TOKENS - spent < shortest;
}

/** A query no line could come of is not sent; loops already queried are served either way. */
async function queryLoops(input: LoopContextInput, context: LoopContext): Promise<RelatedHit[][]> {
  const now = input.now ?? Date.now;
  const budgetMs = input.budgetMs ?? LOOP_RETRIEVAL_BUDGET_MS;
  const startedAt = now();
  const perLoop: RelatedHit[][] = [];
  for (let i = 0; i < input.loops.length; i++) {
    if (now() - startedAt >= budgetMs) {
      addDegraded(context, [budgetDegradation(budgetMs)]);
      break;
    }
    perLoop.push(await queryLoop(input, i, context));
    if (tokensSpent(input, perLoop)) break;
  }
  return perLoop;
}

/**
 * An equal share per loop, but never less than the loop's first line: past a
 * dozen loops a share is shorter than any line and every loop would be empty.
 */
function loopQuotas(candidates: ContextCandidate[], loopCount: number): Record<string, number> {
  const quotas = new Map<string, number>();
  for (const { category, tiers } of candidates) {
    if (quotas.has(category)) continue;
    // The half token absorbs float error in quota * budget; costs are whole tokens.
    const firstLine = (estimateTokens(tiers[0] ?? '') + 0.5) / LOOP_CONTEXT_TOKENS;
    quotas.set(category, Math.max(1 / loopCount, firstLine));
  }
  return Object.fromEntries(quotas);
}

function planLines(input: LoopContextInput, dealt: DealtHit[]): DealtHit[] {
  const candidates = dealt.map(({ loop, hit }, order) => ({
    id: hit.ref,
    category: loop.ref,
    score: -order,
    tiers: [seeLine(hit, input.slug)],
  }));
  const plan = planContext(candidates, {
    tokens: LOOP_CONTEXT_TOKENS,
    quotas: loopQuotas(candidates, input.loops.length),
  });
  const placed = new Set(plan.entries.map((entry) => entry.id));
  return dealt.filter(({ hit }) => placed.has(hit.ref));
}

/**
 * One token budget across the loops, filled with every loop's best hit before
 * any loop's second. A ref is shown once, under the first loop to reach it.
 */
export async function relatedForLoops(input: LoopContextInput): Promise<LoopContext> {
  const context: LoopContext = { hits: new Map(), degraded: [] };
  const perLoop = await queryLoops(input, context);
  for (const { loop, hit } of planLines(input, dealHits(input.loops, perLoop))) {
    const lines = context.hits.get(loop.ref) ?? [];
    context.hits.set(loop.ref, [...lines, { ...hit, rank: lines.length + 1 }]);
  }
  return context;
}
