import { SqliteGateStore, gateMigration, gateResolverMigration } from "@titan-design/hitl/sqlite";
import { openDatabase, runMigrations, type Db } from "@titan-design/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { StepFailedError } from "./step-errors.js";
import { routedRunner } from "./routed-runner.js";
import { WorkflowRuntime } from "./runtime.js";
import { workflowMigration, workflowOwnershipMigration } from "./store.js";
import { projectRunTrace } from "./trace-projection.js";
import type { DispatchOptions, StepRunOutcome, WorkflowEvent, WorkflowFn } from "./types.js";

const REFUSED: StepRunOutcome = { ok: false, error: "refused", retryable: false, errorClass: "busy", usage: { costUsd: 0.5 } };

function makeDb(): Db {
  const db = openDatabase(":memory:");
  runMigrations(db, [gateMigration(1), workflowMigration(2), workflowOwnershipMigration(3), gateResolverMigration(4)]);
  return db;
}

/** Catches the first step's failure and goes on; `seen` is what each drive caught. */
function goesOn(options: DispatchOptions, seen: unknown[]): WorkflowFn {
  return async (ctx) => {
    await ctx.dispatch("risky", "try", options).catch((error: unknown) => seen.push(error));
    await ctx.dispatch("after", "go");
    await ctx.dispatch("hangs", "wait");
  };
}

/** The first host dies inside `hangs`; the second replays the run from its record. */
async function restarted(options: DispatchOptions) {
  const db = makeDb();
  const seen: unknown[] = [];
  const events: WorkflowEvent[] = [];
  const risky = vi.fn(async () => REFUSED);
  const host = (hangs: () => Promise<StepRunOutcome>) => {
    const done = async (): Promise<StepRunOutcome> => ({ ok: true, output: "done" });
    const route = (match: string, run: () => Promise<StepRunOutcome>) => ({ match, onRestart: "repeat" as const, runner: { run } });
    const runner = routedRunner([route("risky", risky), route("after", done), route("hangs", hangs)]);
    const runtime = new WorkflowRuntime({ db, gates: new SqliteGateStore(db, { migrate: false }), runner, onEvent: (event) => events.push(event), gatePollMs: 10 });
    runtime.register("one", goesOn(options, seen), { strictReplay: true });
    return runtime;
  };
  const first = host(() => new Promise(() => undefined));
  const runId = first.start("one");
  await vi.waitFor(() => expect(first.status(runId)?.activeSteps.hangs).toBeDefined());
  first.shutdown();
  const second = host(async () => ({ ok: true, output: "done" }));
  await second.hydrate();
  return { run: await second.wait(runId), seen, events, risky, gates: new SqliteGateStore(db, { migrate: false }) };
}

describe("a dispatch that fails under recordFailure", () => {
  it("is thrown again on replay with the same reason, class and cost, without running or reporting the step again", async () => {
    const { run, seen, events, risky } = await restarted({ recordFailure: true });

    expect(run).toMatchObject({ status: "completed", error: null });
    expect(run.stepResults["risky:0"]).toMatchObject({ failure: { error: "refused", retryable: false, errorClass: "busy" }, usage: { costUsd: 0.5 } });
    expect(risky).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(2);
    for (const error of seen) expect(error).toBeInstanceOf(StepFailedError);
    expect(seen[1]).toMatchObject({ stepId: "risky", reason: "refused", retryable: false, errorClass: "busy", usage: { costUsd: 0.5 } });
    expect(events.filter((event) => event.type === "step_failed")).toHaveLength(1);
  });

  it("is a failed attempt in the run's trace", async () => {
    const { run, gates } = await restarted({ recordFailure: true });

    const attempts = projectRunTrace(run, { gates, digest: () => "0".repeat(64) }).filter((record) => record.kind === "attempt");

    expect(attempts.map((attempt) => [attempt.stepId, attempt.outcome])).toEqual([["risky", "failed"], ["after", "succeeded"], ["hangs", "succeeded"]]);
  });

  it("parks the replay without the option, since the record does not hold the failure", async () => {
    const { run } = await restarted({});

    expect(run).toMatchObject({ status: "recovery_required", error: expect.stringContaining('replay diverged: dispatch("risky") ran live') });
  });

  it("counts as a call, so dispatching the step again runs it live under the next key", async () => {
    const db = makeDb();
    const outcomes: StepRunOutcome[] = [REFUSED, { ok: true, output: "done" }];
    const runner = routedRunner([{ match: "risky", onRestart: "repeat", runner: { run: async () => outcomes.shift()! } }]);
    const runtime = new WorkflowRuntime({ db, gates: new SqliteGateStore(db, { migrate: false }), runner });
    runtime.register("again", async (ctx) => {
      await ctx.dispatch("risky", "try", { recordFailure: true }).catch(() => undefined);
      await ctx.dispatch("risky", "try", { recordFailure: true });
    });

    const run = await runtime.wait(runtime.start("again"));

    expect(run.status).toBe("completed");
    expect(run.stepResults["risky:0"]?.failure).toBeDefined();
    expect(run.stepResults["risky:1"]).toMatchObject({ output: "done" });
  });
});
