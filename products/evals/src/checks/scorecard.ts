import { pairedBootstrap, wilson } from "@titan-design/evidence/stats";
import { quantile } from "../bench/report/stats.js";
import { EFFICIENCY_METRICS } from "../spec/check.js";
import { ScorecardSchema, type CheckSpec, type Scorecard } from "../spec/index.js";
import { trialPassed, type CheckResult } from "./engine.js";
import { readMetric, type CheckRecord } from "./metric.js";

/** One trial of one variant with its check results, in the order of the suite's checks. */
export interface ScoredTrial {
  /** The case's content hash. */
  case: string;
  record: CheckRecord;
  /** Not read for an infra trial, so it may be empty there. */
  results: readonly CheckResult[];
}

export interface ScorecardOptions {
  snapshot: Scorecard["snapshot"];
  confidence?: number;
}

type Rate = Scorecard["success"];
type CaseRow = Scorecard["perCase"][number];
type CheckRows = Scorecard["checks"]["metric"];

const DEFAULT_CONFIDENCE = 0.95;

/** Aggregates one variant's trials. An infra trial is counted in `n` and its case's row, and scored nowhere. */
export function aggregateScorecard(
  trials: readonly ScoredTrial[],
  checks: readonly CheckSpec[],
  keys: Scorecard["keys"],
  { snapshot, confidence = DEFAULT_CONFIDENCE }: ScorecardOptions,
): Scorecard {
  const scored = trials.filter((trial) => !isInfra(trial));
  assertResultsMatch(scored, checks);
  const perCase = caseRows(trials);
  const passed = total(perCase.map((row) => row.passed));
  const complete = perCase.filter((row) => row.infraErrored === 0);
  return ScorecardSchema.parse({
    schema: "titan.scorecard/v1",
    keys,
    n: { cases: perCase.length, trials: trials.length, errored: scored.filter(isErrored).length, infraErrored: trials.length - scored.length },
    success: rateOf(passed, scored.length, confidence),
    passAllK: rateOf(complete.filter((row) => row.passed === row.trials).length, complete.length, confidence),
    checks: { metric: checkRows("metric", checks, scored), deterministic: checkRows("deterministic", checks, scored) },
    criteria: {},
    metrics: metricSummaries(scored),
    costPerSuccess: costPerSuccess(perCase, passed),
    overhead: { judgeUsd: 0, simOwnerUsd: 0 },
    perCase,
    controls: { planted: 0, caught: 0 },
    snapshot,
  });
}

/** A per-trial average of a case row: the share of trials that passed, or list-price cost. */
type PairedMetric = "success" | "cost_usd";

export interface PairedDelta {
  metric: PairedMetric;
  /** Mean of challenger minus champion, so a challenger win reads above 0 on `success` and below 0 on `cost_usd`. */
  delta: number;
  lower: number;
  upper: number;
  confidence: number;
  /** Cases paired; a case either side has no scored trial for is left out. */
  n: number;
}

export function pairedDelta(
  challenger: Scorecard,
  champion: Scorecard,
  metric: PairedMetric,
  { confidence = DEFAULT_CONFIDENCE, seed }: { confidence?: number; seed?: string | number } = {},
): PairedDelta {
  for (const key of ["suite", "judges"] as const) {
    if (challenger.keys[key] !== champion.keys[key]) throw new Error(`scorecards with different ${key} hashes are not comparable`);
  }
  const championRows = new Map(champion.perCase.filter(isScored).map((row) => [row.case, row]));
  const pairs = challenger.perCase.filter(isScored).flatMap((row) => {
    const other = championRows.get(row.case);
    return other ? [{ challenger: perTrial(row, metric), champion: perTrial(other, metric) }] : [];
  });
  if (pairs.length === 0) throw new Error("the scorecards share no scored case");
  const interval = pairedBootstrap(pairs.map((pair) => pair.challenger), pairs.map((pair) => pair.champion), { confidence, seed });
  return { metric, delta: interval.estimate, lower: interval.lower, upper: interval.upper, confidence, n: pairs.length };
}

