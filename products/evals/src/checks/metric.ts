import type { CheckSpec } from "../spec/index.js";
import type { TrialAttempt, TrialCall, TrialCost, TrialOutcome } from "../trial/record.js";

/**
 * What a check reads. A `TrialRunRecord` satisfies it as is, and so can a record built from a session transcript.
 * An absent field means "not recorded", and a check that needs it errors rather than reading it as zero.
 */
export interface CheckRecord {
  outcome: TrialOutcome;
  output?: string;
  calls?: readonly TrialCall[];
  attempts?: readonly CheckAttempt[];
  cost?: Partial<TrialCost>;
  turns?: number;
  /** Derived from the attempts' timestamps when absent. */
  wallMs?: number;
  /** The trace fields miss part of the trial, so only what they do hold can be decided, never a total or an absence. */
  partial?: boolean;
}

type CheckAttempt = Pick<TrialAttempt, "stepId" | "attempt" | "ok" | "failure" | "launched" | "usage"> & Partial<Pick<TrialAttempt, "startedAt" | "endedAt">>;

export interface CheckVerdict {
  status: "pass" | "fail";
  detail: string;
}

type MetricCheck = Extract<CheckSpec, { family: "metric" }>;
type Reader = (record: CheckRecord) => number | undefined;

const READERS: Partial<Record<MetricCheck["metric"], Reader>> = {
  wall_ms: (record) => record.wallMs ?? attemptSpanMs(record.attempts ?? []),
  cost_usd: (record) => record.cost?.usd,
  tokens_in: (record) => record.cost?.tokensIn,
  tokens_out: (record) => record.cost?.tokensOut,
  tokens_cache_read: (record) => record.cost?.tokensCacheRead,
  turns: (record) => record.turns,
  tool_calls: (record) => record.calls?.length,
  tool_errors: (record) => record.calls?.filter((call) => call.isError).length,
  attempts: (record) => record.attempts?.length,
  retries: (record) => record.attempts?.filter((attempt) => attempt.attempt > 0).length,
  step_failures: (record) => stepFailures(record.attempts),
};

export function evaluateMetric(check: MetricCheck, record: CheckRecord): CheckVerdict {
  const value = READERS[check.metric]?.(measured(record));
  if (value === undefined || !Number.isFinite(value)) throw new Error(`metric not recorded: ${check.metric}`);
  const { min, max } = check;
  if (min !== undefined && value < min) return { status: "fail", detail: `${check.metric} ${value} is under min ${min}` };
  if (max !== undefined && value > max) return { status: "fail", detail: `${check.metric} ${value} is over max ${max}` };
  return { status: "pass", detail: `${check.metric} ${value}` };
}

/** Drops each field whose observation is incomplete, so a reader finds it "not recorded" and not too low. */
function measured(record: CheckRecord): CheckRecord {
  if (record.partial) return { outcome: record.outcome, wallMs: record.wallMs };
  return record.attempts?.some(spendUnknown) ? { ...record, cost: undefined } : record;
}

/** A session cut off before its result message, as by a timeout, spent money and reports no usage. */
function spendUnknown({ launched, failure, usage }: CheckAttempt): boolean {
  return (launched === true || failure !== undefined) && usage === undefined;
}

/** First start to last end, so parallel steps are not counted twice. */
function attemptSpanMs(attempts: readonly CheckAttempt[]): number | undefined {
  const times = attempts.flatMap(({ startedAt, endedAt }) => [startedAt, endedAt]).map((time) => (time === undefined ? Number.NaN : Date.parse(time)));
  return times.length === 0 ? undefined : Math.max(...times) - Math.min(...times);
}

function stepFailures(attempts: CheckRecord["attempts"]): number | undefined {
  if (attempts?.some((attempt) => attempt.ok === undefined)) return undefined;
  return attempts?.filter((attempt) => attempt.ok === false).length;
}
