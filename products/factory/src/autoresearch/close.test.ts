import { AUTORESEARCH_WORKFLOW } from "@titan-design/autoresearch";
import { invokeCommand } from "@titan-design/registry";
import type { StepRoute } from "@titan-design/workflow";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { FactoryContext } from "../context.js";
import { defineWorkflow } from "../definition.js";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { AR_WRITE_COMMANDS } from "./commands.js";

const REASON = "replay diverged after round 1";
const LEASE_MS = 60_000;

/** Records one step, then hangs in the next, as a run whose driver dies mid-eval does. */
const hanging = defineWorkflow({
  name: AUTORESEARCH_WORKFLOW,
  steps: [{ id: "first", kind: "dispatch" }, { id: "work", kind: "dispatch" }],
  run: async (ctx) => {
    await ctx.dispatch("first", "x");
    await ctx.dispatch("work", "x");
  },
});
const other = defineWorkflow({ name: "land-pr", steps: [{ id: "work", kind: "dispatch" }], run: async (ctx) => void (await ctx.dispatch("work", "x")) });

function world() {
  const dir = mkdtempSync(join(tmpdir(), "ar-close-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { now: Date.parse("2026-01-01T00:00:00Z") };
  const working: { reached?: () => void } = {};
  const reached = new Promise<void>((resolve) => (working.reached = resolve));
  const routes: StepRoute[] = [
    { match: "first", onRestart: "repeat", runner: { run: async () => ({ ok: true, output: "kept" }) } },
    { match: "work", onRestart: "repeat", runner: { run: () => (working.reached?.(), new Promise(() => undefined)) } },
  ];
  const open = () => {
    const host = openFactoryHost({ dbPath: join(dir, "factory.db"), workflows: [hanging, other], routes, now: () => clock.now, leaseMs: LEASE_MS, gatePollMs: 5 });
    onTestFinished(() => host.close());
    return host;
  };
  return { open, clock, reached };
}

async function close(host: FactoryHost, args: object) {
  const ctx: FactoryContext = { warnings: [], format: "json", caller: "agent", host };
  const command = AR_WRITE_COMMANDS.find((candidate) => candidate.name === "autoresearch.close")!;
  return (await invokeCommand(command, args, ctx)).envelope;
}

describe("autoresearch.close", () => {
  it("ends an unfinished run whose lease lapsed, with the reason, its records intact and its target free", async () => {
    const { open, clock, reached } = world();
    const runId = open().runtime.start(AUTORESEARCH_WORKFLOW, { target: "fixture" });
    await reached;
    clock.now += 2 * LEASE_MS;
    const host = open();
    const before = host.runs.get(runId)!.stepResults;

    const envelope = await close(host, { runId, reason: REASON });

    expect(envelope).toMatchObject({ ok: true, data: { runId, status: "cancelled" } });
    expect(host.runs.get(runId)).toMatchObject({ status: "cancelled", error: `closed: ${REASON}`, stepResults: before, activeSteps: {} });
    expect(Object.keys(before)).toEqual(["first:0"]);
    expect(host.runtime.list()).toEqual([]);
  });

  it.each(["this process", "another process"])("refuses a run %s still leases, and leaves it running", async (holder) => {
    const { open, reached } = world();
    const driver = open();
    const runId = driver.runtime.start(AUTORESEARCH_WORKFLOW, { target: "fixture" });
    await reached;
    const host = holder === "this process" ? driver : open();

    const envelope = await close(host, { runId, reason: REASON });

    expect(envelope).toMatchObject({ ok: false, error: expect.stringContaining(`[run-live] ${runId}`) });
    expect(host.runs.get(runId)?.status).toBe("running");
  });

  it("refuses a run that has ended, a run of another workflow and an empty reason", async () => {
    const { open, clock, reached } = world();
    const first = open();
    const runId = first.runtime.start(AUTORESEARCH_WORKFLOW, { target: "fixture" });
    const otherId = first.runtime.start("land-pr");
    await reached;
    clock.now += 2 * LEASE_MS;
    const host = open();
    await close(host, { runId, reason: REASON });

    expect(await close(host, { runId, reason: "again" })).toMatchObject({ ok: false, error: `[run-finished] ${runId} is cancelled` });
    expect(await close(host, { runId: otherId, reason: REASON })).toMatchObject({ ok: false, error: expect.stringContaining("[not_found]") });
    expect(await close(host, { runId, reason: " " })).toMatchObject({ ok: false });
    expect(host.runs.get(runId)?.error).toBe(`closed: ${REASON}`);
  });
});
