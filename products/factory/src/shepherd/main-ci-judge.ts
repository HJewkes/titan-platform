import { GITHUB_ACTIONS_APP_ID, type CheckRun, type GitHubPort, type RepoSlug } from "@titan-design/github";
import { z } from "zod";
import { deadline, type Deadline } from "../workflows/deadline.js";
import { failureOf } from "./error-class.js";
import { judgeMain, mainRulesReader, onlyCancels, warningOf, type BaseReader, type MainRules, type RulesReader } from "./main-verdict.js";
import { MAIN_CI_ROUTES, type MainCiRead, type MainCiRoute } from "./route-table.js";
import { greenContaining, greenContainingReader, heldRed } from "./stale-red.js";
import { unreportedMain } from "./unreported-main.js";

export const SH_MAIN_CI_TIMEOUT_MS = 60 * 60_000;
export const SH_MAIN_CI_POLL_MS = 30_000;
/** Extra full waits granted, one at a time, while a run at the merge sha is still queued or in progress: at most 4 hours in all. */
const SH_MAIN_CI_RECHECKS = 3;
/** Polls granted past the limit while the last one completed no read of the followed commit, so one failed read never ends as `none`. */
const MAX_EXIT_READS = 10;

/** Stages a merge may be followed by. This slice runs none of them; a non-empty list goes to the owner. */
const AFTER_STAGES = ["deploy", "release", "activation"] as const;

export type AfterStage = (typeof AFTER_STAGES)[number];

export const AfterStagesSchema = z.array(z.enum(AFTER_STAGES));

export const MainCiResult = z.looseObject({
  verdict: z.enum(["green", "red", "none"]),
  mergeSha: z.string(),
  /** Set when the verdict was read on a newer main push whose run superseded the merge sha's cancelled one. */
  readSha: z.string().optional(),
  /** Set when a red, cancelled or missing read at the merge sha was acknowledged on this green main commit containing it. */
  acknowledgedSha: z.string().optional(),
  /** Set when a red that stood its wait was held for the run at this later main commit containing it (TP-4273). */
  awaitedSha: z.string().optional(),
  after: AfterStagesSchema,
  detail: z.string(),
  /** Set when a job outside the base branch's required contexts was red: recorded here, and never a freeze. */
  warning: z.string().optional(),
  /** Set beside `none` when it was shown that nothing ever reports on the base branch: main was not checked, and nobody is asked. */
  unreported: z.literal(true).optional(),
});

export type MainCi = z.infer<typeof MainCiResult>;

export interface MainCiInput {
  repo: RepoSlug;
  /** The merged PR, read for its base branch; absent means a cancelled run is never followed to a newer push. */
  pr?: number;
  /** The base the run's own merge landed in; with it the PR is never read. */
  baseRef?: string;
  mergeSha: string;
  after: AfterStage[];
}

export interface MainCiTiming {
  now: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  pollMs: number;
  timeoutMs: number;
  /** When the step first started, in epoch ms: a restarted read gets only what is left of its waits. Absent means now. */
  startedAt?: number | undefined;
  /** How long a red is held, from when its runs finished; absent is SH_MAIN_CI_TIMEOUT_MS. */
  redHoldMs?: number;
  /** Absent is SH_MAIN_CI_RECHECKS. */
  maxRechecks?: number;
  /** Waits double from `pollMs` up to this while main is unread, and start over at each newly followed commit; absent keeps every wait at `pollMs`. */
  maxPollMs?: number;
  /** Each poll also looks for a green among main's recent commits, not only its tip, whatever the followed commit reads. */
  scanMain?: boolean;
}

type Read =
  | { verdict: "green"; detail: string; warning?: string }
  | { verdict: "red"; detail: string; finishedAt?: number }
  | { verdict: "pending"; detail: string; queued?: true }
  | { verdict: "newer"; sha: string; detail: string };

type Settled = Pick<MainCi, "verdict" | "detail" | "readSha" | "acknowledgedSha" | "awaitedSha" | "warning" | "unreported">;

