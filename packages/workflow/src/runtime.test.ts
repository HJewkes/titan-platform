import { randomUUID } from "node:crypto";
import { GateResolverRefused, type GateResolver, type GateStore } from "@titan-design/hitl";
import { SqliteGateStore, gateMigration, gateResolverMigration } from "@titan-design/hitl/sqlite";
import { openDatabase, runMigrations, type Db } from "@titan-design/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { RunContext, type ContextDeps } from "./context.js";
import { mapItems } from "./fan-out.js";
import { mustacheRenderer } from "./prompt.js";
import { inlineRunner } from "./runners.js";
import { WorkflowRuntime } from "./runtime.js";
import { parseSignal } from "./signals.js";
import { WorkflowRunStore, newRun, workflowMigration, workflowOwnershipMigration } from "./store.js";
import type {
  DurableStepOutcome,
  RecoverableStepRunner,
  StepReconcileOutcome,
  StepRunInput,
  StepRunOutcome,
  StepRunner,
  WorkflowEvent,
  WorkflowFn,
  WorkflowRun,
} from "./types.js";
import { GATE_CANCELLED_SIGNAL, WorkflowNotOwnedError } from "./types.js";

const OWNER: GateResolver = { class: "owner-terminal", id: "owner", channel: "test" };

function makeDb(): Db {
  const db = openDatabase(":memory:");
  runMigrations(db, [gateMigration(1), workflowMigration(2), workflowOwnershipMigration(3), gateResolverMigration(4)]);
  return db;
}

function runtime(db: Db, runner: StepRunner, events: WorkflowEvent[] = [], extra: Partial<ConstructorParameters<typeof WorkflowRuntime>[0]> = {}): WorkflowRuntime {
  const gates = new SqliteGateStore(db, { migrate: false });
  return new WorkflowRuntime({ db, gates, runner, onEvent: (e) => events.push(e), gatePollMs: 10, ...extra });
}

const twoSteps: WorkflowFn = async (ctx) => {
  const plan = await ctx.dispatch("plan", "Plan {{brief}} for {{WORKFLOW_NAME}}");
  await ctx.dispatch("review", "Review:\n{{STEP_OUTPUT_PLAN}}", { model: "haiku" });
  if (plan.signal === "needs_revision") await ctx.dispatch("plan", "Revise");
};

const mixedStep: WorkflowFn = async (ctx) => {
  await ctx.dispatch("x", "draft");
  await ctx.assisted("x", "Approve?");
};

const interview: WorkflowFn = async (ctx) => {
  for (let round = 1; round <= 2; round += 1) await ctx.assisted("ask", `Question ${round}?`);
};

function gatesOpened(events: WorkflowEvent[]): Extract<WorkflowEvent, { type: "gate_opened" }>[] {
  return events.filter((e): e is Extract<WorkflowEvent, { type: "gate_opened" }> => e.type === "gate_opened");
}

async function answerInterview(rt: WorkflowRuntime, runId: string, events: WorkflowEvent[], answers: string[]): Promise<WorkflowRun> {
  for (const [index, answer] of answers.entries()) {
    await vi.waitFor(() => expect(gatesOpened(events)).toHaveLength(index + 1));
    rt.signal(runId, "ask", { signal: answer }, OWNER);
  }
  return rt.wait(runId);
}

function replayDeps(gates: GateStore): ContextDeps {
  return {
    gates,
    runner: inlineRunner(() => "unused"),
    render: mustacheRenderer,
    parseSignal,
    emit: () => undefined,
    maxRetries: 1,
    gatePollMs: 10,
    maxStepDataBytes: 65_536,
    executionId: () => "unused",
    save: () => undefined,
    recovered: new Map(),
  };
}

