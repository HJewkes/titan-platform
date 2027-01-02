import { describe, expect, it } from "vitest";
import { EFFICIENCY_METRICS } from "../spec/check.js";
import type { CheckSpec, TrialRecord } from "../spec/index.js";
import { readSuite, readUnit, unvalidated } from "../test-fixtures.js";
import type { TrialRunRecord } from "../trial/record.js";
import { evaluateChecks, trialPassed } from "./engine.js";
import type { CheckRecord } from "./metric.js";

type Metric = (typeof EFFICIENCY_METRICS)[number];
type Bounds = { min?: number; max?: number; scope?: string; role?: CheckSpec["role"] };

const metric = (name: Metric, { scope = "trial", role = "required", ...bounds }: Bounds = {}): CheckSpec => ({ id: name.replaceAll("_", "-"), family: "metric", role, scope, metric: name, ...bounds });
const absent = (tool: string, scope: string): CheckSpec => ({ id: "absent", family: "deterministic", role: "required", scope, type: "trace.tool_absent", params: { tools: [tool] } });
const statusOf = (check: CheckSpec, record: CheckRecord) => evaluateChecks([check], record)[0]?.status;

const usage = (usd: number) => ({ usd, tokensIn: 100, tokensOut: 10, tokensCacheRead: 1000 });

/** Written by hand, as a transcript importer would build it: no trial host, identity or trial id. */
const record: CheckRecord = {
  outcome: "passed-run",
  output: JSON.stringify({ summary: "Ship it", actionItems: [] }),
  calls: [
    { stepId: "plan", tool: "Read", isError: false },
    { stepId: "plan-b", tool: "Write", isError: false },
    { stepId: "build/edit", tool: "Edit", isError: true },
  ],
  attempts: [
    { stepId: "plan", attempt: 1, ok: true, startedAt: "2027-01-01T00:00:00Z", endedAt: "2027-01-01T00:00:10Z", usage: usage(0.1) },
    { stepId: "build/edit", attempt: 1, ok: false, startedAt: "2027-01-01T00:00:05Z", endedAt: "2027-01-01T00:00:20Z", usage: usage(0.2) },
    { stepId: "build/edit", attempt: 2, ok: true, startedAt: "2027-01-01T00:00:20Z", endedAt: "2027-01-01T00:00:30Z", usage: usage(0.4) },
  ],
  cost: { usd: 0.7, tokensIn: 300, tokensOut: 30, tokensCacheRead: 3000 },
};

describe("evaluateChecks", () => {
  it("scores a hand-built record against a suite's checks with no trial host", () => {
    const checks = readSuite().checks;

    const results = evaluateChecks(checks, { ...record, cost: { usd: 0.2 } }, { outputSchema: readUnit().output });

    expect(results.map(({ id, role, critical, status }) => [id, role, critical, status])).toEqual([
      ["output-shape", "required", true, "pass"],
      ["cost-cap", "required", false, "pass"],
      ["summary-quality", "reported", false, "error"],
    ]);
    expect(trialPassed(results)).toBe(true);
  });

  it("accepts a trial host's record as it is", () => {
    const attempt = { stepId: "plan", attempt: 1, ok: true, startedAt: "2027-01-01T00:00:00Z", endedAt: "2027-01-01T00:00:01Z" };
    const trial: TrialRunRecord = { trialId: "t", identity: unvalidated<TrialRecord>({}), attempts: [attempt], calls: [], cost: usage(0.1), outcome: "passed-run" };

    expect(statusOf(metric("wall_ms", { min: 1000, max: 1000 }), trial)).toBe("pass");
  });

  it("a throwing check is error, and a failed required check fails the trial; a failed reported check does not", () => {
    const throwing: CheckSpec = { id: "bad-regex", family: "deterministic", role: "required", scope: "trial", type: "output.regex", params: { pattern: "(" } };
    const overCap = { max: 0.01 };

    const errored = evaluateChecks([throwing, metric("cost_usd")], record);

    expect(errored.map((result) => result.status)).toEqual(["error", "pass"]);
    expect(trialPassed(errored)).toBe(false);
    expect(trialPassed(evaluateChecks([metric("cost_usd", overCap)], record))).toBe(false);
    for (const role of ["reported", "scored"] as const) expect(trialPassed(evaluateChecks([metric("cost_usd", { ...overCap, role })], record))).toBe(true);
  });
});

