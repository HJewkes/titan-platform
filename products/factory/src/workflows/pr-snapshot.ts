import type { CheckRun, CommitStatus, GitHubPort, PullRequest, RepoSlug } from "@titan-design/github";

/** The reads `ci-wait` and `sh-observe` make, so either can come from the port or from the snapshot. */
export interface PrReads {
  getPr(repo: RepoSlug, number: number): Promise<PullRequest>;
  /** Every run on `sha`; `settled` says the runs that decide the head are all complete, so they need no re-read while pending. */
  checkRuns(repo: RepoSlug, sha: string, settled: (runs: readonly CheckRun[]) => boolean): Promise<CheckRun[]>;
}

/**
 * One poller per repo for every waiting run in it. It may answer pending, red or behind on its own; a green that a
 * merge will act on is confirmed through the port first (`readCi`), and every write re-reads its PR.
 */
export interface PrSnapshot extends PrReads {
  /**
   * Call it after a write, so the next read sees the write. With `number`, drops the open list and what is held for that PR
   * alone; a merge still makes every other PR stale, through the list it left. Without, drops all of `repo`.
   */
  invalidate(repo: RepoSlug, number?: number): void;
  /** The repo's open PRs as of this tick's list read, which carries no `behind` or `mergeableState`; a PR missing from it is not open or is newer than the list. */
  openPrs(repo: RepoSlug): Promise<PullRequest[]>;
  /** `openPrs` with the time its list was read; a list under one tick old is answered with no GitHub call. */
  openList(repo: RepoSlug): Promise<OpenList>;
  /** The runs and statuses the snapshot already holds for `sha`, and when they were read; never reads GitHub. */
  cachedRuns(repo: RepoSlug, sha: string): CachedRuns | undefined;
  /** The open list as some poll last read it, and when; never reads GitHub, and undefined before the first read. */
  cachedOpen?(repo: RepoSlug): OpenList | undefined;
}

interface OpenList {
  prs: PullRequest[];
  at: number;
}

export interface CachedRuns {
  /** The commit the runs were read for. */
  sha: string;
  runs: CheckRun[];
  /** Null when the status read beside the runs failed. */
  statuses: CommitStatus[] | null;
  at: number;
  settled: boolean;
}

interface PrSnapshotOptions {
  now?: () => number;
  /** One conditional open-list read per repo per tick. */
  tickMs?: number | (() => number);
  /** How often a pending head's check runs, or an unsettled mergeable state, are read again. */
  pendingMs?: number;
  /** How long a settled read is trusted: the backstop for a base push that changes no open PR. */
  settledMs?: number;
}

const SNAPSHOT_TICK_MS = 60_000;
const SNAPSHOT_PENDING_MS = 3 * 60_000;
const SNAPSHOT_SETTLED_MS = 30 * 60_000;

interface Timing {
  now: () => number;
  tickMs: () => number;
  pendingMs: number;
  settledMs: number;
}

interface Detail {
  pr: PullRequest;
  at: number;
  epoch: number;
  checksVersion: number;
  /** The head of the open PR this one is stacked on, when the detail was read; a push to it moves this PR's base. */
  parentHead: string | undefined;
}

interface Checks {
  runs: CheckRun[];
  statuses: CommitStatus[] | null;
  /** When the runs are next due a read; `invalidate` makes it now. */
  at: number;
  /** When the runs were read, which `invalidate` leaves alone. */
  readAt: number;
  settled: boolean;
  /** Bumped when the runs settle anew, so a detail read before they settled is read again. */
  version: number;
}

interface RepoState {
  list?: { etag: string | null; rows: Map<number, PullRequest>; at: number };
  listing?: Promise<void>;
  /** Bumped when a PR leaves the open list: a merge may have moved the base under every other PR. */
  epoch: number;
  /** Bumped by `invalidate`, so a list read already in flight does not count as fresh. */
  generation: number;
  details: Map<number, Detail>;
  checks: Map<string, Checks>;
}

