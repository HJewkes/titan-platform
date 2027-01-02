import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRunResult } from "@titan-design/agent";
import { afterEach, describe, expect, it } from "vitest";
import { EFFICIENCY_METRICS } from "../spec/check.js";
import type { CheckSpec, StepSpec, TrialRecord, VariantSpec } from "../spec/index.js";
import { unvalidated } from "../test-fixtures.js";
import { createTrialHost, type TrialTopology } from "../trial/host.js";
import type { TrialRunRecord } from "../trial/record.js";
import type { TrialLaunch } from "../trial/routes.js";
import { evaluateChecks } from "./engine.js";

const MODEL = "claude-sonnet-5-5";
const step: StepSpec = { kind: "agent", runner: { via: "agent", harness: "claude-code" }, model: MODEL, prompt: { path: "p.md", sha256: "e".repeat(64) }, maxTurns: 4, maxBudgetUsd: 0.5, skills: [], onRestart: "repeat" };
const variant = unvalidated<VariantSpec>({ id: "two-step", steps: { first: step, second: step } });
const topology: TrialTopology = {
  steps: ["first", "second"],
  run: async (ctx) => {
    await ctx.dispatch("first", "go");
    await ctx.dispatch("second", "go");
  },
};
const trial = { trialId: "t", identity: unvalidated<TrialRecord>({}) };
const timedOut: AgentRunResult<unknown> = { ok: false, failure: { kind: "inactivity_timeout", reason: "no message for 1ms", timeoutMs: 1 } };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function trialFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "evals-host-records-"));
  dirs.push(dir);
  return join(dir, "trial.sqlite3");
}

function answerAfterCalling(tool: string, request: Parameters<TrialLaunch>[0]): AgentRunResult<unknown> {
  request.onMessage({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: tool }] } });
  const tokens = { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 1, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0.1, contextWindow: 0, maxOutputTokens: 0 };
  return { ok: true, output: "done", sessionId: "s", usage: { totalCostUsd: 0.1, modelUsage: { [MODEL]: tokens }, turns: 1, durationMs: 1 }, init: { model: MODEL, apiKeySource: undefined, tools: [], permissionMode: undefined, claudeCodeVersion: undefined } };
}

async function runTrial(launch: TrialLaunch): Promise<TrialRunRecord> {
  const host = createTrialHost({ variant, topology, dbPath: ":memory:", launch });
  try {
    return await host.run(trial);
  } finally {
    host.close();
  }
}

/** The first step calls `Write`, the host goes down during the second, and a new host finishes it with a `Read`. */
async function crashAndResume(): Promise<TrialRunRecord> {
  const dbPath = trialFile();
  let reachedSecond = () => {};
  const atSecond = new Promise<void>((resolve) => (reachedSecond = resolve));
  const crashing = createTrialHost({
    variant,
    topology,
    dbPath,
    launch: async (request) => {
      if (request.stepId === "first") return answerAfterCalling("Write", request);
      reachedSecond();
      return new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(new Error("session cut off")), { once: true }));
    },
  });
  crashing.run(trial).catch(() => undefined);
  await atSecond;
  crashing.close();
  const resumed = createTrialHost({ variant, topology, dbPath, launch: async (request) => answerAfterCalling("Read", request) });
  try {
    return await resumed.resume(trial);
  } finally {
    resumed.close();
  }
}

const capped = (scope: string): CheckSpec[] => EFFICIENCY_METRICS.map((metric) => ({ id: metric.replaceAll("_", "-"), family: "metric", role: "required", scope, metric, max: 1e15 }));
const trace = (type: "trace.tool_absent" | "trace.tool_called", params: Record<string, unknown>, scope = "trial"): CheckSpec => ({ id: "trace", family: "deterministic", role: "required", scope, type, params });
const statuses = (checks: CheckSpec[], record: TrialRunRecord) => evaluateChecks(checks, record).map((result) => result.status);
const spend = (scope: string) => capped(scope).filter((check) => check.family === "metric" && /^(cost|tokens)_/.test(check.metric));

describe("a trial whose launch timed out with no usage", () => {
  it("errors on every cost cap, at trial and at step scope", async () => {
    const record = await runTrial(async () => timedOut);

    expect(record.outcome).toBe("failed");
    for (const scope of ["trial", "first"]) expect(statuses(spend(scope), record)).toEqual(["error", "error", "error", "error"]);
  });

  it("errors rather than undercounting when another step did report usage", async () => {
    const record = await runTrial(async (request) => (request.stepId === "first" ? answerAfterCalling("Read", request) : timedOut));

    expect(record.cost.usd).toBe(0.1);
    expect(statuses(spend("trial"), record)).toEqual(["error", "error", "error", "error"]);
    expect(statuses(spend("first"), record)).toEqual(["pass", "pass", "pass", "pass"]);
  });

  it("errors on cost when the launch port itself throws", async () => {
    const record = await runTrial(async () => {
      throw new Error("spawn failed");
    });

    expect(statuses(spend("trial"), record)).toEqual(["error", "error", "error", "error"]);
  });
});

describe("a trial resumed after a crash", () => {
  it("errors on every metric and call check, at trial and at step scope", async () => {
    const record = await crashAndResume();

    expect(record).toMatchObject({ outcome: "passed-run", partial: true, calls: [{ stepId: "second", tool: "Read" }] });
    for (const scope of ["trial", "first", "second"]) {
      const checks = [...capped(scope), trace("trace.tool_absent", { tools: ["Write"] }, scope), trace("trace.tool_called", { tool: "Read" }, scope)];
      expect(statuses(checks, record)).toEqual(checks.map(() => "error"));
    }
  });

  it("still fails tool_absent on a call it does hold", async () => {
    expect(statuses([trace("trace.tool_absent", { tools: ["Read"] })], await crashAndResume())).toEqual(["fail"]);
  });

  it("is not partial when the file held no run to resume", async () => {
    const host = createTrialHost({ variant, topology, dbPath: trialFile(), launch: async (request) => answerAfterCalling("Read", request) });
    try {
      expect(await host.resume(trial)).not.toHaveProperty("partial");
    } finally {
      host.close();
    }
  });
});