describe("scope", () => {
  it("limits trace checks to one step's calls", () => {
    expect(statusOf(absent("Edit", "trial"), record)).toBe("fail");
    expect(statusOf(absent("Edit", "plan"), record)).toBe("pass");
    expect(statusOf(absent("Edit", "build/edit"), record)).toBe("fail");
  });

  it("matches a sub-unit prefix, and never a step that only shares leading letters", () => {
    expect(statusOf(absent("Edit", "build"), record)).toBe("fail");
    expect(statusOf(absent("Edit", "build/"), record)).toBe("fail");
    expect(statusOf(absent("Write", "plan"), record)).toBe("pass");
  });

  it("sums cost, attempts and wall time over the step's own attempts", () => {
    const exactly = (name: Metric, value: number, scope: string) => statusOf(metric(name, { min: value - 1e-9, max: value + 1e-9, scope }), record);
    expect(exactly("cost_usd", 0.6, "build/")).toBe("pass");
    expect(exactly("attempts", 2, "build/")).toBe("pass");
    expect(exactly("wall_ms", 25_000, "build/")).toBe("pass");
  });

  it("errors on a scope nothing was recorded for, and on a step's output, which the record does not hold", () => {
    const regex: CheckSpec = { id: "step-output", family: "deterministic", role: "required", scope: "plan", type: "output.regex", params: { pattern: "Ship" } };
    expect(statusOf(absent("Edit", "plam"), record)).toBe("error");
    expect(statusOf(regex, record)).toBe("error");
  });
});

describe("metric checks", () => {
  it.each<[Metric, number]>([
    ["wall_ms", 30_000],
    ["human_wait_ms", 500],
    ["cost_usd", 0.7],
    ["tokens_in", 300],
    ["tokens_out", 30],
    ["tokens_cache_read", 3000],
    ["turns", 4],
    ["tool_calls", 3],
    ["tool_errors", 1],
    ["attempts", 3],
    ["retries", 1],
    ["step_failures", 1],
  ])("reads %s and passes only inside its bounds", (name, value) => {
    const withTurns = { ...record, turns: 4, humanWaitMs: 500 };
    expect(statusOf(metric(name, { min: value, max: value }), withTurns)).toBe("pass");
    expect(statusOf(metric(name, { max: value - 0.01 }), withTurns)).toBe("fail");
    expect(statusOf(metric(name, { min: value + 0.01 }), withTurns)).toBe("fail");
  });

  it("prefers a recorded wall time over the attempts' span", () => {
    expect(statusOf(metric("wall_ms", { max: 5 }), { ...record, wallMs: 5 })).toBe("pass");
  });

  it("an unrecorded metric errors, never passes", () => {
    const results = evaluateChecks(EFFICIENCY_METRICS.map((name) => metric(name, { max: 1e9 })), { outcome: "passed-run" });

    expect(results.map((result) => [result.status, result.detail])).toEqual(EFFICIENCY_METRICS.map((name) => ["error", `metric not recorded: ${name}`]));
  });

  it("errors on wall time and failures when an attempt never settled", () => {
    const unsettled = { ...record, attempts: [{ stepId: "plan", attempt: 1, startedAt: "2027-01-01T00:00:00Z" }] };
    expect(statusOf(metric("wall_ms", { max: 1e9 }), unsettled)).toBe("error");
    expect(statusOf(metric("step_failures", { max: 0 }), unsettled)).toBe("error");
  });
});