export function prSnapshot(port: GitHubPort, options: PrSnapshotOptions = {}): PrSnapshot {
  const timing: Timing = { now: options.now ?? Date.now, tickMs: tickReader(options.tickMs), pendingMs: options.pendingMs ?? SNAPSHOT_PENDING_MS, settledMs: options.settledMs ?? SNAPSHOT_SETTLED_MS };
  const repos = new Map<string, RepoState>();
  const stateOf = (repo: RepoSlug): RepoState => {
    const key = repo.toLowerCase();
    if (!repos.has(key)) repos.set(key, { epoch: 0, generation: 0, details: new Map(), checks: new Map() });
    return repos.get(key)!;
  };
  return {
    getPr: async (repo, number) => snapshotPr(port, timing, repo, await listed(port, timing, repo, stateOf(repo)), number),
    checkRuns: async (repo, sha, settled) => snapshotRuns(port, timing, repo, stateOf(repo), sha, settled),
    openPrs: async (repo) => (await openList(port, timing, repo, stateOf(repo))).prs,
    openList: async (repo) => openList(port, timing, repo, stateOf(repo)),
    cachedRuns: (repo, sha) => {
      const checks = repos.get(repo.toLowerCase())?.checks.get(sha);
      return checks && { sha, runs: [...checks.runs], statuses: checks.statuses && [...checks.statuses], at: checks.readAt, settled: checks.settled };
    },
    cachedOpen: (repo) => {
      const list = repos.get(repo.toLowerCase())?.list;
      return list && { prs: [...list.rows.values()].map((pr) => ({ ...pr })), at: list.at };
    },
    invalidate: (repo, number) => {
      const state = repos.get(repo.toLowerCase());
      if (state) markStale(state, number);
    },
  };
}

/**
 * Keeps the list's ETag, so the next read is a conditional GET. Checks are kept but read again, because a re-run is a
 * write that changes a head's runs; keeping them lets a re-run that settles differently still bump their version.
 * A write to one PR keeps the other PRs' reads: dropping them made every waiting run read GitHub again (TP-7331).
 */
function markStale(state: RepoState, number: number | undefined): void {
  state.generation += 1;
  state.listing = undefined;
  if (state.list) state.list.at = -Infinity;
  if (number === undefined) state.details.clear();
  else state.details.delete(number);
  const kept = number === undefined ? new Set<string>() : otherHeads(state, number);
  for (const [sha, checks] of state.checks) if (!kept.has(sha)) checks.at = -Infinity;
}

/** The heads that only other open PRs stand at; a head no listed PR stands at may be one `number` was just pushed to. */
function otherHeads(state: RepoState, number: number): Set<string> {
  const rows = [...(state.list?.rows.values() ?? [])];
  const heads = new Set(rows.map((pr) => pr.headSha));
  const own = state.list?.rows.get(number)?.headSha;
  if (own !== undefined) heads.delete(own);
  return heads;
}

async function openList(port: GitHubPort, timing: Timing, repo: RepoSlug, state: RepoState): Promise<OpenList> {
  const { list } = await listed(port, timing, repo, state);
  return { prs: [...list!.rows.values()].map((pr) => ({ ...pr })), at: list!.at };
}

const tickReader = (tickMs: number | (() => number) = SNAPSHOT_TICK_MS): (() => number) => (typeof tickMs === "number" ? () => tickMs : tickMs);

/** Concurrent readers of one repo share one list read per tick; one that an `invalidate` overtook is read again. */
async function listed(port: GitHubPort, timing: Timing, repo: RepoSlug, state: RepoState): Promise<RepoState> {
  if (state.list && timing.now() - state.list.at < timing.tickMs()) return state;
  for (;;) {
    const generation = state.generation;
    await (state.listing ??= sharedRefresh(port, timing, repo, state));
    if (generation === state.generation) return state;
  }
}

function sharedRefresh(port: GitHubPort, timing: Timing, repo: RepoSlug, state: RepoState): Promise<void> {
  const listing: Promise<void> = refreshList(port, timing, repo, state).finally(() => {
    if (state.listing === listing) state.listing = undefined;
  });
  return listing;
}

/** A read that an `invalidate` overtook is dropped: it may predate the write. */
async function refreshList(port: GitHubPort, timing: Timing, repo: RepoSlug, state: RepoState): Promise<void> {
  const generation = state.generation;
  const read = await port.revalidateOpenPrs(repo, state.list?.etag ?? null);
  if (generation !== state.generation) return;
  if (read.notModified) return void (state.list!.at = timing.now());
  const rows = new Map(read.prs.map((pr) => [pr.number, pr]));
  if (state.list && [...state.list.rows.keys()].some((number) => !rows.has(number))) state.epoch += 1;
  state.list = { etag: read.etag, rows, at: timing.now() };
  const heads = new Set(read.prs.map((pr) => pr.headSha));
  for (const number of state.details.keys()) if (!rows.has(number)) state.details.delete(number);
  for (const sha of state.checks.keys()) if (!heads.has(sha)) state.checks.delete(sha);
}