interface Watch {
  sha: string;
  last: string;
  queued: boolean;
  /** The sha the last poll completed a read of; absent when it threw. `none` is answered only when this is `sha`. */
  judged?: string | undefined;
  /** The first red read; it stands only once its hold passes with no green main commit containing the merge. */
  red?: Settled;
  /** When the red's failed runs finished, in epoch ms; absent when GitHub gives no time. */
  redFinishedAt?: number | undefined;
  /** The later main commit containing the red whose run the red is held for. */
  awaiting?: string;
}

/** The limit the read now waits on, and what it has spent of its re-checks and exit reads. */
interface Wait {
  timing: MainCiTiming;
  startedAt: number;
  clock: Deadline;
  rechecks: number;
  exitReads: number;
  /** When the held red began; absent while there is none. */
  redSince?: number;
  /** The backed-off wait last taken, and the commit it was for. */
  paced?: { sha: string; ms: number };
}

/**
 * Polls until every run at the merge sha, or at the newer push that superseded it, has finished. A red, cancelled or
 * missing read keeps polling, and a main commit containing the merge sha that is green on every required context
 * acknowledges it. A red stands per `redAtLimit`, and an unread main ends per `unreadAtLimit`. Every wait counts from
 * the step's first start or from the red's own runs, so a restart neither renews nor skips one. A read error or the
 * final limit is `none`, never green.
 */
export async function readMainCi(port: GitHubPort, input: MainCiInput, timing: MainCiTiming, signal: AbortSignal): Promise<MainCi> {
  const base = { mergeSha: input.mergeSha, after: input.after };
  if (input.mergeSha === "") return { ...base, verdict: "none", detail: "land returned no merge sha" };
  const main: MainRead = { port, repo: input.repo, mergeSha: input.mergeSha, base: baseReader(port, input) };
  const rules = mainRulesReader(port, input.repo, main.base);
  const acknowledge: Acknowledge = timing.scanMain === true ? async (sha) => greenContaining(main, sha, await rules(), timing.now()) : greenContainingReader(main);
  const watch: Watch = { sha: input.mergeSha, last: "no read yet", queued: false };
  const startedAt = notAfterNow(timing, timing.startedAt);
  const wait: Wait = { timing, startedAt, ...unreadWindow(timing, startedAt), exitReads: 0 };
  for (;;) {
    const polled = await pollOnce(main, watch, { read: acknowledge, always: timing.scanMain === true }, rules).catch((error: unknown) => failedPoll(watch, error));
    const settled = polled ?? (await (watch.red === undefined ? unreadAtLimit(main, watch, wait, rules) : redAtLimit(main, watch, watch.red, wait, rules)));
    if (settled !== undefined) return { ...base, ...awaited(watch), ...settled };
    await wait.clock.sleep(nextPollMs(watch, wait), signal);
  }
}

const notAfterNow = (timing: MainCiTiming, at: number | undefined): number => Math.min(at ?? Number.POSITIVE_INFINITY, timing.now());

/** `pollMs`, unless the timing backs off: then never past the limit, at `pollMs` while a red is held, and at the exit rate once past the limit. */
function nextPollMs(watch: Watch, wait: Wait): number {
  const { timing, paced } = wait;
  if (timing.maxPollMs === undefined || watch.red !== undefined) return timing.pollMs;
  const left = wait.startedAt + (wait.rechecks + 1) * timing.timeoutMs - timing.now();
  if (left <= 0) return Math.min(timing.pollMs, SH_MAIN_CI_POLL_MS);
  const ms = paced?.sha === watch.sha ? Math.min(paced.ms * 2, timing.maxPollMs) : timing.pollMs;
  wait.paced = { sha: watch.sha, ms };
  return Math.min(ms, left);
}

const maxRechecksOf = (timing: MainCiTiming): number => timing.maxRechecks ?? SH_MAIN_CI_RECHECKS;

/** The full wait `now` falls in, counted from the first start; past the last re-check it is that one, already spent. */
function unreadWindow(timing: MainCiTiming, startedAt: number): Pick<Wait, "clock" | "rechecks"> {
  const rechecks = Math.min(Math.floor((timing.now() - startedAt) / timing.timeoutMs), maxRechecksOf(timing));
  return { clock: deadline({ ...timing, startedAt: startedAt + rechecks * timing.timeoutMs }), rechecks };
}

