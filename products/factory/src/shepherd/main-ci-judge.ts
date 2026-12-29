import { GITHUB_ACTIONS_APP_ID, type CheckRun, type GitHubPort, type RepoSlug } from "@titan-design/github";
import { z } from "zod";
import { deadline } from "../workflows/deadline.js";
import { failureOf } from "./error-class.js";
import { judgeMain, mainRulesReader, onlyCancels, warningOf, type BaseReader, type MainRules, type RulesReader } from "./main-verdict.js";
import { MAIN_CI_ROUTES, type MainCiRead, type MainCiRoute } from "./route-table.js";
import { greenContainingReader, heldRed } from "./stale-red.js";

export const SH_MAIN_CI_TIMEOUT_MS = 60 * 60_000;
export const SH_MAIN_CI_POLL_MS = 30_000;
/** Extra full waits granted, one at a time, while a run at the merge sha is still queued or in progress: at most 4 hours in all. */
const SH_MAIN_CI_RECHECKS = 3;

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

interface Timing {
  now: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  pollMs: number;
  timeoutMs: number;
}

type Read =
  | { verdict: "green"; detail: string; warning?: string }
  | { verdict: "red"; detail: string }
  | { verdict: "pending"; detail: string; queued?: true }
  | { verdict: "newer"; sha: string; detail: string };

type Settled = Pick<MainCi, "verdict" | "detail" | "readSha" | "acknowledgedSha" | "awaitedSha" | "warning">;

interface Watch {
  sha: string;
  last: string;
  queued: boolean;
  /** The first red read; it stands only once a fresh wait passes with no green main commit containing the merge. */
  red?: Settled;
  /** The later main commit containing the red whose run the red is held for. */
  awaiting?: string;
}

/**
 * Polls until every run at the merge sha, or at the newer push that superseded it, has finished. A red, cancelled or
 * missing read keeps polling, and a main commit containing the merge sha that is green on every required context
 * acknowledges it; a red stands once a fresh SH_MAIN_CI_TIMEOUT_MS wait passes without one. At the limit it reads the
 * newest main push containing the merge sha once, and while a run is still queued or in progress it waits again, at most
 * SH_MAIN_CI_RECHECKS times. A red whose wait passed while the base tip containing it still runs waits on that run
 * within the same re-checks (TP-4273). A read error or the final limit is `none`, never green.
 */
export async function readMainCi(port: GitHubPort, input: MainCiInput, timing: Timing, signal: AbortSignal): Promise<MainCi> {
  const base = { mergeSha: input.mergeSha, after: input.after };
  if (input.mergeSha === "") return { ...base, verdict: "none", detail: "land returned no merge sha" };
  const main: MainRead = { port, repo: input.repo, mergeSha: input.mergeSha, base: baseReader(port, input) };
  const acknowledge = greenContainingReader(main);
  const rules = mainRulesReader(port, input.repo, main.base);
  const watch: Watch = { sha: input.mergeSha, last: "no read yet", queued: false };
  let clock = deadline(timing);
  let rechecks = 0;
  for (;;) {
    const wasRed = watch.red !== undefined;
    const settled = await pollOnce(main, watch, acknowledge, rules).catch((error: unknown) => failedPoll(watch, error));
    if (settled !== undefined) return { ...base, ...awaited(watch), ...settled };
    if (!wasRed && watch.red !== undefined) clock = deadline(timing);
    if (watch.red !== undefined && (clock.expired() || watch.awaiting !== undefined)) {
      const read = await heldRed(main, watch.red, watch.awaiting, await rules(), timing.now());
      if (read.verdict !== "awaiting") return { ...base, ...awaited(watch), ...read };
      watch.awaiting = read.awaitedSha;
      if (clock.expired() && rechecks >= SH_MAIN_CI_RECHECKS) return { ...base, ...awaited(watch), ...watch.red };
    }
    if (clock.expired()) {
      const unsettled = watch.awaiting === undefined ? await unsettledAtLimit(main, watch, await rules(), rechecks, timing.timeoutMs) : undefined;
      if (unsettled !== undefined) return { ...base, ...unsettled };
      rechecks += 1;
      clock = deadline(timing);
    }
    await clock.sleep(timing.pollMs, signal);
  }
}

const awaited = (watch: Watch): Pick<Settled, "awaitedSha"> => (watch.awaiting === undefined ? {} : { awaitedSha: watch.awaiting });

/** At a limit with no red: the newest settled push containing the merge, `none` once nothing is queued or no re-check is left, else undefined to wait again. */
async function unsettledAtLimit(main: MainRead, watch: Watch, rules: MainRules | undefined, rechecks: number, timeoutMs: number): Promise<Settled | undefined> {
  const newest = await newestSettled(main, watch.sha, rules).catch(() => undefined);
  if (newest !== undefined) return { readSha: newest.sha, verdict: newest.verdict, detail: newest.detail };
  if (watch.queued && rechecks < SH_MAIN_CI_RECHECKS) return undefined;
  return { verdict: "none", detail: `no completed main run containing ${main.mergeSha} within ${((rechecks + 1) * timeoutMs) / 60_000} min: ${watch.last}` };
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

/** One poll: green settles; red, cancelled or missing asks for a green main commit containing the merge. */
async function pollOnce(main: MainRead, watch: Watch, acknowledge: () => Promise<string | undefined>, rules: RulesReader): Promise<Settled | undefined> {
  const at = watch.sha !== main.mergeSha ? { readSha: watch.sha } : {};
  const read = await readAt(main, watch.sha, await rules());
  watch.queued = read.verdict === "pending" && read.queued === true;
  watch.last = read.detail;
  if (read.verdict === "newer") {
    watch.sha = read.sha;
    return undefined;
  }
  if (read.verdict === "green") return { ...at, verdict: "green", detail: read.detail, ...(read.warning && { warning: read.warning }) };
  if (read.verdict === "red") watch.red ??= { ...at, verdict: "red", detail: read.detail };
  if (watch.queued) return undefined;
  const green = await acknowledge();
  if (green === undefined) return undefined;
  return { readSha: green, acknowledgedSha: green, verdict: "green", detail: `${read.detail}; acknowledged: main commit ${green} contains the merge and is green on every required context` };
}

function failedPoll(watch: Watch, error: unknown): undefined {
  watch.last = failureOf(error);
  watch.queued = false;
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

function routedRead(routed: Routed, sha: string, read: { detail: string; warning?: string }): Read {
  switch (routed.route) {
    case "done":
      return { verdict: "green", detail: read.detail, ...(read.warning && { warning: read.warning }) };
    case "main-red":
      return { verdict: "red", detail: read.detail };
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
  | { verdict: Exclude<MainCiRead, "cancelled-superseded" | "green">; detail: string }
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
  if (failed.length > 0) return { verdict: "red", detail: `failed: ${names}` };
  const running = findings.map((finding) => (finding.kind === "missing" ? finding.name : finding.run.name)).join(", ");
  if (findings.length > 0) return { verdict: "pending", queued: true, detail: `still running: ${running}` };
  const warning = warningOf(warnings);
  return { verdict: "green", detail: `${counted} runs passed${warning ? `; ${warning}` : ""}`, ...(warning && { warning }) };
}
