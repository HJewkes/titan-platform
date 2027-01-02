import { pairedBootstrap, wilson } from "@titan-design/evidence/stats";
import { describe, expect, it } from "vitest";
import { ScorecardSchema, type CheckSpec, type Scorecard } from "../spec/index.js";
import { asRecord, readScorecard } from "../test-fixtures.js";
import { evaluateChecks } from "./engine.js";
import type { CheckRecord } from "./metric.js";
import { aggregateScorecard, pairedDelta, type ScoredTrial } from "./scorecard.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const { keys, snapshot } = readScorecard();

const costCap: CheckSpec = { id: "cost-cap", family: "metric", role: "reported", scope: "trial", metric: "cost_usd", max: 0.25 };
const saysOk: CheckSpec = { id: "says-ok", family: "deterministic", role: "required", critical: true, scope: "trial", type: "output.regex", params: { pattern: "^ok$" } };
const checks = [costCap, saysOk];

const cost = (usd: number) => ({ usd, tokensIn: 10, tokensOut: 1, tokensCacheRead: 0 });

function trial(caseHash: string, record: Partial<CheckRecord> = {}, suite = checks): ScoredTrial {
  const full: CheckRecord = { outcome: "passed-run", output: "ok", cost: cost(0.1), ...record };
  return { case: caseHash, record: full, results: evaluateChecks(suite, full) };
}
const bad = (caseHash: string, record: Partial<CheckRecord> = {}) => trial(caseHash, { output: "no", ...record });
const infra = (caseHash: string, record: Partial<CheckRecord> = {}): ScoredTrial => ({ ...bad(caseHash, { outcome: "infra", ...record }), results: [] });
const aggregate = (trials: ScoredTrial[], confidence?: number, suite = checks) => aggregateScorecard(trials, suite, keys, { snapshot, confidence });

/** Every object in the tree, with the keys it holds. */
function objectsIn(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(objectsIn);
  if (typeof value !== "object" || value === null) return [];
  return [asRecord(value), ...Object.values(value).flatMap(objectsIn)];
}

