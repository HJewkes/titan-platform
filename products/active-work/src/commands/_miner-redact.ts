import type { CostBucket, CostReport, OutcomeBucket } from '@titan-design/session-analytics';
import type { CommandContext } from '../registry/types.js';
import { listArchivedSlugs } from '../sessions/archived-initiatives.js';
import { listShownSlugs, visibilityFor, withheldSlugs } from '../sessions/visibility.js';

/**
 * Miner spend reports key buckets by initiative name. A non-owner caller gets every initiative not
 * shown to agents folded into one bucket under this key, so totals still add up and no name is served
 * (TP-5556, census row 18).
 */
export const OWNER_ONLY_KEY = 'owner-only';

/**
 * A cwd outside any repo or `active-work/` path is keyed `other:<basename>`, and that basename can be
 * an owner-only slug when the active root has another name (TP-5748, TP-5749). A non-owner gets such
 * keys collapsed into this one.
 */
const OTHER_KEY = 'other';
const OTHER_PREFIX = `${OTHER_KEY}:`;

/** Keys that name no initiative and are served as they are: a repo, a temp fork, no cwd, no dispatch. */
const UNKNOWN_KEY = 'unknown';
const NONE_KEY = '(none)';
const NON_INITIATIVE_KEYS = new Set([UNKNOWN_KEY, 'ac-fork(tmp)', NONE_KEY, OTHER_KEY]);
const REPO_PREFIX = 'repo:';

/**
 * Slugs `active-work new` refuses, since an initiative so named would pass as a non-initiative key
 * and be served to a non-owner by name (TP-5750).
 */
export const RESERVED_MINER_KEYS: ReadonlySet<string> = new Set([UNKNOWN_KEY, OTHER_KEY, OWNER_ONLY_KEY]);

/** The key a bucket is served under to this caller. */
type MinerKey = (key: string) => string;

const CWD_PREFIX = 'active-work:';

/** A session's initiative is a slug, or `active-work:<slug>` when it was guessed from the cwd. */
const slugOf = (key: string): string => (key.startsWith(CWD_PREFIX) ? key.slice(CWD_PREFIX.length) : key);

/** Buckets that end up under one key are merged; the owner-only bucket goes last. */
function fold<T extends { key: string }>(rows: readonly T[], keyFor: MinerKey, merge: (a: T, b: T) => T): T[] {
  const byKey = new Map<string, T>();
  for (const row of rows) {
    const key = keyFor(row.key);
    const seen = byKey.get(key);
    byKey.set(key, seen ? merge(seen, row) : { ...row, key });
  }
  const withheld = byKey.get(OWNER_ONLY_KEY);
  byKey.delete(OWNER_ONLY_KEY);
  return withheld ? [...byKey.values(), withheld] : [...byKey.values()];
}

const sumCost = (a: CostBucket, b: CostBucket): CostBucket => ({
  key: a.key,
  requests: a.requests + b.requests,
  sessions: a.sessions + b.sessions,
  costUsd: a.costUsd + b.costUsd,
});

type InitiativeSpend = Pick<CostReport, 'byInitiative' | 'topSessions'>;

export function redactCostReport<T extends InitiativeSpend>(report: T, keyFor: MinerKey): T {
  return {
    ...report,
    byInitiative: fold(report.byInitiative, keyFor, sumCost),
    topSessions: report.topSessions.map((row) => ({ ...row, initiative: keyFor(row.initiative) })),
  };
}

/** The same rates `costPerOutcome` gives a bucket, recomputed over the folded sums. */
function withRates(bucket: OutcomeBucket): OutcomeBucket {
  const per = (n: number): number | null => (n > 0 ? bucket.costUsd / n : null);
  const finished = bucket.merged + bucket.done;
  return {
    ...bucket,
    usdPerMerged: per(bucket.merged),
    usdPerDone: per(bucket.done),
    requestsPerFinished: finished > 0 ? bucket.requests / finished : null,
  };
}

const sumOutcome = (a: OutcomeBucket, b: OutcomeBucket): OutcomeBucket =>
  withRates({
    ...a,
    assignments: a.assignments + b.assignments,
    merged: a.merged + b.merged,
    done: a.done + b.done,
    costUsd: a.costUsd + b.costUsd,
    requests: a.requests + b.requests,
  });

type OutcomeNames = {
  bySeat: OutcomeBucket[];
  byKind: OutcomeBucket[];
  byValue: OutcomeBucket[];
  seatCostUsd: { key: string; costUsd: number }[];
  unmatchedAgents: string[];
};

/**
 * Seat and agent names, and a dispatch row's kind and value, are free-form, so one can carry an
 * owner-only initiative slug (`<slug>-coord`). A name holding a withheld slug as a whole hyphen-delimited token run is served as the owner-only key.
 */
