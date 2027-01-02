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
  /** Time the run spent waiting on a person. */
  humanWaitMs?: number;
}

type CheckAttempt = Pick<TrialAttempt, "stepId" | "attempt" | "ok" | "usage"> & Partial<Pick<TrialAttempt, "startedAt" | "endedAt">>;

export interface CheckVerdict {
  status: "pass" | "fail";
  detail: string;
}

type MetricCheck = Extract<CheckSpec, { family: "metric" }>;
type Reader = (record: CheckRecord) => number | undefined;

const READERS: Partial<Record<MetricCheck["metric"], Reader>> = {
  wall_ms: (record) => record.wallMs ?? attemptSpanMs(record.attempts ?? []),
  human_wait_ms: (record) => record.humanWaitMs,
  cost_usd: (record) => record.cost?.usd,
  tokens_in: (record) => record.cost?.tokensIn,
  tokens_out: (record) => record.cost?.tokensOut,
  tokens_cache_read: (record) => record.cost?.tokensCacheRead,
  turns: (record) => record.turns,
  tool_calls: (record) => record.calls?.length,
  tool_errors: (record) => record.calls?.filter((call) => call.isError).length,
  attempts: (record) => record.attempts?.length,
  retries: (record) => record.attempts?.filter((attempt) => attempt.attempt > 1).length,
  step_failures: (record) => stepFailures(record.attempts),
};

/** The metric's value, or undefined when the record does not hold it. */
export function readMetric(metric: MetricCheck["metric"], record: CheckRecord): number | undefined {
  const value = READERS[metric]?.(record);
  return Number.isFinite(value) ? value : undefined;
}

export function evaluateMetric(check: MetricCheck, record: CheckRecord): CheckVerdict {
  const value = readMetric(check.metric, record);
  if (value === undefined) throw new Error(`metric not recorded: ${check.metric}`);
  const { min, max } = check;
  if (min !== undefined && value < min) return { status: "fail", detail: `${check.metric} ${value} is under min ${min}` };
  if (max !== undefined && value > max) return { status: "fail", detail: `${check.metric} ${value} is over max ${max}` };
  return { status: "pass", detail: `${check.metric} ${value}` };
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