describe("aggregateScorecard", () => {
  it("gives Wilson intervals for success over trials and passAllK over cases", () => {
    const card = aggregate([trial(A), trial(A), trial(B), bad(B), trial(C), trial(C)]);

    const [success, passAllK] = [wilson(5, 6), wilson(2, 3)];
    expect(card.success).toEqual({ successes: 5, n: 6, rate: success.estimate, lower: success.lower, upper: success.upper, confidence: 0.95 });
    expect(card.passAllK).toEqual({ successes: 2, n: 3, rate: passAllK.estimate, lower: passAllK.lower, upper: passAllK.upper, confidence: 0.95 });
  });

  it("counts errored and infra trials in n, and leaves infra out of success, cost and metrics", () => {
    const unpriced = trial(B, { cost: undefined });

    const card = aggregate([trial(A), infra(A, { cost: cost(9) }), unpriced, bad(B)]);

    expect(card.n).toEqual({ cases: 2, trials: 4, errored: 1, infraErrored: 1 });
    expect(card.success).toMatchObject({ successes: 2, n: 3 });
    expect(card.metrics.cost_usd).toEqual({ median: 0.1, p90: 0.1, n: 2 });
    expect(card.perCase).toEqual([
      { case: A, trials: 2, passed: 1, errored: 0, infraErrored: 1, costUsd: 0.1 },
      { case: B, trials: 2, passed: 1, errored: 1, infraErrored: 0, costUsd: null },
    ]);
  });

  it.each([
    { outcome: "passed-run", success: { successes: 2, n: 2 }, passAllK: { successes: 1, n: 1 }, errored: 0, infraErrored: 0, costPerSuccess: 0.1 },
    { outcome: "failed", success: { successes: 1, n: 2 }, passAllK: { successes: 0, n: 1 }, errored: 1, infraErrored: 0, costPerSuccess: 0.2 },
    { outcome: "infra", success: { successes: 1, n: 1 }, passAllK: { successes: 0, n: 0 }, errored: 0, infraErrored: 1, costPerSuccess: 0.1 },
  ] as const)("scores a $outcome trial by its outcome when all its checks pass", ({ outcome, errored, infraErrored, ...expected }) => {
    const card = aggregate([trial(A), trial(A, { outcome })]);

    expect(card.success).toMatchObject(expected.success);
    expect(card.passAllK).toMatchObject(expected.passAllK);
    expect(card.n).toMatchObject({ trials: 2, errored, infraErrored });
    expect(card.perCase).toMatchObject([{ passed: expected.success.successes, errored, infraErrored }]);
    expect(card.costPerSuccess).toBeCloseTo(expected.costPerSuccess);
  });

  it("passes no failed run under a suite with no required check", () => {
    const reportedOnly = [costCap];
    const failed = trial(A, { outcome: "failed" }, reportedOnly);

    const card = aggregate([failed, failed], undefined, reportedOnly);

    expect(card.success).toMatchObject({ successes: 0, n: 2 });
    expect(card.passAllK).toMatchObject({ successes: 0, n: 1 });
    expect(card.costPerSuccess).toBeNull();
    expect(card.n.errored).toBe(2);
    expect(card.perCase).toMatchObject([{ passed: 0, errored: 2 }]);
  });

  it("counts a failed run with an errored check once", () => {
    const card = aggregate([trial(A, { outcome: "failed", cost: undefined })]);

    expect(card.n.errored).toBe(1);
  });

  it("leaves a case with an infra trial out of passAllK, whichever way its other trials went", () => {
    const card = aggregate([trial(A), infra(A), bad(B), infra(B), trial(C), trial(C)]);

    expect(card.passAllK).toMatchObject({ successes: 1, n: 1 });
  });

  it("says nothing is known when every trial was infra", () => {
    const card = aggregate([infra(A)]);

    expect(card.success).toEqual({ successes: 0, n: 0, rate: 0, lower: 0, upper: 1, confidence: 0.95 });
    expect(card.metrics).toEqual({});
  });

  it("carries the given confidence and an n on every interval", () => {
    const card = aggregate([trial(A), bad(B)], 0.8);

    const intervals = objectsIn(card).filter((node) => "lower" in node || "upper" in node);
    expect(intervals).toHaveLength(2);
    for (const interval of intervals) expect(interval).toMatchObject({ confidence: 0.8, n: 2 });
    expect(card.success.lower).toBe(wilson(1, 2, { confidence: 0.8 }).lower);
  });

  it.each(["confidence", "n"])("has no valid interval without %s", (field) => {
    const rate = Object.fromEntries(Object.entries(readScorecard().success).filter(([key]) => key !== field));

    expect(ScorecardSchema.safeParse(readScorecard()).success).toBe(true);
    expect(ScorecardSchema.safeParse({ ...readScorecard(), success: rate }).success).toBe(false);
  });

  it("takes the median and p90 of each recorded metric and omits one no trial recorded", () => {
    const card = aggregate([0.1, 0.4, 0.2, 0.3].map((usd) => trial(A, { cost: cost(usd) })));

    expect(card.metrics.cost_usd?.median).toBeCloseTo(0.25);
    expect(card.metrics.cost_usd?.p90).toBeCloseTo(0.37);
    expect(Object.keys(card.metrics)).toEqual(["cost_usd", "tokens_in", "tokens_out", "tokens_cache_read"]);
  });

  it("divides the whole cost by the passes, and is null when nothing passed or a cost is missing", () => {
    expect(aggregate([trial(A, { cost: cost(0.2) }), bad(A, { cost: cost(0.4) })]).costPerSuccess).toBeCloseTo(0.6);
    expect(aggregate([bad(A)]).costPerSuccess).toBeNull();
    expect(aggregate([trial(A), trial(B, { cost: undefined })]).costPerSuccess).toBeNull();
  });

  it("refuses a trial that is missing a check's result, and a suite whose ids collide", () => {
    const partial = { ...trial(A), results: trial(A).results.slice(0, 1) };

    expect(() => aggregate([partial])).toThrow(/expected \[cost-cap, says-ok\]/);
    expect(() => aggregate([], undefined, [costCap, { ...saysOk, id: "cost-cap" }])).toThrow(/share an id/);
  });
});