/** A deadline `holds` red holds after the red began. */
const redClock = (timing: MainCiTiming, since: number, holds: number): Deadline => deadline({ ...timing, startedAt: since, timeoutMs: holds * (timing.redHoldMs ?? SH_MAIN_CI_TIMEOUT_MS) });

/**
 * The red once its hold has passed, or the green main commit that makes it stale. While the base tip containing it still
 * runs, the red waits on that run for as many more holds as there are re-checks (TP-4273). The hold counts from when the
 * failed runs finished, else from the first read of them.
 */
async function redAtLimit(main: MainRead, watch: Watch, red: Settled, wait: Wait, rules: RulesReader): Promise<Settled | undefined> {
  const { timing } = wait;
  if (wait.redSince === undefined) {
    wait.redSince = notAfterNow(timing, watch.redFinishedAt);
    wait.clock = redClock(timing, wait.redSince, 1);
  }
  const expired = wait.clock.expired();
  if (!expired && watch.awaiting === undefined) return undefined;
  const read = await heldRed(main, red, watch.awaiting, await rules(), timing.now());
  if (read.verdict !== "awaiting") return read;
  if (watch.awaiting === undefined) wait.clock = redClock(timing, wait.redSince, 1 + maxRechecksOf(timing));
  else if (expired) return red;
  watch.awaiting = read.awaitedSha;
  return undefined;
}

const awaited = (watch: Watch): Pick<Settled, "awaitedSha"> => (watch.awaiting === undefined ? {} : { awaitedSha: watch.awaiting });

/**
 * At a limit with no red: the newest settled push containing the merge, else undefined to wait again while a run is
 * queued and a re-check is left. `none` needs a completed read of the followed commit, so a failed or superseded one is
 * polled again, at most MAX_EXIT_READS times. A base branch nothing ever reports on ends the wait at its first limit.
 */
async function unreadAtLimit(main: MainRead, watch: Watch, wait: Wait, rules: RulesReader): Promise<Settled | undefined> {
  if (!wait.clock.expired()) return undefined;
  const { timing, rechecks } = wait;
  const requeued = watch.queued && rechecks < maxRechecksOf(timing);
  const newest = await newestSettled(main, watch.sha, await rules()).catch((error: unknown) => failedPoll(watch, error));
  if (newest !== undefined) return { readSha: newest.sha, verdict: newest.verdict, detail: newest.detail };
  const unreported = watch.judged === watch.sha ? await neverReported(main, watch.sha) : undefined;
  if (unreported !== undefined) return { verdict: "none", unreported: true, detail: unreported };
  if (requeued) {
    Object.assign(wait, unreadWindow(timing, wait.startedAt), { exitReads: 0 });
    return undefined;
  }
  if (watch.judged === watch.sha) return { verdict: "none", detail: `no completed main run containing ${main.mergeSha} within ${((rechecks + 1) * timing.timeoutMs) / 60_000} min: ${watch.last}` };
  if (wait.exitReads >= MAX_EXIT_READS) return { verdict: "none", detail: `main was unreadable at ${watch.sha} for ${MAX_EXIT_READS} polls past the limit: ${watch.last}` };
  wait.exitReads += 1;
  return undefined;
}

/** Read only at a limit, so a late run has had a full wait to appear; a failed read proves nothing and keeps the wait. */
async function neverReported({ port, repo, mergeSha, base }: MainRead, watchedSha: string): Promise<string | undefined> {
  if (base === undefined) return undefined;
  try {
    return await unreportedMain({ port, repo, mergeSha, watchedSha, base: await base() });
  } catch {
    return undefined;
  }
}

/** One run's view of main: the repo, the merge it follows, and the merged PR's base branch, if a PR names one. */
interface MainRead {
  port: GitHubPort;
  repo: RepoSlug;
  mergeSha: string;
  base: BaseReader | undefined;
}

/**
 * The base branch from the step input, else the merged PR's, read once a run; a failed read is tried again next time.
 * Undefined with no PR, so nothing is followed to a newer push or acknowledged on a guess.
 */