/** A PR off the open list is closed, merged or newer than the list, so it is read from GitHub every time. A read an `invalidate` or a departing PR overtook is not kept as fresh. */
async function snapshotPr(port: GitHubPort, timing: Timing, repo: RepoSlug, state: RepoState, number: number): Promise<PullRequest> {
  const row = state.list?.rows.get(number);
  if (!row) return port.getPr(repo, number);
  const cached = state.details.get(number);
  const parentHead = parentHeadOf(repo, state, row);
  if (cached && !detailStale(cached, row, parentHead, state, timing)) return { ...cached.pr };
  const { epoch, generation } = state;
  const checksVersion = state.checks.get(row.headSha)?.version ?? 0;
  const pr = await port.getPr(repo, number);
  if (generation === state.generation) state.details.set(number, { pr, at: timing.now(), epoch, checksVersion, parentHead });
  return { ...pr };
}

/** The list-row fields callers act on. A write to another PR drops no detail, so a change to one of these must show here. */
const ROW_FIELDS = ["headSha", "baseRef", "draft", "autoMerge"] as const satisfies readonly (keyof PullRequest)[];

/** A fork's branch may share the base's name, so only a head in this repo counts. */
function parentHeadOf(repo: RepoSlug, state: RepoState, row: PullRequest): string | undefined {
  const rows = [...(state.list?.rows.values() ?? [])];
  return rows.find((pr) => pr.headRef === row.baseRef && pr.headRepo?.toLowerCase() === repo.toLowerCase())?.headSha;
}

function detailStale(cached: Detail, row: PullRequest, parentHead: string | undefined, state: RepoState, timing: Timing): boolean {
  if (ROW_FIELDS.some((field) => cached.pr[field] !== row[field])) return true;
  if (cached.parentHead !== parentHead || cached.epoch !== state.epoch) return true;
  if ((state.checks.get(row.headSha)?.version ?? 0) !== cached.checksVersion) return true;
  const ttl = cached.pr.mergeableState === "unknown" ? timing.pendingMs : timing.settledMs;
  return timing.now() - cached.at >= ttl;
}

/** A head's runs, and its statuses beside them, are read when it is new, while a required check is still pending, and once per settled window; a read an `invalidate` overtook is not kept. */
async function snapshotRuns(port: GitHubPort, timing: Timing, repo: RepoSlug, state: RepoState, sha: string, isSettled: (runs: readonly CheckRun[]) => boolean): Promise<CheckRun[]> {
  const cached = state.checks.get(sha);
  if (cached && timing.now() - cached.at < (cached.settled ? timing.settledMs : timing.pendingMs)) return [...cached.runs];
  const generation = state.generation;
  const [runs, statuses] = await Promise.all([port.checkRuns(repo, sha), statusesOrNull(port, repo, sha)]);
  if (generation !== state.generation) return [...runs];
  const settled = isSettled(runs);
  state.checks.set(sha, { runs, statuses, at: timing.now(), readAt: timing.now(), settled, version: nextVersion(cached, runs, settled) });
  return [...runs];
}

/** Statuses only feed `shepherd prs` rows, so a failed status read must not fail the runs read a ci-wait is judged on. */
async function statusesOrNull(port: GitHubPort, repo: RepoSlug, sha: string): Promise<CommitStatus[] | null> {
  try {
    return await port.commitStatuses(repo, sha);
  } catch {
    return null;
  }
}

/** GitHub recomputes the mergeable state when checks settle, so only a newly settled set of runs makes a detail stale. */
function nextVersion(cached: Checks | undefined, runs: CheckRun[], settled: boolean): number {
  if (!cached) return 0;
  const resettled = settled && (!cached.settled || JSON.stringify(cached.runs) !== JSON.stringify(runs));
  return cached.version + (resettled ? 1 : 0);
}

/** The port itself, for a caller with no snapshot wired. */
export function portReads(port: GitHubPort): PrReads {
  return { getPr: (repo, number) => port.getPr(repo, number), checkRuns: (repo, sha) => port.checkRuns(repo, sha) };
}
