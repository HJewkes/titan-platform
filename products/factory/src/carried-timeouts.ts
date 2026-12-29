import type { WorkflowEvent, WorkflowRun } from "@titan-design/workflow";
import { stepIdMatches } from "./definition.js";

/**
 * The words of a `ci-wait` that spent its own timer while GitHub still answered its reads; a wait whose last read
 * threw may have a broken build to blame, so its text does not match. A review's timer never fails a run: its step
 * ends with no verdict and the run routes on.
 */
const WAITED_OUT = /^ci-wait (?:timed out after \d+ ms: |gave up after \d+ ms on a CI backlog: .*; )waiting on /;

/** Hears the host's events and keeps the runs that failed only because a wait begun before the host opened ran out. */
export interface CarriedTimeouts {
  onEvent(event: WorkflowEvent): void;
  runIds(): readonly string[];
}

/**
 * A run counts as carried only when its `ci-wait` first started before `openedAt`, that step failed by its own timer,
 * and that failure is the one that ended the run. Anything unknown is left out, so a deploy's watch counts it (TP-7011).
 */
export function carriedTimeouts(openedAt: number, statusOf: (runId: string) => WorkflowRun | undefined): CarriedTimeouts {
  const early = new Set<string>();
  const waitedOut = new Map<string, string>();
  const failed: string[] = [];
  const keyOf = (event: { runId: string; stepId: string }): string => `${event.runId} ${event.stepId}`;
  const startedEarly = (event: { runId: string; stepId: string }): boolean => {
    const step = statusOf(event.runId)?.activeSteps[event.stepId];
    return Date.parse(step?.firstStartedAt ?? step?.startedAt ?? "") < openedAt;
  };
  return {
    onEvent: (event) => {
      if (event.type === "step_started" && stepIdMatches("ci-wait", event.stepId)) {
        if (startedEarly(event)) early.add(keyOf(event));
        else early.delete(keyOf(event));
      } else if (event.type === "step_failed" && early.has(keyOf(event)) && WAITED_OUT.test(event.error)) {
        waitedOut.set(event.runId, event.error);
      } else if (event.type === "workflow_failed") {
        const reason = waitedOut.get(event.runId);
        if (reason !== undefined && event.error.endsWith(` failed: ${reason}`)) failed.push(event.runId);
      }
    },
    runIds: () => failed,
  };
}