function baseReader(port: GitHubPort, input: MainCiInput): BaseReader | undefined {
  const { pr, baseRef } = input;
  if (pr === undefined) return undefined;
  if (baseRef !== undefined) return async () => baseRef;
  let read: Promise<string> | undefined;
  const forget = (error: unknown): never => {
    read = undefined;
    throw error;
  };
  return () => (read ??= port.getPr(input.repo, pr).then((found) => found.baseRef, forget));
}

/** A green main commit that is or contains `sha`, else undefined. */
type Acknowledge = (sha: string) => Promise<string | undefined>;

/**
 * One poll: green settles; red, cancelled or missing asks for a green main commit containing the merge, and with `always`
 * a run still going or superseded asks too. A held red asks for one containing the commit it was read at, so a green
 * older than the red never clears it.
 */
async function pollOnce(main: MainRead, watch: Watch, acknowledge: { read: Acknowledge; always: boolean }, rules: RulesReader): Promise<Settled | undefined> {
  const at = watch.sha !== main.mergeSha ? { readSha: watch.sha } : {};
  const read = await readAt(main, watch.sha, await rules());
  watch.queued = read.verdict === "pending" && read.queued === true;
  watch.last = read.detail;
  watch.judged = watch.sha;
  if (read.verdict === "newer") {
    watch.sha = read.sha;
    if (!acknowledge.always) return undefined;
  }
  if (read.verdict === "green") return { ...at, verdict: "green", detail: read.detail, ...(read.warning && { warning: read.warning }) };
  if (read.verdict === "red" && watch.red === undefined) {
    watch.red = { ...at, verdict: "red", detail: read.detail };
    watch.redFinishedAt = read.finishedAt;
  }
  if (watch.queued && !acknowledge.always) return undefined;
  const green = await acknowledge.read(watch.red?.readSha ?? main.mergeSha);
  if (green === undefined) return undefined;
  return { readSha: green, acknowledgedSha: green, verdict: "green", detail: `${read.detail}; acknowledged: main commit ${green} contains the merge and is green on every required context` };
}

function failedPoll(watch: Watch, error: unknown): undefined {
  watch.last = failureOf(error);
  watch.queued = false;
  watch.judged = undefined;
  return undefined;
}

/** The verdict of the base branch's tip when it is a later push containing `sha` and its runs have finished. */
async function newestSettled(main: MainRead, sha: string, rules: MainRules | undefined): Promise<{ verdict: "green" | "red"; sha: string; detail: string } | undefined> {
  const tip = await newerMainPush(main, sha);
  if (tip === undefined) return undefined;
  const read = evaluate(tip, await main.port.checkRuns(main.repo, tip), rules);
  return read.verdict === "green" || read.verdict === "red" ? { verdict: read.verdict, sha: tip, detail: read.detail } : undefined;
}

/** One read at `sha`, routed by MAIN_CI_ROUTES once it has finished. */
async function readAt(main: MainRead, sha: string, rules: MainRules | undefined): Promise<Read> {
  const read = evaluate(sha, await main.port.checkRuns(main.repo, sha), rules);
  if (read.verdict === "pending") return pendingAt(main, sha, read);
  const newer = read.verdict === "cancelled" ? await newerMainPush(main, sha) : undefined;
  return routedRead(routeOf(newer === undefined ? { read: read.verdict } : { read: "cancelled-superseded", newer }), sha, read);
}

/**
 * Concurrency cancels a queued main run before any job starts, so a superseded run leaves no check run at its sha: with
 * main moved past it, the read is a superseded cancel. A newer push with no run yet is waiting behind the running one,
 * so it counts as queued and earns the re-checks.
 */
async function pendingAt(main: MainRead, sha: string, read: Extract<Evaluated, { verdict: "pending" }>): Promise<Read> {
  const newer = read.absent === true ? await newerMainPush(main, sha) : undefined;
  if (newer !== undefined) return routedRead(routeOf({ read: "cancelled-superseded", newer }), sha, { detail: `${read.detail}, superseded` });
  const queued = read.queued === true || (read.absent === true && sha !== main.mergeSha);
  return { verdict: "pending", detail: read.detail, ...(queued && { queued: true as const }) };
}

