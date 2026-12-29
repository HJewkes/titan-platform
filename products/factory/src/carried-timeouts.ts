import type { WorkflowEvent, WorkflowRun } from "@titan-design/workflow";
import { stepIdMatches } from "./definition.js";
import { CI_BACKLOG_CEILING_FACTOR } from "./workflows/land-budget.js";

/**
 * The words of a `ci-wait` that spent its own timer while GitHub still answered its reads; a wait whose last read
 * threw may have a broken build to blame, so its text does not match. A review's timer never fails a run: its step
 * ends with no verdict and the run routes on.
 */
const WAITED_OUT = /^ci-wait (?:timed out after (?<timeout>\d+) ms: |gave up after (?<backlog>\d+) ms on a CI backlog: .*; )waiting on /;

/** Serve's downtime over a restart plus one poll: a deadline due longer ago than this was one the old build had let pass. */
const DUE_ALLOWANCE_MS = 2 * 60_000;

/** The window `landRoutes` gives a `ci-wait` by default, and serve sets no other; the restart tests run the real route, so a change there fails them. */
const CI_WAIT_TIMEOUT_MS = 45 * 60_000;

/** The timers this build's waits run on. The next build's watch holds that build to them, so it cannot excuse a timer it shortened. */
export const CI_WAIT_BOUNDS = { timeout: CI_WAIT_TIMEOUT_MS, backlog: CI_WAIT_TIMEOUT_MS * CI_BACKLOG_CEILING_FACTOR };

/** A failed run whose wait ran out, by which timer and after how long. */
export interface CarriedTimeout {
  runId: string;
  timer: keyof typeof CI_WAIT_BOUNDS;
  afterMs: number;
}

/** Hears the host's events and keeps the runs that failed only because a wait begun before the host opened ran out. */
export interface CarriedTimeouts {
  onEvent(event: WorkflowEvent): void;
  list(): readonly CarriedTimeout[];
}

function timerOf(error: string): Pick<CarriedTimeout, "timer" | "afterMs"> | undefined {
  const { timeout, backlog } = WAITED_OUT.exec(error)?.groups ?? {};
  if (timeout !== undefined) return { timer: "timeout", afterMs: Number(timeout) };
  return backlog === undefined ? undefined : { timer: "backlog", afterMs: Number(backlog) };
}

/**
 * A run counts as carried only when its `ci-wait` first started before the host opened, that step failed by a timer that
 * fell due about the restart or since, and that failure is the one that ended the run. A deadline long past at the
 * restart was one the old build had judged alive, and one still ahead has not run out, so either verdict is the new
 * build's own. Anything unknown is left out, so a deploy's watch counts it (TP-7011).
 */
export function carriedTimeouts(statusOf: (runId: string) => WorkflowRun | undefined): CarriedTimeouts {
  const openedAt = Date.now();
  const early = new Map<string, number>();
  const waitedOut = new Map<string, { reason: string; carried: CarriedTimeout }>();
  const failed: CarriedTimeout[] = [];
  const keyOf = (event: { runId: string; stepId: string }): string => `${event.runId} ${event.stepId}`;
  const started = (event: { runId: string; stepId: string }): void => {
    const step = statusOf(event.runId)?.activeSteps[event.stepId];
    const at = Date.parse(step?.firstStartedAt ?? step?.startedAt ?? "");
    if (at < openedAt) early.set(keyOf(event), at);
    else early.delete(keyOf(event));
  };
  const stepFailed = (event: { runId: string; stepId: string; error: string }): void => {
    const [startedAt, timer] = [early.get(keyOf(event)), timerOf(event.error)];
    if (startedAt === undefined || timer === undefined) return;
    const due = startedAt + timer.afterMs;
    if (due >= openedAt - DUE_ALLOWANCE_MS && due <= Date.now()) waitedOut.set(event.runId, { reason: event.error, carried: { runId: event.runId, ...timer } });
  };
  return {
    onEvent: (event) => {
      if (event.type === "step_started" && stepIdMatches("ci-wait", event.stepId)) started(event);
      else if (event.type === "step_failed") stepFailed(event);
      else if (event.type === "workflow_failed") {
        const found = waitedOut.get(event.runId);
        if (found && event.error.endsWith(` failed: ${found.reason}`)) failed.push(found.carried);
      }
    },
    list: () => failed,
  };
}