describe("WorkflowRuntime", () => {
  it("runs dispatch steps through the runner with rendered prompts and parses signals", async () => {
    const db = makeDb();
    const seen: StepRunInput[] = [];
    const runner = inlineRunner((input) => {
      seen.push(input);
      if (input.stepId === "plan") return input.iteration === 0 ? "a plan\n<!-- signal: needs_revision -->" : "a revised plan";
      return "looks good";
    });
    const events: WorkflowEvent[] = [];
    const rt = runtime(db, runner, events);
    rt.register("demo", twoSteps);
    const runId = rt.start("demo", { brief: "ship it" });
    const run = await rt.wait(runId);

    expect(run.status).toBe("completed");
    expect(seen.map((s) => `${s.stepId}:${s.iteration}`)).toEqual(["plan:0", "review:0", "plan:1"]);
    expect(seen[0]!.prompt).toBe("Plan ship it for demo");
    expect(seen[1]!.prompt).toContain("a plan");
    expect(seen[1]!.model).toBe("haiku");
    expect(run.stepResults["plan:0"]).toMatchObject({ signal: "needs_revision", iteration: 0 });
    expect(run.stepResults["plan:1"]).toMatchObject({ signal: null, iteration: 1 });
    expect(events.map((e) => e.type)).toEqual(["step_started", "step_complete", "step_started", "step_complete", "step_started", "step_complete", "workflow_complete"]);
    expect(rt.status(runId)?.status).toBe("completed");
  });

  it("commits a start hook's write together with the run it starts", async () => {
    const db = makeDb();
    db.exec("CREATE TABLE claim (run_id TEXT NOT NULL)");
    const rt = runtime(db, inlineRunner(() => "ok"));
    rt.register("demo", twoSteps);

    const runId = rt.start("demo", {}, { onStart: (id) => void db.prepare("INSERT INTO claim (run_id) VALUES (?)").run(id) });

    expect(db.prepare("SELECT run_id FROM claim").all()).toEqual([{ run_id: runId }]);
    expect((await rt.wait(runId)).status).toBe("completed");
  });

  it("a start hook that throws leaves no run, its own writes undone, and nothing launched", () => {
    const db = makeDb();
    db.exec("CREATE TABLE claim (run_id TEXT NOT NULL)");
    const seen: StepRunInput[] = [];
    const rt = runtime(db, inlineRunner((input) => (seen.push(input), "ok")));
    rt.register("demo", twoSteps);

    const start = (): string =>
      rt.start("demo", {}, {
        onStart: (id) => {
          db.prepare("INSERT INTO claim (run_id) VALUES (?)").run(id);
          throw new Error("crashed before the hook finished");
        },
      });

    expect(start).toThrow(/crashed before the hook finished/);
    expect(rt.list(["running", "paused", "completed", "failed", "cancelled"])).toEqual([]);
    expect(db.prepare("SELECT run_id FROM claim").all()).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("retries a retryable failure once and then fails the run", async () => {
    const db = makeDb();
    let calls = 0;
    const flaky: StepRunner = { run: async () => ({ ok: false, error: `boom ${++calls}`, retryable: true }) };
    const events: WorkflowEvent[] = [];
    const rt = runtime(db, flaky, events);
    rt.register("flaky", async (ctx) => {
      await ctx.dispatch("only", "x");
    });
    const run = await rt.wait(rt.start("flaky"));
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/step only \(iteration 0\) failed: boom 2/);
    expect(calls).toBe(2);
    expect(events.filter((e) => e.type === "step_retry")).toHaveLength(1);
    expect(events.filter((e) => e.type === "step_failed")).toEqual([{ type: "step_failed", runId: run.id, stepId: "only", error: "boom 2", at: expect.any(String) }]);
    expect(events.at(-1)).toMatchObject({ type: "workflow_failed" });
  });

  it("finishes a run whose process stalled past its lease mid-step, when no other runtime claimed it", async () => {
    const db = makeDb();
    const clock = { now: Date.parse("2026-01-01T00:00:00Z") };
    const stalled = inlineRunner(() => {
      clock.now += 90_000;
      return "done";
    });
    const rt = runtime(db, stalled, [], { now: () => clock.now, leaseMs: 30_000 });
    rt.register("slow", async (ctx) => void (await ctx.dispatch("work", "x")));

    const run = await rt.wait(rt.start("slow"));

    expect(run).toMatchObject({ status: "completed", error: null });
  });

  it("emits step_failed for a failing mapItems item while the run goes on", async () => {
    const db = makeDb();
    const runner: StepRunner = { run: async (input) => (input.prompt === "bad" ? { ok: false, error: "item broke", retryable: false } : { ok: true, output: "fine" }) };
    const events: WorkflowEvent[] = [];
    const rt = runtime(db, runner, events);
    rt.register("fan", async (ctx) => {
      await mapItems(ctx, "items", ["good", "bad"], (item, stepId, c) => c.dispatch(stepId, item), { key: (item) => item });
    });
    const run = await rt.wait(rt.start("fan"));
    expect(run.status).toBe("completed");
    expect(events.filter((e) => e.type === "step_failed")).toEqual([{ type: "step_failed", runId: run.id, stepId: "items/bad", error: "item broke", at: expect.any(String) }]);
  });

  it("seeds merge data into params and record each call of a step id under its own key", async () => {
    const db = makeDb();
    const seed = vi.fn(async () => ({ data: { planId: "P-1" }, output: "seeded" }));
    const rt = runtime(db, inlineRunner((i) => `got ${i.prompt}`));
    rt.register("seeded", async (ctx) => {
      await ctx.seed("seed", seed);
      await ctx.seed("seed", seed);
      await ctx.dispatch("use", "plan {{PLAN_ID}} / {{planId}}");
    });
    const run = await rt.wait(rt.start("seeded"));
    expect(seed).toHaveBeenCalledTimes(2);
    expect(Object.keys(run.stepResults)).toEqual(["seed", "seed:1", "use:0"]);
    expect(run.params.planId).toBe("P-1");
    expect(run.stepResults["use:0"]?.output).toBe("got plan P-1 / P-1");
  });

  it("pauses on an assisted step as a durable gate and resumes when signalled from outside", async () => {
    const db = makeDb();
    const events: WorkflowEvent[] = [];
    const rt = runtime(db, inlineRunner(() => "ok"), events);
    rt.register("gated", async (ctx) => {
      await ctx.dispatch("draft", "draft");
      const answer = await ctx.assisted("approve", "Approve the draft?");
      if (answer.signal === "approved") await ctx.dispatch("ship", "ship");
    });
    const runId = rt.start("gated");
    await vi.waitFor(() => expect(rt.status(runId)?.status).toBe("paused"));
    expect(events.find((e) => e.type === "gate_opened")).toMatchObject({ gateId: `${runId}/approve` });

    rt.signal(runId, "approve", { signal: "approved", by: "reviewer" }, OWNER);
    const run = await rt.wait(runId);
    expect(run.status).toBe("completed");
    expect(run.stepResults.approve).toMatchObject({ signal: "approved", data: { signal: "approved", by: "reviewer" } });
    expect(run.stepResults["ship:0"]).toBeDefined();
  });

  it("hydrate leaves an excluded run unclaimed and still hydrates the rest", async () => {
    const db = makeDb();
    const first = runtime(db, inlineRunner(() => "ok"));
    const gated: WorkflowFn = async (ctx) => void (await ctx.assisted("approve", "ok?"));
    first.register("gated", gated);
    const kept = first.start("gated");
    const skipped = first.start("gated");
    await vi.waitFor(() => expect([kept, skipped].map((id) => first.status(id)?.status)).toEqual(["paused", "paused"]));
    first.shutdown();

    const second = runtime(db, inlineRunner(() => "ok"));
    second.register("gated", gated);
    expect(await second.hydrate({ exclude: new Set([skipped]) })).toEqual([kept]);
    expect(await second.hydrate()).toEqual([skipped]);
  });

  it("replays a paused run after a restart without re-running finished steps", async () => {
    const db = makeDb();
    const first = runtime(db, inlineRunner(() => "drafted"));
    const gated: WorkflowFn = async (ctx) => {
      await ctx.dispatch("draft", "draft");
      await ctx.assisted("approve", "ok?");
      await ctx.dispatch("ship", "ship");
    };
    first.register("gated", gated);
    const runId = first.start("gated");
    await vi.waitFor(() => expect(first.status(runId)?.status).toBe("paused"));
    first.shutdown();
    expect(first.status(runId)?.status).toBe("paused");

    const dispatched: string[] = [];
    const second = runtime(db, inlineRunner((i) => {
      dispatched.push(i.stepId);
      return "shipped";
    }));
    second.register("gated", gated);
    expect(await second.hydrate()).toEqual([runId]);
    await vi.waitFor(() => expect(second.status(runId)?.currentStep).toBe("approve"));
    second.signal(runId, "approve", {}, OWNER);
    const run = await second.wait(runId);
    expect(run.status).toBe("completed");
    expect(dispatched).toEqual(["ship"]);
    expect(run.stepResults["draft:0"]?.output).toBe("drafted");
  });

  it("opens a fresh gate for every assisted call that repeats a step id", async () => {
    const db = makeDb();
    const events: WorkflowEvent[] = [];
    const rt = runtime(db, inlineRunner(() => "ok"), events);
    rt.register("interview", interview);
    const runId = rt.start("interview");
    const run = await answerInterview(rt, runId, events, ["first", "second"]);

    expect(run.status).toBe("completed");
    expect(gatesOpened(events).map((e) => [e.gateId, e.prompt])).toEqual([[`${runId}/ask`, "Question 1?"], [`${runId}/ask:1`, "Question 2?"]]);
    expect(run.stepResults.ask).toMatchObject({ iteration: 0, signal: "first" });
    expect(run.stepResults["ask:1"]).toMatchObject({ iteration: 1, signal: "second" });
  });

  it("replays answered gates after a restart without reopening them", async () => {
    const db = makeDb();
    const first = runtime(db, inlineRunner(() => "ok"));
    first.register("interview", interview);
    const runId = first.start("interview");
    await vi.waitFor(() => expect(first.status(runId)?.status).toBe("paused"));
    first.signal(runId, "ask", { signal: "first" }, OWNER);
    await vi.waitFor(() => expect(first.status(runId)).toMatchObject({ status: "paused", stepResults: { ask: { signal: "first" } } }));
    first.shutdown();

    const events: WorkflowEvent[] = [];
    const second = runtime(db, inlineRunner(() => "ok"), events);
    second.register("interview", interview);
    expect(await second.hydrate()).toEqual([runId]);
    second.signal(runId, "ask", { signal: "second" }, OWNER);
    const run = await second.wait(runId);

    expect(run.status).toBe("completed");
    expect(gatesOpened(events)).toEqual([]);
    expect(run.stepResults["ask:1"]).toMatchObject({ iteration: 1, signal: "second" });
  });

  describe("a paused run whose gate row is gone at hydrate", () => {
    async function pausedThenGateDeleted(): Promise<{ db: Db; runId: string; gateId: string }> {
      const db = makeDb();
      const first = runtime(db, inlineRunner(() => "ok"));
      first.register("interview", interview);
      const runId = first.start("interview");
      await vi.waitFor(() => expect(first.status(runId)?.status).toBe("paused"));
      first.signal(runId, "ask", { signal: "first" }, OWNER);
      await vi.waitFor(() => expect(first.status(runId)).toMatchObject({ status: "paused", stepResults: { ask: { signal: "first" } } }));
      first.shutdown();
      const gateId = `${runId}/ask:1`;
      db.prepare(`DELETE FROM "hitl_gate" WHERE id = ?`).run(gateId);
      return { db, runId, gateId };
    }

    async function hydrateHeld(db: Db, runId: string, events: WorkflowEvent[] = []): Promise<{ rt: WorkflowRuntime; run: WorkflowRun }> {
      const rt = runtime(db, inlineRunner(() => "ok"), events);
      rt.register("interview", interview);
      await rt.hydrate();
      return { rt, run: await rt.wait(runId) };
    }

    it("holds the run for recovery and names the gate instead of opening a fresh one", async () => {
      const { db, runId, gateId } = await pausedThenGateDeleted();
      const events: WorkflowEvent[] = [];

      const { run } = await hydrateHeld(db, runId, events);

      expect(run).toMatchObject({ status: "recovery_required", currentStep: "ask" });
      expect(run.error).toContain(gateId);
      expect(events).toContainEqual({ type: "workflow_recovery_required", runId, stepId: "ask", evidence: run.error, gateId, at: expect.any(String) });
      expect(gatesOpened(events)).toEqual([]);
      expect(new SqliteGateStore(db, { migrate: false }).get(gateId)).toBeUndefined();
    });

    it("stays held on a later hydrate, and resumes once the gate row is restored", async () => {
      const { db, runId, gateId } = await pausedThenGateDeleted();
      await hydrateHeld(db, runId);
      const events: WorkflowEvent[] = [];

      expect((await hydrateHeld(db, runId, events)).run.status).toBe("recovery_required");
      expect(gatesOpened(events)).toEqual([]);

      new SqliteGateStore(db, { migrate: false }).create({ id: gateId, prompt: "Question 2?" });
      const restored = runtime(db, inlineRunner(() => "ok"));
      restored.register("interview", interview);
      expect(await restored.hydrate()).toEqual([runId]);
      await vi.waitFor(() => expect(restored.status(runId)?.status).toBe("paused"));
      restored.signal(runId, "ask", { signal: "second" }, OWNER);
      expect((await restored.wait(runId)).status).toBe("completed");
    });

    it("lets the operator cancel the held run", async () => {
      const { db, runId } = await pausedThenGateDeleted();
      const { rt } = await hydrateHeld(db, runId);

      rt.cancel(runId, "gate lost");

      expect(rt.status(runId)).toMatchObject({ status: "cancelled", error: "gate lost" });
    });
  });

  it("resumes onto a paused gate that still exists without reopening or touching it", async () => {
    const db = makeDb();
    const first = runtime(db, inlineRunner(() => "ok"));
    first.register("interview", interview);
    const runId = first.start("interview");
    await vi.waitFor(() => expect(first.status(runId)?.status).toBe("paused"));
    first.shutdown();
    const gates = new SqliteGateStore(db, { migrate: false });
    const before = gates.get(`${runId}/ask`);

    const events: WorkflowEvent[] = [];
    const second = runtime(db, inlineRunner(() => "ok"), events);
    second.register("interview", interview);
    expect(await second.hydrate()).toEqual([runId]);
    await vi.waitFor(() => expect(second.status(runId)?.status).toBe("paused"));

    expect(gates.get(`${runId}/ask`)).toEqual(before);
    expect(events.filter((e) => e.type === "gate_opened" || e.type === "workflow_recovery_required")).toEqual([]);
    second.signal(runId, "ask", { signal: "first" }, OWNER);
    await vi.waitFor(() => expect(gatesOpened(events)).toHaveLength(1));
    second.signal(runId, "ask", { signal: "second" }, OWNER);
    expect((await second.wait(runId)).status).toBe("completed");
  });

  it("gives a gate its own key when the step id is also a dispatch step", async () => {
    const db = makeDb();
    const events: WorkflowEvent[] = [];
    const rt = runtime(db, inlineRunner(() => "drafted"), events);
    rt.register("mixed", mixedStep);
    const runId = rt.start("mixed");
    await vi.waitFor(() => expect(gatesOpened(events)).toHaveLength(1));
    rt.signal(runId, "x", { signal: "approved" }, OWNER);
    const run = await rt.wait(runId);

    expect(gatesOpened(events).map((e) => e.gateId)).toEqual([`${runId}/x:1`]);
    expect(run.stepResults["x:0"]).toMatchObject({ iteration: 0, output: "drafted" });
    expect(run.stepResults["x:1"]).toMatchObject({ iteration: 1, signal: "approved" });

    const gates = new SqliteGateStore(db, { migrate: false });
    const create = vi.spyOn(gates, "create");
    const replayed = new RunContext(structuredClone(run), replayDeps(gates), new AbortController());
    await mixedStep(replayed);
    expect(create).not.toHaveBeenCalled();
  });

  it("adopts a gate a 0.2 run left pending under the bare step id", async () => {
    const db = makeDb();
    const gates = new SqliteGateStore(db, { migrate: false });
    const store = new WorkflowRunStore(db);
    const legacy = newRun(randomUUID(), "mixed", {});
    legacy.status = "paused";
    legacy.currentStep = "x";
    legacy.stepResults["x:0"] = { stepId: "x", iteration: 0, agentId: null, signal: null, completedAt: "2026-09-18T00:00:00.000Z", output: "drafted" };
    store.create(legacy);
    gates.create({ id: `${legacy.id}/x`, prompt: "Approve?" });

    const events: WorkflowEvent[] = [];
    const rt = runtime(db, inlineRunner(() => "drafted"), events);
    rt.register("mixed", mixedStep);
    expect(await rt.hydrate()).toEqual([legacy.id]);
    rt.signal(legacy.id, "x", { signal: "approved" }, OWNER);
    const run = await rt.wait(legacy.id);

    expect(run.status).toBe("completed");
    expect(gatesOpened(events)).toEqual([]);
    expect(gates.listPending()).toEqual([]);
    expect(run.stepResults["x:1"]).toMatchObject({ iteration: 1, signal: "approved" });
  });

  it("replays a completed run from its memoized answers without opening a gate", async () => {
    const db = makeDb();
    const events: WorkflowEvent[] = [];
    const rt = runtime(db, inlineRunner(() => "ok"), events);
    rt.register("interview", interview);
    const runId = rt.start("interview");
    const completed = await answerInterview(rt, runId, events, ["first", "second"]);
    const gates = new SqliteGateStore(db, { migrate: false });
    const create = vi.spyOn(gates, "create");

    const answers: (string | null)[] = [];
    const ctx = new RunContext(structuredClone(completed), replayDeps(gates), new AbortController());
    for (let round = 0; round < 2; round += 1) answers.push((await ctx.assisted("ask", "unused")).signal);

    expect(answers).toEqual(["first", "second"]);
    expect(create).not.toHaveBeenCalled();
  });

  it("cancels a running workflow: the runner's signal fires and the run is marked cancelled", async () => {
    const db = makeDb();
    const runner: StepRunner = {
      run: (input) =>
        new Promise((resolve) => {
          input.signal.addEventListener("abort", () => resolve({ ok: false, error: "aborted", retryable: false }));
        }),
    };
    const events: WorkflowEvent[] = [];
    const rt = runtime(db, runner, events);
    rt.register("slow", async (ctx) => {
      await ctx.dispatch("wait", "wait");
    });
    const runId = rt.start("slow");
    await vi.waitFor(() => expect(events.some((e) => e.type === "step_started")).toBe(true));
    rt.cancel(runId, "operator stopped it");
    const run = await rt.wait(runId);
    expect(run).toMatchObject({ status: "cancelled", error: "operator stopped it" });
    expect(rt.list(["cancelled"]).map((r) => r.id)).toEqual([runId]);
  });

  it("reconciles a durable terminal outcome without dispatching again", async () => {
    const db = makeDb();
    const firstRunner: RecoverableStepRunner = {
      dispatch: async (input) => ({ executionId: input.executionId, requestKey: input.requestKey, runnerRef: "execution-1", completion: new Promise(() => undefined) }),
      reconcile: async () => ({ kind: "unknown", evidence: "not used before restart" }),
    };
    const first = runtime(db, firstRunner, [], { executionId: () => "execution-1" });
    const wf: WorkflowFn = async (ctx) => {
      await ctx.dispatch("long", "long");
    };
    first.register("wf", wf);
    const runId = first.start("wf");
    await vi.waitFor(() => expect(first.status(runId)?.activeSteps.long).toBeDefined());
    first.shutdown();

    const dispatch = vi.fn();
    const attaching: RecoverableStepRunner = {
      dispatch,
      reconcile: async () => ({
        kind: "terminal",
        outcome: { kind: "succeeded", output: "finished while we were down\n<!-- signal: approved -->" },
        evidence: "ledger terminal",
      }),
    };
    const second = runtime(db, attaching);
    second.register("wf", wf);
    await second.hydrate();
    const run = await second.wait(runId);
    expect(run.status).toBe("completed");
    expect(run.stepResults["long:0"]).toMatchObject({ output: expect.stringContaining("finished"), signal: "approved" });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("persists a recoverable dispatch acknowledgement before completion", async () => {
    const db = makeDb();
    const completion = deferred<DurableStepOutcome>();
    const runner: RecoverableStepRunner = {
      dispatch: async (input) => ({
        executionId: input.executionId,
        requestKey: input.requestKey,
        runnerRef: "runner-17",
        completion: completion.promise,
      }),
      reconcile: async () => ({ kind: "unknown", evidence: "not used" }),
    };
    const rt = runtime(db, runner, [], { executionId: () => "execution-17" });
    rt.register("durable", oneDispatch);
    const runId = rt.start("durable");

    await vi.waitFor(() => expect(new WorkflowRunStore(db).get(runId)?.activeSteps.work).toMatchObject({
      kind: "recoverable",
      executionId: "execution-17",
      requestKey: expect.stringContaining(encodeURIComponent(runId)),
      runnerRef: "runner-17",
    }));
    completion.resolve({ kind: "succeeded", output: "done" });
    expect(await rt.wait(runId)).toMatchObject({ status: "completed", stepResults: { "work:0": { output: "done" } } });
  });

  it("keeps deprecated legacy attach working when it returns a terminal success", async () => {
    const db = makeDb();
    const first = runtime(db, { run: () => new Promise<StepRunOutcome>(() => undefined) });
    first.register("legacy", oneDispatch);
    const runId = first.start("legacy");
    await vi.waitFor(() => expect(first.status(runId)?.activeSteps.work).toBeDefined());
    first.shutdown();

    const run = vi.fn(async () => ({ ok: true as const, output: "must not redispatch" }));
    const second = runtime(db, { run, attach: async () => ({ ok: true, output: "attached result" }) });
    second.register("legacy", oneDispatch);
    expect(await second.hydrate()).toEqual([runId]);
    expect(await second.wait(runId)).toMatchObject({ status: "completed", stepResults: { "work:0": { output: "attached result" } } });
    expect(run).not.toHaveBeenCalled();
  });

  it("requires recovery for a legacy step that cannot attach after restart", async () => {
    const { db, runId } = await abandonedLegacyRun();
    const run = vi.fn(async () => ({ ok: true as const, output: "unsafe duplicate" }));
    const second = runtime(db, { run });
    second.register("legacy", oneDispatch);

    expect(await second.hydrate()).toEqual([]);
    expect(second.status(runId)).toMatchObject({
      status: "recovery_required",
      activeSteps: { work: { recovery: { kind: "legacy_unrecoverable" } } },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("bounds a hanging legacy attach and persists recovery_required", async () => {
    const { db, runId } = await abandonedLegacyRun();
    const attach = vi.fn(() => new Promise<StepRunOutcome>(() => undefined));
    const second = runtime(db, { run: async () => ({ ok: true, output: "unsafe" }), attach }, [], { reconcileTimeoutMs: 10 });
    second.register("legacy", oneDispatch);

    expect(await second.hydrate()).toEqual([]);
    expect(second.status(runId)).toMatchObject({ status: "recovery_required", error: expect.stringContaining("timed out") });
    expect(attach).toHaveBeenCalledOnce();
  });

  it("bounds a hanging durable reconciliation without dispatching", async () => {
    const { db, runId } = await abandonedRecoverableRun();
    const dispatch = vi.fn();
    const second = runtime(db, {
      dispatch,
      reconcile: () => new Promise(() => undefined),
    }, [], { reconcileTimeoutMs: 10 });
    second.register("durable", oneDispatch);

    expect(await second.hydrate()).toEqual([]);
    expect(second.status(runId)).toMatchObject({ status: "recovery_required", error: expect.stringContaining("timed out") });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does not redispatch an unknown recoverable execution", async () => {
    const { db, runId } = await abandonedRecoverableRun();
    const dispatch = vi.fn();
    const second = runtime(db, {
      dispatch,
      reconcile: async () => ({ kind: "unknown", evidence: "ledger unavailable" }),
    });
    second.register("durable", oneDispatch);

    expect(await second.hydrate()).toEqual([]);
    expect(second.status(runId)).toMatchObject({
      status: "recovery_required",
      activeSteps: { work: { recovery: { kind: "unknown", evidence: "ledger unavailable" } } },
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does not re-adopt a run it parked because the workflow returned with a step unfinished", async () => {
    const db = makeDb();
    const first = runtime(db, pendingRecoverable(deferred<DurableStepOutcome>().promise), [], { executionId: () => "execution-held" });
    first.register("durable", oneDispatch);
    const runId = first.start("durable");
    await vi.waitFor(() => expect(first.status(runId)?.activeSteps.work?.runnerRef).toBe("execution-held"));
    first.shutdown();

    const events: WorkflowEvent[] = [];
    const second = runtime(db, {
      dispatch: async () => { throw new Error("must not redispatch"); },
      reconcile: async () => ({ kind: "running", runnerRef: "execution-held", completion: new Promise<never>(() => undefined), evidence: "still running" }),
    }, events);
    second.register("durable", async () => undefined);

    expect(await second.hydrate()).toEqual([runId]);
    await vi.waitFor(() => expect(second.status(runId)?.status).toBe("recovery_required"));
    const parkedAt = new WorkflowRunStore(db).get(runId)?.revision;

    expect(await second.hydrate()).toEqual([]);
    expect(await second.hydrate()).toEqual([]);
    expect(new WorkflowRunStore(db).get(runId)?.revision).toBe(parkedAt);
    expect(events.filter((e) => e.type === "workflow_recovery_required")).toHaveLength(1);
  });

  it("can reconcile a recovery_required execution on a later hydrate", async () => {
    const { db, runId } = await abandonedRecoverableRun();
    const unavailable = runtime(db, {
      dispatch: async () => { throw new Error("must not redispatch"); },
      reconcile: async () => ({ kind: "unknown", evidence: "ledger temporarily unavailable" }),
    });
    unavailable.register("durable", oneDispatch);
    await unavailable.hydrate();
    expect(unavailable.status(runId)?.status).toBe("recovery_required");

    const restored = runtime(db, {
      dispatch: async () => { throw new Error("must not redispatch"); },
      reconcile: async () => ({
        kind: "terminal",
        outcome: { kind: "succeeded", output: "read after recovery" },
        evidence: "ledger restored",
      }),
    });
    restored.register("durable", oneDispatch);
    expect(await restored.hydrate()).toEqual([runId]);
    expect(await restored.wait(runId)).toMatchObject({
      status: "completed",
      error: null,
      stepResults: { "work:0": { output: "read after recovery" } },
    });
  });

  it("retries not_found only when the runner provides retry-safe evidence", async () => {
    const { db, runId } = await abandonedRecoverableRun();
    const dispatch = vi.fn(async (input) => ({
      executionId: input.executionId,
      requestKey: input.requestKey,
      runnerRef: "replacement-runner",
      completion: Promise.resolve({ kind: "succeeded" as const, output: "replacement result" }),
    }));
    const second = runtime(db, {
      dispatch,
      reconcile: async () => ({ kind: "not_found", retrySafe: true, evidence: "durable absence proof" }),
    }, [], { executionId: () => "replacement-execution" });
    second.register("durable", oneDispatch);

    expect(await second.hydrate()).toEqual([runId]);
    expect(await second.wait(runId)).toMatchObject({ status: "completed" });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      attempt: 1,
      executionId: "replacement-execution",
      requestKey: expect.stringMatching(/:1$/),
    }));
  });

  it("keeps the retry limit across restart boundaries", async () => {
    const { db, runId } = await abandonedRecoverableRun();
    const second = runtime(db, {
      dispatch: async (input) => ({
        executionId: input.executionId,
        requestKey: input.requestKey,
        runnerRef: "retry-runner",
        completion: new Promise(() => undefined),
      }),
      reconcile: async () => ({
        kind: "terminal",
        outcome: { kind: "failed", error: "attempt zero failed", retryable: true },
        evidence: "ledger terminal",
      }),
    }, [], { executionId: () => "retry-execution", maxRetries: 1 });
    second.register("durable", oneDispatch);
    await second.hydrate();
    await vi.waitFor(() => expect(second.status(runId)?.activeSteps.work).toMatchObject({ attempt: 1, executionId: "retry-execution" }));
    second.shutdown();

    const dispatch = vi.fn();
    const third = runtime(db, {
      dispatch,
      reconcile: async () => ({
        kind: "terminal",
        outcome: { kind: "failed", error: "attempt one failed", retryable: true },
        evidence: "ledger terminal",
      }),
    }, [], { maxRetries: 1 });
    third.register("durable", oneDispatch);
    await third.hydrate();

    expect(await third.wait(runId)).toMatchObject({ status: "failed", error: expect.stringContaining("attempt one failed") });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("lets only one runtime reconcile a persisted execution", async () => {
    const { db, runId } = await abandonedRecoverableRun();
    const reconciliation = deferred<DurableStepOutcome>();
    const reconcileStarted = deferred<void>();
    const runner: RecoverableStepRunner = {
      dispatch: async () => { throw new Error("must not redispatch"); },
      reconcile: async () => {
        reconcileStarted.resolve();
        return { kind: "terminal", outcome: await reconciliation.promise, evidence: "ledger terminal" };
      },
    };
    const second = runtime(db, runner, [], { runtimeId: "runtime-two" });
    const third = runtime(db, runner, [], { runtimeId: "runtime-three" });
    second.register("durable", oneDispatch);
    third.register("durable", oneDispatch);
    const secondHydrate = second.hydrate();
    await reconcileStarted.promise;

    expect(await third.hydrate()).toEqual([]);
    reconciliation.resolve({ kind: "succeeded", output: "once" });
    expect(await secondHydrate).toEqual([runId]);
    expect(await second.wait(runId)).toMatchObject({ status: "completed" });
  });

  it("prevents a shutdown completion from writing through its released fence", async () => {
    const db = makeDb();
    const completion = deferred<DurableStepOutcome>();
    const first = runtime(db, pendingRecoverable(completion.promise), [], { runtimeId: "old-runtime", executionId: () => "execution-old" });
    first.register("durable", oneDispatch);
    const runId = first.start("durable");
    await vi.waitFor(() => expect(first.status(runId)?.activeSteps.work?.runnerRef).toBe("execution-old"));
    first.shutdown();

    const second = runtime(db, {
      dispatch: async () => { throw new Error("must not redispatch"); },
      reconcile: async () => ({ kind: "unknown", evidence: "manual inspection required" }),
    }, [], { runtimeId: "new-runtime" });
    second.register("durable", oneDispatch);
    await second.hydrate();
    completion.resolve({ kind: "succeeded", output: "late stale success" });

    await vi.waitFor(() => expect(new WorkflowRunStore(db).get(runId)).toMatchObject({
      status: "recovery_required",
      stepResults: {},
      activeSteps: { work: { recovery: { evidence: "manual inspection required" } } },
    }));
  });

  it("preserves the active intent when the result memoization write fails", async () => {
    const db = makeDb();
    const completion = deferred<DurableStepOutcome>();
    const rt = runtime(db, pendingRecoverable(completion.promise), [], { executionId: () => "execution-persist" });
    rt.register("durable", oneDispatch);
    const runId = rt.start("durable");
    await vi.waitFor(() => expect(rt.status(runId)?.activeSteps.work?.runnerRef).toBe("execution-persist"));
    const original = WorkflowRunStore.prototype.save;
    const save = vi.spyOn(WorkflowRunStore.prototype, "save").mockImplementationOnce(() => {
      throw new Error("temporary database failure");
    }).mockImplementation(original);

    completion.resolve({ kind: "succeeded", output: "observed but not committed" });
    const run = await rt.wait(runId);
    save.mockRestore();

    expect(run).toMatchObject({
      status: "recovery_required",
      stepResults: {},
      activeSteps: { work: { executionId: "execution-persist", recovery: { kind: "unknown" } } },
    });
  });

  it("does not adopt a takeover owner's fence while handling a stale persistence failure", async () => {
    const db = makeDb();
    const completion = deferred<DurableStepOutcome>();
    const rt = runtime(db, pendingRecoverable(completion.promise), [], {
      runtimeId: "old-runtime",
      executionId: () => "execution-takeover",
    });
    rt.register("durable", oneDispatch);
    const runId = rt.start("durable");
    await vi.waitFor(() => expect(rt.status(runId)?.activeSteps.work?.runnerRef).toBe("execution-takeover"));
    const original = WorkflowRunStore.prototype.save;
    const save = vi.spyOn(WorkflowRunStore.prototype, "save").mockImplementationOnce(() => {
      db.prepare("UPDATE workflow_run SET owner_lease_until = ? WHERE id = ?").run(new Date(0).toISOString(), runId);
      const now = new Date().toISOString();
      const lease = new Date(Date.now() + 60_000).toISOString();
      expect(new WorkflowRunStore(db).claim(runId, "new-runtime", lease, now)).toBeDefined();
      throw new Error("old owner write failed");
    }).mockImplementation(original);

    completion.resolve({ kind: "succeeded", output: "stale result" });
    const run = await rt.wait(runId);
    save.mockRestore();

    expect(run).toMatchObject({
      status: "running",
      owner: { runtimeId: "new-runtime", generation: 2 },
      stepResults: {},
      activeSteps: { work: { executionId: "execution-takeover" } },
    });
  });

  it("waits for concurrent dispatches before terminalizing after a sibling failure", async () => {
    const db = makeDb();
    const first = deferred<DurableStepOutcome>();
    const second = deferred<DurableStepOutcome>();
    const runner: RecoverableStepRunner = {
      dispatch: async (input) => ({
        executionId: input.executionId,
        requestKey: input.requestKey,
        runnerRef: input.stepId,
        completion: input.stepId === "first" ? first.promise : second.promise,
      }),
      reconcile: async () => ({ kind: "unknown", evidence: "not used" }),
    };
    const rt = runtime(db, runner);
    rt.register("parallel", async (ctx) => {
      await Promise.all([ctx.dispatch("first", "first"), ctx.dispatch("second", "second")]);
    });
    const runId = rt.start("parallel");
    await vi.waitFor(() => expect(Object.keys(rt.status(runId)?.activeSteps ?? {})).toHaveLength(2));

    first.resolve({ kind: "failed", error: "first failed", retryable: false });
    await vi.waitFor(() => expect(new WorkflowRunStore(db).get(runId)).toMatchObject({
      status: "running",
      activeSteps: { second: { runnerRef: "second" } },
    }));
    second.resolve({ kind: "succeeded", output: "second finished" });

    expect(await rt.wait(runId)).toMatchObject({
      status: "failed",
      activeSteps: {},
      stepResults: { "second:0": { output: "second finished" } },
    });
  });

  it("persists cancellation intent before abort and retains an unknown cancellation for recovery", async () => {
    const db = makeDb();
    const completion = deferred<DurableStepOutcome>();
    const rt = runtime(db, pendingRecoverable(completion.promise), [], { executionId: () => "execution-cancel" });
    rt.register("durable", oneDispatch);
    const runId = rt.start("durable");
    await vi.waitFor(() => expect(rt.status(runId)?.activeSteps.work?.runnerRef).toBe("execution-cancel"));

    rt.cancel(runId, "operator requested cancellation");
    expect(new WorkflowRunStore(db).get(runId)?.status).toBe("cancelling");
    completion.resolve({ kind: "cancellation_unknown", reason: "runner could not confirm process exit" });

    expect(await rt.wait(runId)).toMatchObject({
      status: "recovery_required",
      activeSteps: { work: { recovery: { kind: "unknown", evidence: "runner could not confirm process exit" } } },
    });
  });

  it("stores a natural success observed after cancellation before finalizing cancelled", async () => {
    const db = makeDb();
    const completion = deferred<DurableStepOutcome>();
    const rt = runtime(db, pendingRecoverable(completion.promise), [], { executionId: () => "execution-race" });
    rt.register("durable", oneDispatch);
    const runId = rt.start("durable");
    await vi.waitFor(() => expect(rt.status(runId)?.activeSteps.work?.runnerRef).toBe("execution-race"));

    rt.cancel(runId, "cancel raced with completion");
    completion.resolve({ kind: "succeeded", output: "completed before cancellation took effect" });

    expect(await rt.wait(runId)).toMatchObject({
      status: "cancelled",
      error: "cancel raced with completion",
      stepResults: { "work:0": { output: "completed before cancellation took effect" } },
    });
  });

  it("marks an unsolicited definite runner cancellation as cancelled", async () => {
    const db = makeDb();
    const completion = deferred<DurableStepOutcome>();
    const rt = runtime(db, pendingRecoverable(completion.promise), [], { executionId: () => "execution-runner-cancel" });
    rt.register("durable", oneDispatch);
    const runId = rt.start("durable");
    completion.resolve({ kind: "cancelled", reason: "runner terminated the execution" });

    expect(await rt.wait(runId)).toMatchObject({ status: "cancelled", error: "runner terminated the execution" });
  });

  it("leaves a completed workflow unchanged when cancellation arrives late", async () => {
    const db = makeDb();
    const rt = runtime(db, inlineRunner(() => "done"));
    rt.register("complete", oneDispatch);
    const runId = rt.start("complete");
    const before = await rt.wait(runId);

    rt.cancel(runId, "too late");

    expect(rt.status(runId)).toMatchObject({ status: "completed", completedAt: before.completedAt, error: null });
  });

  it("refuses to cancel a run it cannot claim with a typed not-owned error", () => {
    const rt = runtime(makeDb(), inlineRunner(() => "unused"));

    expect(() => rt.cancel("no-such-run", "stop")).toThrow(WorkflowNotOwnedError);
  });

  it("does not cancel gates when cancellation intent cannot be persisted", async () => {
    const db = makeDb();
    const rt = runtime(db, inlineRunner(() => "unused"));
    rt.register("gated-cancel", async (ctx) => { await ctx.assisted("approval", "approve?"); });
    const runId = rt.start("gated-cancel");
    await vi.waitFor(() => expect(rt.status(runId)?.status).toBe("paused"));
    const save = vi.spyOn(WorkflowRunStore.prototype, "save").mockImplementationOnce(() => {
      throw new Error("database unavailable");
    });

    expect(() => rt.cancel(runId, "stop")).toThrow(/persistence failed/);
    expect(new SqliteGateStore(db, { migrate: false }).listPending().map((gate) => gate.id)).toContain(`${runId}/approval`);
    save.mockRestore();
    rt.shutdown();
  });

  it("keeps the reconcile signal connected to workflow cancellation while completion is running", async () => {
    const { db, runId } = await abandonedRecoverableRun();
    const cancellationObserved = deferred<void>();
    const second: RecoverableStepRunner = {
      dispatch: async () => { throw new Error("must not redispatch"); },
      reconcile: async (step, signal) => ({
        kind: "running",
        runnerRef: step.runnerRef ?? "runner",
        evidence: "still running",
        completion: new Promise((resolve) => signal.addEventListener("abort", () => {
          cancellationObserved.resolve();
          resolve({ kind: "cancelled", reason: String(signal.reason) });
        }, { once: true })),
      }),
    };
    const rt = runtime(db, second);
    rt.register("durable", oneDispatch);
    expect(await rt.hydrate()).toEqual([runId]);

    rt.cancel(runId, "stop recovered work");
    await cancellationObserved.promise;
    expect(await rt.wait(runId)).toMatchObject({ status: "cancelled", error: "stop recovered work" });
  });
});

const oneDispatch: WorkflowFn = async (ctx) => {
  await ctx.dispatch("work", "work");
};

async function abandonedLegacyRun(): Promise<{ db: Db; runId: string }> {
  const db = makeDb();
  const first = runtime(db, { run: () => new Promise<StepRunOutcome>(() => undefined) });
  first.register("legacy", oneDispatch);
  const runId = first.start("legacy");
  await vi.waitFor(() => expect(first.status(runId)?.activeSteps.work).toBeDefined());
  first.shutdown();
  return { db, runId };
}

async function abandonedRecoverableRun(): Promise<{ db: Db; runId: string }> {
  const db = makeDb();
  const first = runtime(db, pendingRecoverable(new Promise<DurableStepOutcome>(() => undefined)), [], {
    executionId: () => "original-execution",
  });
  first.register("durable", oneDispatch);
  const runId = first.start("durable");
  await vi.waitFor(() => expect(first.status(runId)?.activeSteps.work?.runnerRef).toBe("original-execution"));
  first.shutdown();
  return { db, runId };
}

function pendingRecoverable(completion: Promise<DurableStepOutcome>): RecoverableStepRunner {
  return {
    dispatch: async (input) => ({
      executionId: input.executionId,
      requestKey: input.requestKey,
      runnerRef: input.executionId,
      completion,
    }),
    reconcile: async () => ({ kind: "unknown", evidence: "not used" }),
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

describe("WorkflowRuntime.signal resolver", () => {
  const approval: WorkflowFn = async (ctx) => {
    await ctx.assisted("approve", "Approve?");
  };

  /** Leaves the shape a pre-resolver writer left behind, since the current store refuses to open one. */
  function revertResolverMigration(db: Db): void {
    db.exec(`DROP TRIGGER hitl_gate_resolver_required; DROP TRIGGER hitl_gate_resolver_required_insert;
      ALTER TABLE hitl_gate DROP COLUMN resolved_by; DELETE FROM _migration WHERE version = 4;`);
  }

  async function pausedRun(db: Db): Promise<{ rt: WorkflowRuntime; runId: string }> {
    const rt = runtime(db, inlineRunner(() => "ok"));
    rt.register("approval", approval);
    const runId = rt.start("approval");
    await vi.waitFor(() => expect(rt.status(runId)?.status).toBe("paused"));
    return { rt, runId };
  }

  it("resumes the run and records the owner who answered the gate", async () => {
    const db = makeDb();
    const { rt, runId } = await pausedRun(db);

    rt.signal(runId, "approve", { signal: "approved" }, OWNER);

    expect((await rt.wait(runId)).status).toBe("completed");
    expect(new SqliteGateStore(db, { migrate: false }).get(`${runId}/approve`)?.resolvedBy).toEqual(OWNER);
  });

  it("refuses a coordinator's answer and leaves the run paused on a pending gate", async () => {
    const db = makeDb();
    const { rt, runId } = await pausedRun(db);
    const coordinator: GateResolver = { class: "coordinator", id: "agent-1", channel: "test" };

    expect(() => rt.signal(runId, "approve", { signal: "approved" }, coordinator)).toThrow(GateResolverRefused);

    const gate = new SqliteGateStore(db, { migrate: false }).get(`${runId}/approve`);
    expect(gate).toMatchObject({ status: "pending", payload: undefined, resolvedBy: undefined });
    expect(rt.status(runId)?.status).toBe("paused");
    rt.shutdown();
  });

  it("resumes a run paused before the resolver migration once the database is migrated", async () => {
    const db = makeDb();
    const { rt: first, runId } = await pausedRun(db);
    first.shutdown();
    revertResolverMigration(db);
    expect(() => new SqliteGateStore(db, { migrate: false })).toThrow(expect.objectContaining({ migration: "gateResolverMigration" }));

    runMigrations(db, [gateMigration(1), workflowMigration(2), workflowOwnershipMigration(3), gateResolverMigration(4)]);
    const events: WorkflowEvent[] = [];
    const second = runtime(db, inlineRunner(() => "ok"), events);
    second.register("approval", approval);
    expect(await second.hydrate()).toEqual([runId]);
    second.signal(runId, "approve", { signal: "approved" }, OWNER);

    expect((await second.wait(runId)).status).toBe("completed");
    expect(gatesOpened(events)).toEqual([]);
    expect(new SqliteGateStore(db, { migrate: false }).get(`${runId}/approve`)?.resolvedBy).toEqual(OWNER);
  });
});

describe("assisted with recordCancel", () => {
  const askTwice: WorkflowFn = async (ctx) => {
    const first = await ctx.assisted("approve", "Approve the old head?", { recordCancel: true });
    if (first.signal === GATE_CANCELLED_SIGNAL) await ctx.assisted("approve", "Approve the new head?");
  };

  async function cancelledThenReasked(db: Db): Promise<{ rt: WorkflowRuntime; runId: string; gates: SqliteGateStore }> {
    const gates = new SqliteGateStore(db, { migrate: false });
    const rt = runtime(db, inlineRunner(() => "ok"));
    rt.register("ask-twice", askTwice);
    const runId = rt.start("ask-twice");
    await vi.waitFor(() => expect(gates.get(`${runId}/approve`)?.status).toBe("pending"));
    gates.cancel(`${runId}/approve`, "head moved");
    await vi.waitFor(() => expect(gates.get(`${runId}/approve:1`)?.status).toBe("pending"));
    return { rt, runId, gates };
  }

  it("records a cancelled gate as the step's answer and opens a fresh gate on the next call", async () => {
    const { rt, runId } = await cancelledThenReasked(makeDb());

    expect(rt.status(runId)?.stepResults.approve).toMatchObject({ signal: GATE_CANCELLED_SIGNAL, data: { reason: "head moved" } });
    rt.signal(runId, "approve", { signal: "approved" }, OWNER);
    expect((await rt.wait(runId)).status).toBe("completed");
  });

  it("replays the recorded cancel after a restart and waits on the fresh gate", async () => {
    const db = makeDb();
    const { rt: first, runId, gates } = await cancelledThenReasked(db);
    first.shutdown();

    const second = runtime(db, inlineRunner(() => "ok"));
    second.register("ask-twice", askTwice);
    expect(await second.hydrate()).toEqual([runId]);
    await vi.waitFor(() => expect(second.status(runId)?.status).toBe("paused"));
    second.signal(runId, "approve", { signal: "approved" }, OWNER);

    expect((await second.wait(runId)).status).toBe("completed");
    expect(gates.get(`${runId}/approve:1`)?.resolvedBy).toEqual(OWNER);
  });

  it("ends a cancelled run instead of recording its gate's cancel as an answer", async () => {
    const db = makeDb();
    const gates = new SqliteGateStore(db, { migrate: false });
    const rt = runtime(db, inlineRunner(() => "ok"));
    rt.register("ask-twice", askTwice);
    const runId = rt.start("ask-twice");
    await vi.waitFor(() => expect(gates.get(`${runId}/approve`)?.status).toBe("pending"));

    rt.cancel(runId, "operator stopped it");

    expect((await rt.wait(runId)).status).toBe("cancelled");
    expect(gates.get(`${runId}/approve:1`)).toBeUndefined();
  });

  it("still fails a run whose gate is cancelled without recordCancel", async () => {
    const db = makeDb();
    const gates = new SqliteGateStore(db, { migrate: false });
    const { rt, runId } = await pausedRunOf(db, async (ctx) => void (await ctx.assisted("approve", "Approve?")));

    gates.cancel(`${runId}/approve`, "head moved");

    expect((await rt.wait(runId)).status).toBe("failed");
  });
});

async function pausedRunOf(db: Db, fn: WorkflowFn): Promise<{ rt: WorkflowRuntime; runId: string }> {
  const rt = runtime(db, inlineRunner(() => "ok"));
  rt.register("one-gate", fn);
  const runId = rt.start("one-gate");
  await vi.waitFor(() => expect(rt.status(runId)?.status).toBe("paused"));
  return { rt, runId };
}

describe("RunContext.expireGates", () => {
  it("cancels only this run's pending gates the predicate picks", () => {
    const gates = new SqliteGateStore(makeDb(), { migrate: false });
    const run = newRun("run-a", "mixed", {});
    gates.create({ id: "run-a/old", prompt: "old head" });
    gates.create({ id: "run-a/current", prompt: "current head" });
    gates.create({ id: "run-b/old", prompt: "old head" });
    const ctx = new RunContext(run, replayDeps(gates), new AbortController());

    const expired = ctx.expireGates("head moved", (gate) => gate.prompt === "old head");

    expect(expired).toEqual(["run-a/old"]);
    expect(gates.get("run-a/old")).toMatchObject({ status: "cancelled", reason: "head moved" });
    expect(gates.get("run-a/current")?.status).toBe("pending");
    expect(gates.get("run-b/old")?.status).toBe("pending");
  });

  it("skips a gate another host settled between listing and cancelling, and cancels the rest", () => {
    const gates = new SqliteGateStore(makeDb(), { migrate: false });
    const run = newRun("run-a", "raced", {});
    gates.create({ id: "run-a/first", prompt: "p" });
    gates.create({ id: "run-a/second", prompt: "p" });
    const listPending = gates.listPending.bind(gates);
    gates.listPending = () => {
      const listed = listPending();
      gates.cancel("run-a/first", "settled elsewhere");
      return listed;
    };
    const ctx = new RunContext(run, replayDeps(gates), new AbortController());

    const expired = ctx.expireGates("head moved", () => true);

    expect(expired).toEqual(["run-a/second"]);
    expect(gates.get("run-a/first")).toMatchObject({ status: "cancelled", reason: "settled elsewhere" });
    expect(gates.get("run-a/second")?.status).toBe("cancelled");
  });
});

describe("RunContext.historyNext", () => {
  const recorded = (stepId: string) => ({ stepId, iteration: 0, operation: "dispatch" as const, agentId: null, signal: null, completedAt: "2026-01-01T00:00:00.000Z", output: stepId });

  function replaying(...stepIds: string[]): RunContext {
    const run = newRun("run-a", "replay", {});
    for (const stepId of stepIds) run.stepResults[`${stepId}:0`] = recorded(stepId);
    return new RunContext(run, replayDeps(new SqliteGateStore(makeDb(), { migrate: false })), new AbortController());
  }

  it("names the step recorded right after the one just replayed, whatever order the replay asks in", async () => {
    const ctx = replaying("a", "b", "c");

    await ctx.dispatch("b", "b");
    const afterB = ctx.historyNext();
    await ctx.dispatch("a", "a");

    expect([afterB, ctx.historyNext()]).toEqual(["c", "b"]);
  });

  it("names nothing past the end of the record, or once a step ran live", async () => {
    const ctx = replaying("a");

    await ctx.dispatch("a", "a");
    const atEnd = ctx.historyNext();
    await ctx.dispatch("live", "live");

    expect([atEnd, ctx.historyNext()]).toEqual([undefined, undefined]);
  });
});

describe("WorkflowRuntime.completeStep", () => {
  const hanging: StepRunner = { run: () => new Promise<StepRunOutcome>(() => undefined) };
  const planned: WorkflowFn = async (ctx) => void (await ctx.dispatch("plan", "Plan"));

  it("answers an active step of a run no runtime holds, and the resumed run reads that answer", async () => {
    const db = makeDb();
    const first = runtime(db, hanging);
    first.register("planned", planned);
    const runId = first.start("planned");
    await vi.waitFor(() => expect(Object.keys(first.status(runId)!.activeSteps)).toEqual(["plan"]));
    first.shutdown();
    const second = runtime(db, inlineRunner(() => "dispatched again"));
    second.register("planned", planned);

    const answered = second.completeStep(runId, "plan", "superseded");
    await second.hydrate();
    const run = await second.wait(runId);

    expect(answered).toBe(true);
    expect(run.status).toBe("completed");
    expect(run.stepResults["plan:0"]?.output).toBe("superseded");
  });

  it("leaves a step of a run this runtime is driving alone", async () => {
    const rt = runtime(makeDb(), hanging);
    rt.register("planned", planned);
    const runId = rt.start("planned");
    await vi.waitFor(() => expect(Object.keys(rt.status(runId)!.activeSteps)).toEqual(["plan"]));

    expect(rt.completeStep(runId, "plan", "superseded")).toBe(false);
    expect(Object.keys(rt.status(runId)!.activeSteps)).toEqual(["plan"]);
    rt.shutdown();
  });
});

/** A runner whose steps succeed at once, except `stuck`, which never settles; reconcile reports the old work as `reconciled`. */
function shepherdRunner(stuck: string, executionIds: () => string, reconciled: StepReconcileOutcome = STILL_POLLING): RecoverableStepRunner {
  return {
    dispatch: async (input) => ({
      executionId: input.executionId,
      requestKey: input.requestKey,
      runnerRef: `ref-${executionIds()}`,
      completion: input.stepId === stuck ? new Promise(() => undefined) : Promise.resolve({ kind: "succeeded", output: `${input.stepId} done` }),
    }),
    reconcile: async () => reconciled,
  };
}

const STILL_POLLING: StepReconcileOutcome = { kind: "running", runnerRef: "ref-old", completion: new Promise(() => undefined), evidence: "still polling" };
const FINISHED_WHILE_DOWN: StepReconcileOutcome = { kind: "terminal", outcome: { kind: "succeeded", output: "green" }, evidence: "ledger terminal" };

/** Starts a run that blocks on `orphan`, restarts the runtime, and replays with `diverged` choosing whether it is reached again. */
async function replayAfterRestart(options: { orphan: string; diverged: boolean; abandonsOrphan?: (stepId: string) => boolean; reconciled?: StepReconcileOutcome }) {
  const db = makeDb();
  let replaying = false;
  const shepherd: WorkflowFn = async (ctx) => {
    if (!(replaying && options.diverged)) await ctx.dispatch(options.orphan, "wait").catch(() => undefined);
    await ctx.dispatch("merge:r4:0", "merge");
    await ctx.dispatch("sh-landed", "landed");
  };
  let ids = 0;
  const first = runtime(db, shepherdRunner(options.orphan, () => String(ids++)), [], { executionId: () => `exec-${ids++}` });
  first.register("shepherd-pr", shepherd);
  const runId = first.start("shepherd-pr");
  await vi.waitFor(() => expect(first.status(runId)?.activeSteps[options.orphan]?.runnerRef).toBeDefined());
  first.shutdown();

  replaying = true;
  const events: WorkflowEvent[] = [];
  const reconciled = options.reconciled ?? (options.diverged ? STILL_POLLING : FINISHED_WHILE_DOWN);
  const second = runtime(db, shepherdRunner("none", () => String(ids++), reconciled), events, { executionId: () => `exec-${ids++}` });
  second.register("shepherd-pr", shepherd, options.abandonsOrphan ? { abandonsOrphan: options.abandonsOrphan } : {});
  await second.hydrate();
  return { run: await second.wait(runId), events, recoveredKey: Object.values(new WorkflowRunStore(db).get(runId)!.activeSteps)[0]?.iterKey };
}

describe("a recovered step the replay never reaches", () => {
  const ciWaitIsSafe = (stepId: string): boolean => stepId.startsWith("ci-wait");

  it("drops a declared-safe orphan and completes the run that returned", async () => {
    const { run, events } = await replayAfterRestart({ orphan: "ci-wait:r3:17", diverged: true, abandonsOrphan: ciWaitIsSafe });

    expect(run.status).toBe("completed");
    expect(run.activeSteps).toEqual({});
    expect(run.stepResults["sh-landed:0"]).toBeDefined();
    expect(events.filter((e) => e.type === "step_abandoned")).toEqual([
      { type: "step_abandoned", runId: run.id, stepId: "ci-wait:r3:17", reason: "replay never reached recovered step", at: expect.any(String) },
    ]);
  });

  it("parks naming the orphan when the registration does not allow dropping it", async () => {
    const { run, events, recoveredKey } = await replayAfterRestart({ orphan: "merge:r3:0", diverged: true, abandonsOrphan: ciWaitIsSafe });

    expect(run.status).toBe("recovery_required");
    expect(run.error).toBe("replay never reached recovered step merge:r3:0");
    expect(recoveredKey).toBe("merge:r3:0:0");
    expect(events.some((e) => e.type === "step_abandoned")).toBe(false);
  });

  it("parks every orphan when the registration names no predicate", async () => {
    const { run } = await replayAfterRestart({ orphan: "ci-wait:r3:17", diverged: true });

    expect(run.status).toBe("recovery_required");
    expect(run.error).toBe("replay never reached recovered step ci-wait:r3:17");
  });

  it("records a recovered step the replay does reach and abandons nothing", async () => {
    const { run, events } = await replayAfterRestart({ orphan: "ci-wait:r3:17", diverged: false, abandonsOrphan: () => true });

    expect(run.status).toBe("completed");
    expect(run.stepResults["ci-wait:r3:17:0"]).toMatchObject({ output: "green" });
    expect(events.some((e) => e.type === "step_abandoned")).toBe(false);
  });

  it("keeps parking a recovered step the replay reached but could not settle", async () => {
    const lost: StepReconcileOutcome = { kind: "terminal", outcome: { kind: "cancellation_unknown", reason: "runner lost track" }, evidence: "ledger" };
    const { run, events } = await replayAfterRestart({ orphan: "ci-wait:r3:17", diverged: false, abandonsOrphan: () => true, reconciled: lost });

    expect(run.status).toBe("recovery_required");
    expect(run.error).toBe("workflow returned while step ci-wait:r3:17 still required reconciliation");
    expect(events.some((e) => e.type === "step_abandoned")).toBe(false);
  });

  it("still parks a step this drive left unfinished even when every orphan is safe", async () => {
    const db = makeDb();
    const runner: RecoverableStepRunner = {
      dispatch: async (input) => ({
        executionId: input.executionId,
        requestKey: input.requestKey,
        runnerRef: "ref-1",
        completion: Promise.resolve({ kind: "cancellation_unknown", reason: "runner lost track" }),
      }),
      reconcile: async () => ({ kind: "unknown", evidence: "not used" }),
    };
    const rt = runtime(db, runner);
    rt.register("swallows", async (ctx) => {
      await ctx.dispatch("ci-wait:r1:0", "wait").catch(() => undefined);
    }, { abandonsOrphan: () => true });

    const run = await rt.wait(rt.start("swallows"));

    expect(run.status).toBe("recovery_required");
    expect(run.error).toBe("workflow returned while step ci-wait:r1:0 still required reconciliation");
    expect(Object.keys(run.activeSteps)).toEqual(["ci-wait:r1:0"]);
  });
});