function routedRead(routed: Routed, sha: string, read: { detail: string; warning?: string; finishedAt?: number }): Read {
  switch (routed.route) {
    case "done":
      return { verdict: "green", detail: read.detail, ...(read.warning && { warning: read.warning }) };
    case "main-red":
      return { verdict: "red", detail: read.detail, ...(read.finishedAt !== undefined && { finishedAt: read.finishedAt }) };
    case "read-newer-run":
      return { verdict: "newer", sha: routed.newer, detail: `${read.detail} at ${sha}; reading the run at newer main push ${routed.newer}` };
    case "wait":
      return { verdict: "pending", detail: `${read.detail} at ${sha}; waiting for a later run of the same check` };
  }
}

type MainCiTable = Readonly<Record<MainCiRead, MainCiRoute>>;

/** The reads a table sends to `read-newer-run`. */
type NewerRead<T extends MainCiTable> = { [K in MainCiRead]: T[K] extends "read-newer-run" ? K : never }[MainCiRead];

/**
 * A finished read carries a newer sha exactly when MAIN_CI_ROUTES sends it to `read-newer-run`, so a table edit that
 * routes a read with no newer sha there no longer type-checks where reads are classified.
 */
export type Classified<T extends MainCiTable = typeof MAIN_CI_ROUTES> =
  | { read: NewerRead<T>; newer: string }
  | { read: Exclude<MainCiRead, NewerRead<T>>; newer?: undefined };

type Routed = { route: "read-newer-run"; newer: string } | { route: Exclude<MainCiRoute, "read-newer-run"> };

function routeOf(classified: Classified): Routed {
  if (classified.newer === undefined) return { route: MAIN_CI_ROUTES[classified.read] };
  return { route: MAIN_CI_ROUTES[classified.read], newer: classified.newer };
}

/** The base branch's tip when it is a later push that contains `sha`, else undefined. */
async function newerMainPush(main: MainRead, sha: string): Promise<string | undefined> {
  if (main.base === undefined) return undefined;
  const tip = await main.port.getHeadSha(main.repo, await main.base());
  if (tip === null || tip === sha) return undefined;
  return (await main.port.compareFiles(main.repo, sha, tip)).mergeBaseSha === sha ? tip : undefined;
}

type Evaluated =
  | { verdict: Exclude<MainCiRead, "cancelled-superseded" | "green">; detail: string; finishedAt?: number }
  | { verdict: "green"; detail: string; warning?: string }
  | { verdict: "pending"; detail: string; queued?: true; absent?: true };

/**
 * Only allowed-app runs at the merge sha count, and each counts but a cancel a newer run of its name superseded, so an
 * older red survives a newer green of its name while a concurrency cancel does not. With `rules`, only the required
 * contexts judge, each from its pinned app; a red job outside them comes back as a warning on a green read.
 */
function evaluate(mergeSha: string, runs: readonly CheckRun[], rules: MainRules | undefined): Evaluated {
  const { findings, counted, warnings } = judgeMain(mergeSha, runs, rules);
  if (counted === 0) return { verdict: "pending", absent: true, detail: `no run from app ${GITHUB_ACTIONS_APP_ID} at ${mergeSha} yet` };
  const failed = findings.flatMap((finding) => (finding.kind === "failed" ? [finding.run] : []));
  const names = failed.map((run) => run.name).join(", ");
  if (onlyCancels(failed)) return { verdict: "cancelled", detail: `cancelled: ${names}` };
  if (failed.length > 0) return { verdict: "red", detail: `failed: ${names}`, ...latestFinish(failed) };
  const running = findings.map((finding) => (finding.kind === "missing" ? finding.name : finding.run.name)).join(", ");
  if (findings.length > 0) return { verdict: "pending", queued: true, detail: `still running: ${running}` };
  const warning = warningOf(warnings);
  return { verdict: "green", detail: `${counted} runs passed${warning ? `; ${warning}` : ""}`, ...(warning && { warning }) };
}

/** The latest time a run finished; empty when GitHub gives none. */
function latestFinish(runs: readonly CheckRun[]): { finishedAt?: number } {
  const times = runs.map((run) => Date.parse(run.completedAt ?? "")).filter(Number.isFinite);
  return times.length > 0 ? { finishedAt: Math.max(...times) } : {};
}
