import { existsSync } from 'node:fs';
import {
  deriveQuery,
  planContext,
  type ContextPlan,
  type Degradation,
  type DerivedQuery,
  type DropReason,
} from '@titan-design/retrieval';
import { NoteReadIfSchema } from '../schemas/note.js';
import { defaultGraphPath, openGraph, type WorkspaceGraph } from '../session-index/graph.js';
import { DECISIONS_CLASS, SEARCH_CLASSES } from './classes.js';
import { hitTiers } from './context-tiers.js';
import { graphTermStatistics } from './document-frequency.js';
import { searchWorkspace } from './index.js';
import { decisionHits } from './related-decisions.js';
import { namedIdCount, namesTask, servedByRelated } from './related-filters.js';
import type { ResolvedHit } from './resolve.js';
import { visibilityFor, type Shown } from '../sessions/visibility.js';
import { readRawFrontmatter } from '../utils/gray-matter-io.js';
import { getActiveRoot } from '../utils/paths.js';
import { toAbsolute } from '../workspace-index/refs.js';

/**
 * One query in, one bounded block of openable hits out, empty when anything
 * goes wrong.
 *
 * Retrieval that waits for an agent to ask does not happen, so the callers are
 * triggers that already carry a query: an open loop at bootstrap, a brief at
 * spawn. Both render the result into a prompt that must still assemble when
 * the index is missing, which is why nothing here throws.
 */

/**
 * A rank cap, and deliberately no score dropoff.
 *
 * The design called for `applyDropoff` to cut a weak tail, and it was measured
 * on ten live open loops across four initiatives on 2026-09-16 before being
 * left out. On fused scores it is a class cutoff, not a relevance one: class
 * weights and the affinity boost put a 15-40% step at every class and
 * local/foreign boundary, so a 0.15 threshold cut 4 of 10 lists exactly there
 * (CC-90 kept 2 of 6, dropping its own task) while 0.3 and 0.5 never fired.
 * Applied to each class's BM25 list before fusion it cut on 10 of 10 at 0.15,
 * 6 at 0.3 and 1 at 0.5, each time dropping a relevant local note and
 * backfilling a weaker session record. TP-84 scored this configuration: a cap
 * of six, no dropoff.
 */
export const RELATED_DEFAULT_LIMIT = 6;
export const RELATED_DEFAULT_BUDGET = 1500;
/** RELATED_DEFAULT_BUDGET characters at chars/4. */
export const RELATED_DEFAULT_TOKENS = 375;
/** How many ranked hits context mode plans over. */
export const RELATED_CONTEXT_CANDIDATES = 20;
type RelatedMode = 'list' | 'context';

/** Workspace classes and the decision ledger. Transcripts are the raw form of what the notes distil. */
export const RELATED_DEFAULT_CLASSES = ['notes', 'sources', 'tasks', 'sessions', 'plans', DECISIONS_CLASS.name];

function wantsDecisions(input: RelatedInput): boolean {
  return (input.classes ?? RELATED_DEFAULT_CLASSES).includes(DECISIONS_CLASS.name);
}

/** The ledger is not in the graph, so the workspace search must never be asked for it. */
function workspaceClasses(input: RelatedInput): string[] {
  return (input.classes ?? RELATED_DEFAULT_CLASSES).filter((name) => name !== DECISIONS_CLASS.name);
}

export type RelatedHit = Pick<
  ResolvedHit,
  'ref' | 'class' | 'initiative' | 'title' | 'path' | 'excerpt' | 'byteOffset' | 'byteLength'
> & {
  /** The file the byte range addresses. Absent on hits with no span, such as decisions. */
  spanFile?: string | null;
  /** A note's `read_if` condition. Absent when it declares none or its file will not read. */
  readIf?: string;
};

export interface RelatedDegradation {
  source: string;
  reason: string;
  message: string;
}

interface RelatedEntry {
  ref: string;
  class: string;
  tier: number;
  text: string;
  tokens: number;
}

interface RelatedDropped {
  ref: string;
  class: string;
  reason: DropReason;
}

export interface RelatedResult {
  hits: RelatedHit[];
  degraded: RelatedDegradation[];
  query: DerivedQuery;
  /** The context-mode fields below are present only in context mode. */
  entries?: RelatedEntry[];
  dropped?: RelatedDropped[];
  usedTokens?: number;
  budgetTokens?: number;
}

