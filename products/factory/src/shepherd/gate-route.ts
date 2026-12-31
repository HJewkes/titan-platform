import { BrokerUnavailableError, DispatchTimeoutError } from "@titan-design/agent-dispatch";
import type { StepResult, StepRoute, WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import { stepIdMatches, type StepDeclaration } from "../definition.js";
import { onCiFailed, rerunsFirst, type LandPrState } from "../workflows/land-pr.js";
import { codeRoute, step, type LandOutcome } from "../workflows/land.js";
import type { UnsettledMerge } from "../workflows/land-settle.js";
import { failureOf } from "./error-class.js";
import { liveRoute, runSeat, toldDetail } from "./exit-notice.js";
import { awaitNewHead, sentBackGate } from "./gates.js";
import type { GateRun } from "./run-state.js";
import { ownerSentBackPrompt } from "./owner-send-back.js";
import type { ExitNoticePorts } from "./ports.js";

/**
 * Only owner approvals open an owner gate: approve-merge under an owner-gate or visual policy, one-way items, and holds
 * that need the owner. These three are seat work. The registering seat gets a notice and Shepherd takes the default
 * action; the owner gate opens only when no notice went out. A review round's Ship pick at one head is the owner's
 * merge approval there too, but it answers approve-merge only through `roundMergeDecisions` once the gate is open (serve's
 * round ship sweep); an answer before the gate opens would join approval carry's wrapper in `reviewingContext`.
 */
const SEAT_GATES = ["ci-failed", "sh-sent-back", "stuck-behind"] as const;
type SeatGate = (typeof SEAT_GATES)[number];
/**
 * Seat work that is no gate's: a held run's fix round, a red head that only repeats its base's red, which waits on the
 * seat instead of waking a fixer, a mergeability GitHub left unsettled past the wait's bound, a fix-task PR the freeze
 * holds because no fix PR is marked, or a runaway whose
 * convergence review still said FIX_FIRST, which is the planner's to redesign or split.
 */
const SEAT_NOTICES = [...SEAT_GATES, "held", "base-red", "merge-unsettled", "fix-pr-unmarked", "review-infra", "seat-held", "conflict", "conflict-unwoken", "fix-first-planner", "unreviewed", "order-expired", "dead-end", "visual-empty"] as const;
type SeatNotice = (typeof SEAT_NOTICES)[number];

const SEAT_NOTICE_STEP = "sh-seat-notice";
export const SEAT_NOTICE_STEPS: readonly StepDeclaration[] = [{ id: SEAT_NOTICE_STEP, kind: "dispatch" }];

const WAITS = "The run waits for a new head, with no owner gate.";
const NEXT: Record<SeatNotice, string> = {
  "ci-failed": `${WAITS} Next: start a fix round (resume the implementer, or start a successor on the PR's branch), push a fix yourself, or close the PR to end the run.`,
  "sh-sent-back": `${WAITS} Next: start a fix round (resume the implementer, or start a successor on the PR's branch), push a fix yourself, or close the PR to end the run.`,
  "stuck-behind": "Shepherd runs update-branch again now, with no owner gate. If the PR keeps falling behind, land it in a quieter window or close it to end the run.",
  held: "Nothing pushes while the run is held. Push a fix to the PR and Shepherd runs CI and review at the new head while the hold stays; no release is needed. Release the hold to let Shepherd resume the fix round at this head itself, or close the PR to end the run.",
  "merge-unsettled": "Nothing waits on the owner: Shepherd reads mergeability again at this head every few minutes and merges once GitHub settles it. A new head starts the wait over. Push to the PR, or close it to end the run.",
  "fix-pr-unmarked": "Nothing waits on the owner: Shepherd keeps waiting at this head and merges once the repo thaws or this PR is marked as the episode's fix. Mark it as above, or close it to end the run.",
  "fix-first-planner": `${WAITS} Shepherd wakes no further fixer: the task needs its planner. Redesign or split the task and push to the PR, or close the PR to end the run.`,
  "base-red": "Shepherd woke no fixer and spent no repair: the PR only repeats its base's red. The run waits for the base or the PR's head to move, then reads CI again. Fix the base, push a fix to the PR, or close the PR to end the run.",
  "review-infra": `This is a reviewer infrastructure defect, not a finding about the PR, and nothing waits on the owner. ${WAITS} Next: fix the reviewer account or broker, then push to the PR or register it again to review it on another account.`,
  "seat-held": `Nothing waits on the owner: the seat's hold on Shepherd's MERGE is the seat's to settle. ${WAITS} Next: release or answer the hold, push to the PR, or close it to end the run.`,
  conflict: `Nothing waits on the owner: two fixer attempts left the conflict in place. ${WAITS} Next: resolve the conflict on the PR's branch yourself or with a successor, split the PR, or close it to end the run.`,
  "conflict-unwoken": `Nothing waits on the owner. ${WAITS} Next: resolve the conflict on the PR's branch yourself, start a fixer on it, or close the PR to end the run.`,
  unreviewed: `Nothing waits on the owner: Shepherd asks the owner to merge only a head a reviewer said MERGE at. ${WAITS} Next: check why the reviewers gave no MERGE here, push to the PR, or register it again to review it afresh.`,
  "dead-end": [
    "Shepherd asks you, not the owner, at this head: answer its sh-dead-end gate (`titan-factory shepherd waiting` lists it).",
    "After you resume or start the worker: `titan-factory gate resolve <run> sh-dead-end --json '{\"decision\":\"respawn\",\"headSha\":\"<head>\"}'`.",
    "To have a planner redesign or split the task: the same with `replan`. To end the run: the same with `abandon`.",
  ].join(" "),
  "visual-empty": `Nothing waits on the owner: a visual gate asks only when the pr-visual run rendered something to look at. ${WAITS} Next: read the pr-visual run's log for why it failed or rendered nothing, then push a fix to the PR, or close it to end the run.`,
  "order-expired": "Nothing waits on the owner, and Shepherd keeps landing the PR as before. An overlapping PR may now merge first and conflict it again. Next: see what keeps it from landing (titan-factory shepherd timeline), or close it to end the run.",
};

const SeatNoticeInput = z.object({ repo: z.string().min(1), pr: z.number().int().positive(), headSha: z.string().min(1), gate: z.enum(SEAT_NOTICES), why: z.string(), seat: z.string().min(1).optional() });
type SeatNoticeInput = z.infer<typeof SeatNoticeInput>;

/** `gate` and `headSha` let the seat digest see a told seat's fix round; records older than them carry neither. */
const SeatNoticeResult = z.looseObject({ sent: z.boolean(), detail: z.string(), seat: z.string().optional(), gate: z.enum(SEAT_NOTICES).optional(), headSha: z.string().optional() });
type SeatNoticeResult = z.infer<typeof SeatNoticeResult>;

function seatNoticeText({ repo, pr, headSha, gate, why }: SeatNoticeInput): string {
  return [`Shepherd: ${repo}#${pr} at head ${headSha}: ${why}.`, NEXT[gate]].join("\n");
}

/**
 * A notice naming its seat goes there; a held run naming none, and reviewer infrastructure, go to the hub seat, and the rest
 * to the run's seat (`runSeat`). A planner notice tries the run's seat, then the hub seat, since no owner gate stands behind it.
 */
async function addressee(ports: ExitNoticePorts, input: SeatNoticeInput): Promise<string | undefined> {
  if (input.seat !== undefined) return input.seat;
  if (input.gate === "held" || input.gate === "review-infra") return ports.hubSeat?.();
  const seat = await runSeat(ports, input);
  return input.gate === "fix-first-planner" ? (seat ?? ports.hubSeat?.()) : seat;
}

type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

/**
 * The waits before each resend of a notice the broker timed out or could not take: a dropped held notice left a seat
 * never told (tp#1513). A timed-out send may still have arrived, so the seat can hear one twice.
 */
const SEAT_NOTICE_RETRY_MS = [5_000, 30_000, 120_000] as const;

const transient = (error: unknown): boolean => error instanceof DispatchTimeoutError || error instanceof BrokerUnavailableError;

async function sendWithRetry(send: () => Promise<void>, sleep: Sleep, signal: AbortSignal): Promise<void> {
  for (const waitMs of SEAT_NOTICE_RETRY_MS) {
    try {
      return await send();
    } catch (error) {
      if (!transient(error)) throw error;
    }
    await sleep(waitMs, signal);
  }
  await send();
}

/** Throws only on abort: no ports, no seat, or a send failed past its retries records `sent: false`, and the run takes the owner gate. */
async function sendSeatNotice(ports: ExitNoticePorts | undefined, input: SeatNoticeInput, sleep: Sleep, signal: AbortSignal): Promise<SeatNoticeResult> {
  if (ports === undefined) return { sent: false, detail: "no seat notice is wired" };
  let seat: string | undefined;
  try {
    seat = await addressee(ports, input);
    if (seat === undefined) return { sent: false, detail: input.gate === "held" ? "the run names no seat and no hub seat is set" : `no single seat owns ${input.repo}` };
    const route = await liveRoute(ports, input.repo, seat);
    if ("none" in route) return { sent: false, seat, detail: route.none };
    seat = route.seat;
    const to = seat;
    await sendWithRetry(() => ports.send(to, seatNoticeText(input)), sleep, signal);
    return { sent: true, seat, gate: input.gate, headSha: input.headSha, detail: toldDetail(route, `told ${seat}`) };
  } catch (error) {
    signal.throwIfAborted();
    return { sent: false, ...(seat && { seat }), detail: `the seat notice failed: ${failureOf(error)}` };
  }
}

export const seatNoticeRoute = (now: () => number, ports: ExitNoticePorts | undefined, sleep: Sleep): StepRoute =>
  codeRoute(SEAT_NOTICE_STEP, now, async (raw: unknown, signal) => sendSeatNotice(ports, SeatNoticeInput.parse(raw), sleep, signal));

/** What a seat notice came to; undefined means none was tried. */
type Told = { sent: boolean; detail: string } | undefined;

/** The one route for seat work: the seat's notice, then the default action, or the owner gate naming why no notice went out. */
export async function seatOrGate<T>(tell: () => Promise<Told>, action: () => Promise<T>, gate: (unsent: string) => Promise<T>): Promise<T> {
  const told = await tell();
  if (told?.sent === true) return action();
  return gate(told === undefined ? "" : ` (${told.detail})`);
}

/** Gates and heads a seat was told about, per run; a replay of the run's notice steps rebuilds the set. */
const noticed = new WeakMap<object, Set<string>>();

/**
 * A run recorded before this step went straight to the gate. Where the record continues, only a recorded notice means
 * noticing; where it ends, a run paused on the gate keeps it.
 */
function recordedWithoutNotice(ctx: WorkflowContext, gate: SeatGate): boolean {
  const next = ctx.historyNext();
  if (next !== undefined) return !stepIdMatches(SEAT_NOTICE_STEP, next);
  const paused = ctx.resumedGate();
  return paused !== undefined && stepIdMatches(gate, paused);
}

/** One recorded seat message per run, gate and head; undefined means the owner gate opens with no notice tried. */
export async function noticeGate(run: GateRun, gate: SeatGate, headSha: string, why: string): Promise<Told> {
  const told = noticed.get(run.ctx) ?? noticed.set(run.ctx, new Set()).get(run.ctx)!;
  if (told.has(`${gate}:${headSha}`) || recordedWithoutNotice(run.ctx, gate)) return undefined;
  const result = await step(run.ctx, SEAT_NOTICE_STEP, { ...run.target, headSha, gate, why }, SeatNoticeResult);
  if (result.sent) told.add(`${gate}:${headSha}`);
  return result;
}

/**
 * One recorded message per run and `key` to the seat a held run names, or the hub seat; seat work that is no gate's,
 * so a run recorded before the step has nothing to keep. A replay of the run's notice steps rebuilds the set.
 */
export async function noticeHeldSeat(run: GateRun, key: string, notice: { headSha: string; why: string; seat?: string; gate?: Exclude<SeatNotice, SeatGate> }): Promise<Told> {
  const told = noticed.get(run.ctx) ?? noticed.set(run.ctx, new Set()).get(run.ctx)!;
  if (told.has(key)) return undefined;
  const result = await step(run.ctx, SEAT_NOTICE_STEP, { ...run.target, gate: "held", ...notice }, SeatNoticeResult);
  if (result.sent) told.add(key);
  return result;
}

/** The repo's seat hears once per head that GitHub left mergeability unsettled past the wait's bound; land keeps re-reading. */
export function unsettledMergeNotice(run: GateRun): NonNullable<UnsettledMerge["notice"]> {
  return (headSha, why) => noticeHeldSeat(run, JSON.stringify(["merge-unsettled", headSha]), { headSha, why, gate: "merge-unsettled" });
}

const STUCK_BEHIND_QUESTION = / Retry or abandon\?$/;

/**
 * Land opens stuck-behind from inside its round, so the seat route wraps `assisted`: a told seat answers retry, which
 * runs update-branch again with a fresh budget. `head` is the head the run last read.
 */
export function routingStuckBehind(run: GateRun, head: () => string | undefined, assisted: WorkflowContext["assisted"]): WorkflowContext["assisted"] {
  return async (stepId, prompt, options) => {
    const headSha = head();
    if (!stepIdMatches("stuck-behind", stepId) || headSha === undefined) return assisted(stepId, prompt, options);
    const why = prompt.replace(STUCK_BEHIND_QUESTION, "");
    return seatOrGate(
      () => noticeGate(run, "stuck-behind", headSha, why),
      async (): Promise<StepResult> => ({ stepId, iteration: 0, agentId: null, signal: null, completedAt: "", data: { decision: "retry" } }),
      () => assisted(stepId, prompt, options),
    );
  };
}

type RedHead = Extract<LandOutcome, { kind: "ci-failed" }>;

/** A red no fixer took: a transient one reruns first, as in land-pr; any other is the seat's fix round. Undefined lands the next round. */
export function ciFailedRoute(run: GateRun & { state: LandPrState }, red: RedHead): Promise<LandOutcome | undefined> {
  if (rerunsFirst(red, run.state)) return onCiFailed(run.ctx, run.target, red, run.state);
  const checks = red.failing.map((check) => `${check.name} (${check.conclusion ?? "no conclusion"})`).join(", ") || "no failing check named";
  return seatOrGate(
    () => noticeGate(run, "ci-failed", red.headSha, `CI failed (${checks}) and no fixer took the ci-red wake`),
    () => awaitNewHead(run, red.headSha, true, red.failing),
    (unsent) => onCiFailed(run.ctx, run.target, red, run.state, unsent),
  );
}

/** A NO_REPRO is the fix-proof's send-back, not a reviewer's, and its cap is the fix-proof wakes alone (TP-3900). */
const NO_REPRO_WORDS = "fix-proof did not reproduce (NO_REPRO)";

/** A send-back no agent took is the seat's fix round; undefined lands the next round. */
export function unhandledSendBack(run: GateRun, kind: string, headSha: string, ownerNote?: string): Promise<LandOutcome | undefined> {
  const noRepro = kind === "NO_REPRO";
  return seatOrGate(
    () => noticeGate(run, "sh-sent-back", headSha, `${noRepro ? NO_REPRO_WORDS : `the review said ${kind}`}, and no agent took the wake`),
    () => awaitNewHead(run, headSha),
    (unsent) => {
      if (ownerNote !== undefined) {
        const { prompt, situation } = ownerSentBackPrompt(run.target, headSha, ownerNote, unsent);
        return sentBackGate(run, headSha, prompt, "a human abandoned the PR after the owner sent it back", situation);
      }
      const where = `PR #${run.target.pr} in ${run.target.repo} at head ${headSha}`;
      const what = noRepro ? `${NO_REPRO_WORDS} at ${where}` : `The review of ${where} said ${kind}`;
      const prompt = `${what}, and no agent took the wake${unsent}. Await a new head or abandon?`;
      return sentBackGate(run, headSha, prompt, `a human abandoned the PR after a ${kind} review`, prompt, noRepro);
    },
  );
}
