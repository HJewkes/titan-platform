import { nowIso } from "@titan-design/store-sqlite";
import type { CompletedStep } from "./context-deps.js";
import type { StepResult, WorkflowEvent } from "./types.js";
import { StepFailedError } from "./step-errors.js";

/** Wraps each step operation rather than each throw site, so a new `StepFailedError` path cannot skip the event. */
export async function reportingStepFailure<T>(emit: (event: WorkflowEvent) => void, runId: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (error instanceof StepFailedError && !error.replayed) emit({ type: "step_failed", runId, stepId: error.stepId, error: error.reason });
    throw error;
  }
}

/** The row a dispatch that succeeded leaves in the record. */
export function completedResult(call: Pick<StepResult, "stepId" | "iteration">, completed: CompletedStep, signal: string | null, data?: Record<string, unknown>): StepResult {
  const { runnerRef, startedAt, firstStartedAt, restarts, output, usage, attempt } = completed;
  const timing = { completedAt: nowIso(), startedAt, firstStartedAt, restarts };
  return { ...call, operation: "dispatch", agentId: runnerRef, signal, ...timing, output, ...(data ? { data } : {}), ...(usage ? { usage } : {}), attempt };
}

/** The row a dispatch that failed under `recordFailure` leaves; `error` is its reason, already redacted. */
export function failedResult({ stepId, iteration, retryable, errorClass, usage }: StepFailedError, error: string): StepResult {
  const failure = { error, retryable, ...(errorClass === undefined ? {} : { errorClass }) };
  return { stepId, iteration, operation: "dispatch", agentId: null, signal: null, completedAt: nowIso(), ...(usage ? { usage } : {}), failure };
}