export interface RelatedInput {
  text: string;
  initiative?: string;
  limit?: number;
  mode?: RelatedMode;
  /** Context mode: token budget. */
  tokens?: number;
  /** Context mode: deepest tier. */
  maxTier?: number;
  /** Most rendered characters, summed over hits. */
  budget?: number;
  classes?: string[];
  /** Refs the caller already shows. */
  exclude?: string[];
  /** How the caller renders a hit, so the budget counts what is actually printed. */
  render?: (hit: RelatedHit) => string;
  dbPath?: string;
  activeRoot?: string;
  /** An already-open graph, left open; a caller running many queries opens it once. */
  graph?: WorkspaceGraph;
  /** An already-computed agent visibility verdict, reused instead of rereading every brief. */
  visible?: Shown;
}

const EMPTY_QUERY: DerivedQuery = { terms: [], expression: '' };

function degradedResult(query: DerivedQuery, degradation: RelatedDegradation): RelatedResult {
  return { hits: [], degraded: [degradation], query };
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function defaultRender(hit: RelatedHit): string {
  return [hit.ref, hit.title, hit.path, hit.excerpt].filter(Boolean).join(' ');
}

/** Stop at the first hit that would overflow, so the cut never reorders what ranked. */
export function withinBudget<T>(hits: T[], budget: number, render: (hit: T) => string): T[] {
  const kept: T[] = [];
  let used = 0;
  for (const hit of hits) {
    used += render(hit).length;
    if (used > budget) break;
    kept.push(hit);
  }
  return kept;
}

function toRelatedHit(hit: ResolvedHit): RelatedHit {
  const { ref, class: cls, initiative, title, path, spanFile, excerpt, byteOffset, byteLength } = hit;
  return { ref, class: cls, initiative, title, path, spanFile, excerpt, byteOffset, byteLength };
}

/**
 * The index carries no frontmatter beyond the title, so a note's condition is
 * read from its file. Fails open: a hit whose file is gone or whose condition
 * is invalid is served exactly as it would be without one.
 */
async function readIfOf(hit: RelatedHit, activeRoot: string): Promise<string | undefined> {
  if (hit.class !== 'notes' || hit.path === null) return undefined;
  try {
    const { frontmatter } = await readRawFrontmatter(toAbsolute(activeRoot, hit.path));
    const parsed = NoteReadIfSchema.safeParse(frontmatter.read_if);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function withReadIf(hits: RelatedHit[], activeRoot: string): Promise<RelatedHit[]> {
  return Promise.all(
    hits.map(async (hit) => {
      const readIf = await readIfOf(hit, activeRoot);
      return readIf === undefined ? hit : { ...hit, readIf };
    }),
  );
}

function openIndex(dbPath: string): WorkspaceGraph | RelatedDegradation {
  // Opening creates the file, and nothing on this path may write to the graph.
  if (!existsSync(dbPath)) {
    return { source: 'index', reason: 'missing', message: `no index at ${dbPath}` };
  }
  try {
    return openGraph(dbPath);
  } catch (err) {
    return { source: 'index', reason: 'error', message: describe(err) };
  }
}

/** Each class's page share, read as its share of the token budget. */
function sharesAsQuotas(): Record<string, number> {
  return Object.fromEntries([...SEARCH_CLASSES, DECISIONS_CLASS].map((cls) => [cls.name, cls.share]));
}

function requestedTokens(input: RelatedInput): number {
  return input.tokens ?? RELATED_DEFAULT_TOKENS;
}

function placedFields(
  hits: RelatedHit[],
  plan: ContextPlan,
): Pick<RelatedResult, 'hits' | 'entries' | 'dropped' | 'usedTokens' | 'budgetTokens'> {
  const placed = new Set(plan.entries.map((entry) => entry.id));
  return {
    hits: hits.filter((hit) => placed.has(hit.ref)),
    entries: plan.entries.map(({ id, category, tier, text, tokens }) => ({
      ref: id,
      class: category,
      tier,
      text,
      tokens,
    })),
    dropped: plan.dropped.map(({ id, category, reason }) => ({
      ref: id,
      class: category,
      reason,
    })),
    usedTokens: plan.usedTokens,
    budgetTokens: plan.budgetTokens,
  };
}

async function planRelated(
  hits: RelatedHit[],
  input: RelatedInput,
): Promise<Pick<RelatedResult, 'hits' | 'entries' | 'dropped' | 'usedTokens' | 'budgetTokens'>> {
  const candidates = await Promise.all(
    hits.map(async (hit, i) => ({
      id: hit.ref,
      category: hit.class,
      score: hits.length - i,
      tiers: await hitTiers(hit),
    })),
  );
  const plan = planContext(candidates, {
    tokens: requestedTokens(input),
    quotas: sharesAsQuotas(),
    ...(input.maxTier !== undefined ? { maxTier: input.maxTier } : {}),
  });
  return placedFields(hits, plan);
}

async function rankedHits(
  graph: WorkspaceGraph,
  input: RelatedInput,
  limit: number,
  query: DerivedQuery,
  activeRoot: string,
  visible: Shown,
): Promise<{ hits: RelatedHit[]; degraded: RelatedDegradation[] }> {
  const exclude = new Set(input.exclude ?? []);
  const result = await searchWorkspace(query.expression, {
    visible,
    graph,
    rawExpression: true,
    limit: limit + exclude.size + namedIdCount(input.text),
    classes: workspaceClasses(input),
    ...(input.initiative !== undefined ? { initiative: input.initiative } : {}),
    ...(input.activeRoot !== undefined ? { activeRoot: input.activeRoot } : {}),
  });
  const kept = result.hits
    .filter((hit) => !exclude.has(hit.ref) && servedByRelated(hit) && !namesTask(input.text, hit))
    .slice(0, limit)
    .map(toRelatedHit);
  return { hits: await withReadIf(kept, activeRoot), degraded: result.degraded.map(toRelatedDegradation) };
}

function toRelatedDegradation({ retriever, reason, message }: Degradation): RelatedDegradation {
  return { source: retriever, reason, message };
}

async function gatherHits(
  graph: WorkspaceGraph,
  input: RelatedInput,
  query: DerivedQuery,
  limit: number,
  activeRoot: string,
): Promise<{ hits: RelatedHit[]; degraded: RelatedDegradation[] }> {
  // Related context is pasted into sessions no surface marked as the owner's, so it gets an agent's view.
  const visible = input.visible ?? (await visibilityFor({ activeRoot, warnings: [] }));
  const decisions = wantsDecisions(input)
    ? await decisionHits({
        query,
        visible,
        activeRoot,
        limit: Math.max(1, Math.ceil(limit * DECISIONS_CLASS.share)),
        ...(input.initiative !== undefined ? { initiative: input.initiative } : {}),
        ...(input.exclude !== undefined ? { exclude: input.exclude } : {}),
      })
    : { hits: [], degraded: [] };
  const workspace =
    workspaceClasses(input).length === 0
      ? { hits: [], degraded: [] }
      : await rankedHits(graph, input, Math.max(1, limit - decisions.hits.length), query, activeRoot, visible);
  return {
    hits: [...workspace.hits, ...decisions.hits],
    degraded: [...workspace.degraded, ...decisions.degraded],
  };
}

async function searchOpenIndex(
  graph: WorkspaceGraph,
  input: RelatedInput,
  query: DerivedQuery,
): Promise<RelatedResult> {
  const context = input.mode === 'context';
  const limit = input.limit ?? (context ? RELATED_CONTEXT_CANDIDATES : RELATED_DEFAULT_LIMIT);
  const activeRoot = input.activeRoot ?? getActiveRoot();
  const { hits, degraded } = await gatherHits(graph, input, query, limit, activeRoot);
  if (context) return { ...(await planRelated(hits, input)), degraded, query };
  return {
    hits: withinBudget(hits, input.budget ?? RELATED_DEFAULT_BUDGET, input.render ?? defaultRender),
    degraded,
    query,
  };
}

async function relatedFromIndex(
  graph: WorkspaceGraph,
  input: RelatedInput,
): Promise<RelatedResult> {
  const { df, maxDfFor } = graphTermStatistics(graph);
  const maxDf = maxDfFor(input.classes ?? RELATED_DEFAULT_CLASSES);
  const query = deriveQuery(input.text, df, { maxDf });
  if (query.terms.length === 0) {
    return degradedResult(query, { source: 'query', reason: 'empty', message: 'no query terms' });
  }
  try {
    return await searchOpenIndex(graph, input, query);
  } catch (err) {
    return degradedResult(query, { source: 'search', reason: 'error', message: describe(err) });
  }
}

function withContextFields(result: RelatedResult, input: RelatedInput): RelatedResult {
  return { entries: [], dropped: [], usedTokens: 0, budgetTokens: requestedTokens(input), ...result };
}

async function relatedOrDegraded(input: RelatedInput): Promise<RelatedResult> {
  if (input.text.trim().length === 0) {
    return degradedResult(EMPTY_QUERY, { source: 'query', reason: 'empty', message: 'no text' });
  }
  const borrowed = input.graph !== undefined;
  const opened = input.graph ?? openIndex(input.dbPath ?? defaultGraphPath());
  if (!('db' in opened)) return degradedResult(EMPTY_QUERY, opened);
  try {
    return await relatedFromIndex(opened, input);
  } catch (err) {
    return degradedResult(EMPTY_QUERY, {
      source: 'query',
      reason: 'error',
      message: describe(err),
    });
  } finally {
    if (!borrowed) opened.db.close();
  }
}

export async function relatedContext(input: RelatedInput): Promise<RelatedResult> {
  const result = await relatedOrDegraded(input);
  return input.mode === 'context' ? withContextFields(result, input) : result;
}