const isInfra = (trial: ScoredTrial): boolean => trial.record.outcome === "infra";
const ranToEnd = (trial: ScoredTrial): boolean => trial.record.outcome === "passed-run";
/** A run that stopped early can still satisfy its checks (a cost cap, an absent tool), so the checks alone do not decide. */
const isPassed = (trial: ScoredTrial): boolean => ranToEnd(trial) && trialPassed(trial.results);
const isErrored = (trial: ScoredTrial): boolean => !ranToEnd(trial) || trial.results.some((result) => result.status === "error");
const isScored = (row: CaseRow): boolean => row.trials > row.infraErrored;
const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);

/** A trial with a missing result would otherwise pass: `trialPassed` cannot see a check that was never run. */
function assertResultsMatch(scored: readonly ScoredTrial[], checks: readonly CheckSpec[]): void {
  const expected = checks.map((check) => check.id);
  if (new Set(expected).size !== expected.length) throw new Error("two checks share an id, so their rows would merge");
  for (const trial of scored) {
    const actual = trial.results.map((result) => result.id);
    if (actual.length !== expected.length || actual.some((id, index) => id !== expected[index])) {
      throw new Error(`a trial of case ${trial.case} has results for [${actual.join(", ")}], expected [${expected.join(", ")}]`);
    }
  }
}

/** With nothing to score the rate is unknown, which the widest interval says. */
function rateOf(successes: number, n: number, confidence: number): Rate {
  if (n === 0) return { successes, n, rate: 0, lower: 0, upper: 1, confidence };
  const { estimate, lower, upper } = wilson(successes, n, { confidence });
  return { successes, n, rate: estimate, lower, upper, confidence };
}

function caseRows(trials: readonly ScoredTrial[]): CaseRow[] {
  return [...new Set(trials.map((trial) => trial.case))].map((caseHash) => {
    const ofCase = trials.filter((trial) => trial.case === caseHash);
    const scored = ofCase.filter((trial) => !isInfra(trial));
    return {
      case: caseHash,
      trials: ofCase.length,
      passed: scored.filter(isPassed).length,
      errored: scored.filter(isErrored).length,
      infraErrored: ofCase.length - scored.length,
      costUsd: costOfTrials(scored),
    };
  });
}

function costOfTrials(scored: readonly ScoredTrial[]): number | null {
  const costs = scored.flatMap((trial) => readMetric("cost_usd", trial.record) ?? []);
  return costs.length === scored.length ? total(costs) : null;
}

function costPerSuccess(perCase: readonly CaseRow[], passed: number): number | null {
  const costs = perCase.flatMap((row) => row.costUsd ?? []);
  return passed === 0 || costs.length < perCase.length ? null : total(costs) / passed;
}

function checkRows(family: CheckSpec["family"], checks: readonly CheckSpec[], scored: readonly ScoredTrial[]): CheckRows {
  const rowOf = (check: CheckSpec): CheckRows[string] => {
    const statuses = scored.flatMap((trial) => trial.results.filter((result) => result.id === check.id)).map((result) => result.status);
    const countOf = (status: CheckResult["status"]) => statuses.filter((candidate) => candidate === status).length;
    return { role: check.role, critical: check.critical ?? false, passed: countOf("pass"), failed: countOf("fail"), errored: countOf("error") };
  };
  return Object.fromEntries(checks.filter((check) => check.family === family).map((check) => [check.id, rowOf(check)]));
}

/** `n` is the trials that recorded the metric; one that no trial recorded has no row rather than a zero. */
function metricSummaries(scored: readonly ScoredTrial[]): Scorecard["metrics"] {
  const summaries: Scorecard["metrics"] = {};
  for (const metric of EFFICIENCY_METRICS) {
    const values = scored.flatMap((trial) => readMetric(metric, trial.record) ?? []);
    const median = quantile(values, 0.5);
    const p90 = quantile(values, 0.9);
    if (median !== null && p90 !== null) summaries[metric] = { median, p90, n: values.length };
  }
  return summaries;
}

function perTrial(row: CaseRow, metric: PairedMetric): number {
  const scored = row.trials - row.infraErrored;
  if (metric === "success") return row.passed / scored;
  if (row.costUsd === null) throw new Error(`cost was not recorded for every trial of case ${row.case}`);
  return row.costUsd / scored;
}
