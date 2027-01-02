import { type WorkflowEvent } from "./types.js";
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
