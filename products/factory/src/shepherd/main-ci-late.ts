import type { GitHubPort, RepoSlug } from "@titan-design/github";
import type { StepRoute, WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import type { StepDeclaration } from "../definition.js";
import { deadline } from "../workflows/deadline.js";
import { codeRoute, step } from "../workflows/land.js";
import { failureOf } from "./error-class.js";
import { liveRoute, toldDetail } from "./exit-notice.js";
import { mainRulesReader, type BaseReader } from "./main-verdict.js";
import type { ExitNoticePorts } from "./ports.js";
import { greenContaining } from "./stale-red.js";

const MAIN_NOTICE_STEP = "sh-main-notice";
const MAIN_LATE_STEP = "sh-main-ci-late";
export const MAIN_LATE_STEPS: readonly StepDeclaration[] = [MAIN_NOTICE_STEP, MAIN_LATE_STEP].map((id) => ({ id, kind: "dispatch" as const }));

const LATE_FIRST_WAIT_MS = 5 * 60_000;
const LATE_MAX_WAIT_MS = 60 * 60_000;
/** How long an unread main is still read after the notice; past it the run cleans up with the watch left open in its record. */
const LATE_WATCH_MS = 24 * 60 * 60_000;

interface UnreadTarget {
  repo: RepoSlug;
  pr: number;
  mergeSha: string;
  landed?: { baseRef: string };
}

const NoticeResult = z.looseObject({ sent: z.boolean(), seat: z.string().optional(), detail: z.string() });
const LateResult = z.looseObject({ closed: z.boolean(), greenSha: z.string().optional(), detail: z.string() });

/** A run recorded, or paused, on the main-ci-timeout gate before TP-2400 b replays it; any other run takes the notice. */
export function recordedTimeoutGate(ctx: WorkflowContext): boolean {
  const next = ctx.historyNext();
  return next === undefined ? ctx.resumedGate() === "main-ci-timeout" : next === "main-ci-timeout";
}

/**
 * An unread main is no decision for anyone (TP-2400 b): a repo whose CI posts only on PR heads never runs on main. The
 * seat is told, and main is read again with backoff until a main commit containing the merge reads green, or the watch ends.
 */
export async function watchUnreadMain(ctx: WorkflowContext, target: UnreadTarget, detail: string): Promise<void> {
  const { repo, pr, mergeSha } = target;
  const text = `Main CI on ${repo} at merge ${mergeSha} (PR #${pr}) is not red, but unread: ${detail}. No gate is open: Shepherd keeps reading main for ${LATE_WATCH_MS / 3_600_000} h and closes the watch on a green main commit containing the merge.`;
  await step(ctx, MAIN_NOTICE_STEP, { repo, pr, mergeSha, text }, NoticeResult);
  await step(ctx, MAIN_LATE_STEP, { repo, pr, mergeSha, ...(target.landed && { baseRef: target.landed.baseRef }) }, LateResult);
}

interface NoticeInput {
  repo: RepoSlug;
  text: string;
}

/** Never throws: a notice nobody can take is recorded as unsent, and the run goes on. */
async function sendMainNotice(ports: ExitNoticePorts | undefined, input: NoticeInput): Promise<z.infer<typeof NoticeResult>> {
  let seat: string | undefined;
  try {
    seat = ports?.seatFor(input.repo) ?? ports?.hubSeat?.();
    if (ports === undefined || seat === undefined) return { sent: false, detail: `no seat owns ${input.repo} and no hub seat is set` };
    const route = await liveRoute(ports, input.repo, seat);
    if ("none" in route) return { sent: false, detail: route.none };
    seat = route.seat;
    await ports.send(seat, input.text);
    return { sent: true, seat, detail: toldDetail(route, `told ${seat}`) };
  } catch (error) {
    return { sent: false, ...(seat !== undefined && { seat }), detail: `the notice failed: ${failureOf(error)}` };
  }
}

interface BaseInput {
  repo: RepoSlug;
  /** The merged PR, read for its base branch; absent means nothing is followed or acknowledged on a guess. */
  pr?: number;
  /** The base the run's own merge landed in; with it the PR is never read. */
  baseRef?: string;
}

/**
 * The base branch from the step input, else the merged PR's, read once a run; a failed read is tried again next time.
 * Undefined with no PR, so nothing is followed to a newer push or acknowledged on a guess.
 */
export function baseReader(port: GitHubPort, input: BaseInput): BaseReader | undefined {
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

interface LateTiming {
  now: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface LateWatchTiming extends LateTiming {
  startedAt: number | undefined;
}

/**
 * Reads main with doubling waits, capped at an hour, until a main commit containing the merge is green on every required
 * context. The limit runs from `startedAt`, the step's first start, so a serve restart resumes it rather than renewing it.
 */
async function watchLateGreen(port: GitHubPort, input: BaseInput & { mergeSha: string }, timing: LateWatchTiming, signal: AbortSignal): Promise<z.infer<typeof LateResult>> {
  const base = baseReader(port, input);
  const rules = mainRulesReader(port, input.repo, base);
  const clock = deadline({ ...timing, timeoutMs: LATE_WATCH_MS });
  for (let wait = LATE_FIRST_WAIT_MS; ; wait = Math.min(wait * 2, LATE_MAX_WAIT_MS)) {
    const green = await greenContaining({ port, repo: input.repo, base }, input.mergeSha, await rules(), timing.now()).catch(() => undefined);
    if (green !== undefined) return { closed: true, greenSha: green, detail: `main commit ${green} contains the merge and is green on every required context` };
    if (clock.expired()) return { closed: false, detail: `no main commit containing ${input.mergeSha} read green within ${LATE_WATCH_MS / 3_600_000} h` };
    await clock.sleep(wait, signal);
  }
}

export function mainLateRoutes(port: GitHubPort, timing: LateTiming, notice: ExitNoticePorts | undefined): StepRoute[] {
  return [
    codeRoute(MAIN_NOTICE_STEP, timing.now, (input: NoticeInput) => sendMainNotice(notice, input)),
    codeRoute(MAIN_LATE_STEP, timing.now, (input: BaseInput & { mergeSha: string }, signal, clock) => watchLateGreen(port, input, { ...timing, startedAt: clock.firstStartedAtMs }, signal)),
  ];
}