export function redactOutcomeReport<T extends { byInitiative: OutcomeBucket[] } & OutcomeNames>(
  report: T,
  keyFor: MinerKey,
  nameFor: MinerKey,
): T {
  const unmatched = [...new Set(report.unmatchedAgents.map(nameFor))];
  const withheld = unmatched.includes(OWNER_ONLY_KEY);
  return {
    ...report,
    byInitiative: fold(report.byInitiative, keyFor, sumOutcome),
    bySeat: fold(report.bySeat, nameFor, sumOutcome),
    byKind: fold(report.byKind, nameFor, sumOutcome),
    byValue: fold(report.byValue, nameFor, sumOutcome),
    seatCostUsd: fold(report.seatCostUsd, nameFor, (a, b) => ({ key: a.key, costUsd: a.costUsd + b.costUsd })),
    unmatchedAgents: withheld ? [...unmatched.filter((name) => name !== OWNER_ONLY_KEY), OWNER_ONLY_KEY] : unmatched,
  };
}

/**
 * The keys come from the session graph's history, not the live root, so `visibilityFor`'s allow list
 * withholds an archived, renamed or unlisted initiative from a non-owner, and every one under an
 * unreadable root. An `other:` key keeps its basename only when that is itself a shown initiative, so
 * the owner, who is shown everything, gets every key as it is.
 */
export async function minerKeys(ctx: Pick<CommandContext, 'activeRoot' | 'caller' | 'warnings'>): Promise<MinerKey> {
  const shown = await visibilityFor(ctx);
  return (key) => {
    if (key.startsWith(OTHER_PREFIX)) return shown(key.slice(OTHER_PREFIX.length)) ? key : OTHER_KEY;
    if (NON_INITIATIVE_KEYS.has(key) || key.startsWith(REPO_PREFIX)) return key;
    return shown(slugOf(key)) ? key : OWNER_ONLY_KEY;
  };
}

/**
 * Case is ignored: a slug is lower case, but a seat or agent named after one need not be. Underscores and
 * whitespace read as hyphens, since free text spells a slug that way too. A match that lies inside one of
 * the `shownSlugs` does not count, since a shown slug may extend a withheld one.
 */
const hasSlugTokens = (name: string, slug: string, shownSlugs: readonly string[] = []): boolean =>
  name.toLowerCase().replace(/[_\s]+/g, '-').split(/[^a-z0-9-]+/).some((word) =>
    shownSlugs
      .reduce((rest, shown) => rest.replaceAll(`-${shown.toLowerCase()}-`, '- -'), `-${word}-`)
      .includes(`-${slug.toLowerCase()}-`),
  );

/** The slug a report's initiative key names, or null for a key that names no initiative. */
function initiativeSlug(key: string): string | null {
  if (key.startsWith(OTHER_PREFIX) || key.startsWith(REPO_PREFIX)) return null;
  const slug = slugOf(key);
  return slug === '' || NON_INITIATIVE_KEYS.has(slug.toLowerCase()) ? null : slug;
}

/**
 * The name a seat, agent, kind or value is served under. It is matched against the withheld slugs on
 * disk, those archived beside the root, and those the report's own `initiatives` keys name, since a
 * name from history can carry a slug from history (TP-5858). A slug that has left the disk and is in
 * none of those keys cannot be known, so a name carrying it is served. When no initiative can be
 * listed, no slug can be ruled out and every name is folded.
 */
export async function minerNames(
  ctx: Pick<CommandContext, 'activeRoot' | 'caller' | 'warnings'>,
  initiatives: readonly { key: string }[],
): Promise<MinerKey> {
  const shown = await visibilityFor(ctx);
  // Only the owner is served a row tied to no initiative.
  if (shown(null)) return (name) => name;
  const live = await listShownSlugs(ctx.activeRoot, shown).catch(() => []);
  const hidden = await withheldSlugs(ctx.activeRoot);
  if (live.length + hidden.length === 0) return (name) => (name === NONE_KEY ? name : OWNER_ONLY_KEY);

  const past = [...(await listArchivedSlugs(ctx.activeRoot)), ...initiatives.map((row) => initiativeSlug(row.key))];
  const withheld = [...new Set([...hidden, ...past])].filter((slug): slug is string => slug !== null && !shown(slug));
  const carries = (name: string, slug: string): boolean =>
    hasSlugTokens(name, slug, live.filter((other) => hasSlugTokens(other, slug)));
  return (name) => (name !== NONE_KEY && withheld.some((slug) => carries(name, slug)) ? OWNER_ONLY_KEY : name);
}
