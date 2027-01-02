import type { CheckSpec } from "../spec/index.js";
import { addCost, emptyCost, type TrialCost } from "../trial/record.js";
import type { CommandRuns } from "./command.js";
import type { CheckContext } from "./context.js";
import { evaluateDeterministic } from "./deterministic.js";
import { evaluateMetric, type CheckRecord, type CheckVerdict } from "./metric.js";

export interface CheckResult {
  id: string;
  role: CheckSpec["role"];
  critical: boolean;
  /** `error` means the check could not be decided; it never counts as a pass. */
  status: CheckVerdict["status"] | "error";
  detail: string;
}

/** Evaluates every check against one record; a check that throws is that check's `error`, not the caller's. */
export function evaluateChecks(checks: readonly CheckSpec[], record: CheckRecord, context: CheckContext = {}): CheckResult[] {
  const runs: CommandRuns = new Map();
  return checks.map((check) => ({ id: check.id, role: check.role, critical: check.critical ?? false, ...settle(check, record, context, runs) }));
}

/** Only `required` checks gate a trial, and an errored one fails it. */
export function trialPassed(results: readonly CheckResult[]): boolean {
  return results.every((result) => result.role !== "required" || result.status === "pass");
}

function settle(check: CheckSpec, record: CheckRecord, context: CheckContext, runs: CommandRuns): Pick<CheckResult, "status" | "detail"> {
  try {
    return evaluate(check, record, context, runs);
  } catch (error) {
    return { status: "error", detail: error instanceof Error ? error.message : String(error) };
  }
}

function evaluate(check: CheckSpec, record: CheckRecord, context: CheckContext, runs: CommandRuns): CheckVerdict {
  switch (check.family) {
    case "metric":
      return evaluateMetric(check, scopedRecord(record, check.scope));
    case "deterministic":
      // A command reads its own output and not the record, so its scope has nothing to narrow.
      return evaluateDeterministic(check, check.type === "command" ? record : scopedRecord(record, check.scope), context, runs);
    case "judge":
      throw new Error("judge checks are not implemented in E4");
  }
}

/** Narrows the record to one step or sub-unit prefix, leaving out what was only measured for the whole trial. */
function scopedRecord(record: CheckRecord, scope: string): CheckRecord {
  if (scope === "trial") return record;
  const prefix = scope.endsWith("/") ? scope : `${scope}/`;
  const inScope = ({ stepId }: { stepId: string }) => stepId === scope || stepId.startsWith(prefix);
  const calls = record.calls?.filter(inScope);
  const attempts = record.attempts?.filter(inScope);
  // A misspelled scope would otherwise satisfy every `tool_absent` and every `max`.
  if (!calls?.length && !attempts?.length) throw new Error(`no attempt or call is recorded for scope ${scope}`);
  return { outcome: record.outcome, calls, attempts, cost: attemptCost(attempts ?? []) };
}

/** Code steps report no usage, so the total covers the attempts that do and is absent when none does. */
function attemptCost(attempts: NonNullable<CheckRecord["attempts"]>): TrialCost | undefined {
  const usages = attempts.flatMap(({ usage }) => usage ?? []);
  if (usages.length === 0) return undefined;
  const total = emptyCost();
  for (const usage of usages) addCost(total, usage);
  return total;
}