describe("rows of different kinds", () => {
  const card = aggregate([trial(A, { cost: cost(0.5) }), bad(A), trial(B, { cost: undefined })]);

  it("keeps metric and deterministic checks in separate rows", () => {
    expect(card.checks).toEqual({
      metric: { "cost-cap": { role: "reported", critical: false, passed: 1, failed: 1, errored: 1 } },
      deterministic: { "says-ok": { role: "required", critical: true, passed: 2, failed: 1, errored: 0 } },
    });
    expect(card.criteria).toEqual({});
  });

  it("has no combined total, and the schema refuses one", () => {
    const expected = ["schema", "keys", "n", "success", "passAllK", "checks", "criteria", "metrics", "costPerSuccess", "overhead", "perCase", "controls", "snapshot"];

    expect(Object.keys(card).sort()).toEqual([...expected].sort());
    expect(Object.keys(ScorecardSchema.shape).sort()).toEqual([...expected].sort());
    expect(Object.keys(ScorecardSchema.shape.checks.shape)).toEqual(["metric", "deterministic"]);
    expect(objectsIn(card).flatMap(Object.keys).filter((key) => /overall|composite|total|combined|score$/i.test(key))).toEqual([]);
    expect(ScorecardSchema.safeParse({ ...card, overall: 0.9 }).success).toBe(false);
    expect(ScorecardSchema.safeParse({ ...card, checks: { ...card.checks, total: 3 } }).success).toBe(false);
  });
});

describe("pairedDelta", () => {
  const champion = aggregate([trial(A), bad(A), bad(B), bad(B), trial(C), trial(C)]);
  const challenger = aggregate([trial(B), bad(B), trial(A), trial(A), trial(C), trial(C)].map((scored) => ({ ...scored, record: { ...scored.record, cost: cost(0.05) } })));

  it("reads above 0 when the challenger wins, pairing rows by case and not by position", () => {
    const delta = pairedDelta(challenger, champion, "success", { seed: 7 });

    const expected = pairedBootstrap([0.5, 1, 1], [0, 0.5, 1], { seed: 7 });
    expect(delta).toEqual({ metric: "success", delta: expected.estimate, lower: expected.lower, upper: expected.upper, confidence: 0.95, n: 3 });
    expect(delta.delta).toBeGreaterThan(0);
    expect(pairedDelta(champion, challenger, "success").delta).toBeLessThan(0);
  });

  it("resamples with the given seed", () => {
    const costs = [0.01, 0.07, 0.02, 0.11, 0.05, 0.19, 0.03, 0.13];
    const cardOf = (scale: number) => aggregate(costs.map((usd, index) => trial(String(index).repeat(64), { cost: cost(usd * scale) })));
    const lowerWith = (seed: number) => pairedDelta(cardOf(3), cardOf(1), "cost_usd", { seed }).lower;

    expect(lowerWith(7)).toBe(pairedBootstrap(costs.map((usd) => usd * 3), costs, { seed: 7 }).lower);
    expect(lowerWith(7)).not.toBe(lowerWith(8));
  });

  it("compares cost per trial, so a cheaper challenger reads below 0", () => {
    expect(pairedDelta(challenger, champion, "cost_usd", { confidence: 0.8 })).toMatchObject({ delta: expect.closeTo(-0.05), confidence: 0.8, n: 3 });
  });

  it("reads below 0 for a challenger whose runs fail with passing checks", () => {
    const working = aggregate([trial(A), trial(B)]);
    const crashing = aggregate([trial(A, { outcome: "failed" }), trial(B, { outcome: "failed" })]);

    expect(pairedDelta(crashing, working, "success")).toMatchObject({ delta: -1, n: 2 });
  });

  it("does not score infra trials as failures, and leaves out a case with nothing scored", () => {
    const flaky = aggregate([trial(A), infra(A), infra(B), trial(C)]);

    expect(pairedDelta(flaky, champion, "success")).toMatchObject({ delta: 0.25, n: 2 });
  });

  it("refuses different suites or judges, no shared case, and a cost that was not recorded", () => {
    const rekeyed = (change: Partial<Scorecard["keys"]>): Scorecard => ({ ...challenger, keys: { ...keys, ...change } });

    expect(() => pairedDelta(rekeyed({ suite: A }), champion, "success")).toThrow(/different suite/);
    expect(() => pairedDelta(rekeyed({ judges: A }), champion, "success")).toThrow(/different judges/);
    expect(() => pairedDelta({ ...challenger, perCase: [] }, champion, "success")).toThrow(/no scored case/);
    expect(() => pairedDelta(aggregate([trial(A, { cost: undefined })]), champion, "cost_usd")).toThrow(/cost was not recorded/);
  });
});
