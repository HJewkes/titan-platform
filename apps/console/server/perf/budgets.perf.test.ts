import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { silentLogger } from "@titan-design/daemon";
import { inProcessCaller, type InProcessCall } from "@titan-design/registry";
import type { ConsoleContext } from "../owner-guard.js";
import { consolePush } from "../push/service.js";
import { createConsoleRegistry } from "../registry.js";
import { createSources } from "../upstreams.js";
import { budgetFor, RPC_BUDGETS, type RpcBudget } from "./budgets.js";
import { buildPerfFixture, type PerfFixture } from "./large-state.fixture.js";

const TIMED_RUNS = 7;
// Wall time only under the CI perf job's bench flag, alone on its runner; bytes and calls are checked everywhere (TP-4262).
const BENCH = process.env.TITAN_BENCH === "1";
// Eight runs of the slowest read, twice on a miss, outlast the 30 s default test timeout.
const TIME_TEST_TIMEOUT_MS = 300_000;

let dir: string;
let fixture: PerfFixture;

const realFetch = globalThis.fetch;
const inFlight = new Set<Promise<Response>>();
/** A test's hold on the next upstream request to a URL, so it can choose when that request goes out. */
let hold: { suffix: string; released: Promise<void> } | undefined;

function trackedFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  const held = hold !== undefined && String(input).endsWith(hold.suffix) ? hold.released : undefined;
  if (held) hold = undefined;
  const call = held ? held.then(() => realFetch(input, init)) : realFetch(input, init);
  inFlight.add(call);
  const done = (): boolean => inFlight.delete(call);
  void call.then(done, done);
  return call;
}

beforeAll(async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(trackedFetch);
  dir = await mkdtemp(path.join(tmpdir(), "console-perf-budgets-"));
  fixture = await buildPerfFixture(dir);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await fixture.close();
  await rm(dir, { recursive: true, force: true });
});

/** As the daemon builds it: the daemon wires the push service itself, so `createSources` alone serves no `push.status`. Shadow, so the read does its full work. */
function perfRegistry(): ReturnType<typeof createConsoleRegistry> {
  const sources = createSources(fixture.config, silentLogger);
  const push = consolePush({ mode: "shadow", stateDir: path.join(dir, "push-state") }, sources, silentLogger);
  return createConsoleRegistry({ ...sources, push: push.status });
}

/** A fresh registry per read, so its first call is cold: no cache a previous read warmed. */
function freshCaller(): InProcessCall {
  return inProcessCaller(perfRegistry(), (): ConsoleContext => ({ warnings: [], format: "json", surface: "in-process", auth: null, ownerWrites: false }));
}

function readCommandNames(): string[] {
  const commands = perfRegistry().list();
  return commands.filter((command) => "commandClass" in command && command.commandClass === "read").map((command) => command.name);
}

/** Resolves once every upstream request issued so far has been answered, and so counted by its fake. */
async function upstreamsIdle(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled(inFlight);
}

async function callCounted(rpc: InProcessCall, budget: RpcBudget): Promise<{ envelope: unknown; calls: Record<string, number>; total: number; bytes: number }> {
  // The row before may have left a cache refresh on its way to the fakes, which would count against this one.
  await upstreamsIdle();
  fixture.calls.reset();
  const envelope = await rpc(budget.rpc, budget.args);
  return { envelope, calls: fixture.calls.counts(), total: fixture.calls.total(), bytes: fixture.calls.bytes() };
}

/** One untimed warm-up, then the median of the timed runs. */
async function medianMs(budget: RpcBudget): Promise<number> {
  const rpc = freshCaller();
  await rpc(budget.rpc, budget.args);
  const times: number[] = [];
  for (let run = 0; run < TIMED_RUNS; run++) {
    const start = performance.now();
    await rpc(budget.rpc, budget.args);
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[Math.floor(TIMED_RUNS / 2)]!;
}

const rows = RPC_BUDGETS.map((budget) => [budget.rpc, budget] as const);

describe("console read budgets on the large-state fixture", () => {
  it("every read-classed command has a budget row", () => {
    const reads = readCommandNames();

    expect(reads.filter((name) => !budgetFor(name))).toEqual([]);
    expect(RPC_BUDGETS.map((budget) => budget.rpc).filter((name) => !reads.includes(name))).toEqual([]);
  });

  // TP-7305: on a loaded host a read outlives the cache's fresh window, and the next call refreshes behind its answer.
  it("does not count a refresh the previous read left running against the next one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const previous = freshCaller();
      await callCounted(previous, budgetFor("work.task")!);
      vi.setSystemTime(Date.now() + 6_000);
      let release = (): void => undefined;
      hold = { suffix: "/rpc/task.list", released: new Promise<void>((resolve) => (release = resolve)) };
      await callCounted(previous, budgetFor("work.task")!);

      const next = callCounted(freshCaller(), budgetFor("work.taskArtifacts")!);
      release();
      await next;
      await upstreamsIdle();

      expect(fixture.calls.counts()).toEqual({ "active-work artifact.list": 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(rows)("%s answers within its bytes and upstream-call budgets", async (_rpc, budget) => {
    const rpc = freshCaller();

    const cold = await callCounted(rpc, budget);
    const warm = await callCounted(rpc, budget);

    expect(cold.envelope, budget.fixtureGap ?? "a budgeted read must answer").toMatchObject({ ok: !budget.fixtureGap });
    expect(JSON.stringify(cold.envelope).length).toBeLessThanOrEqual(budget.maxBytes);
    expect(cold.total, JSON.stringify(cold.calls)).toBeLessThanOrEqual(budget.maxUpstreamCalls);
    expect(cold.bytes, JSON.stringify(cold.calls)).toBeLessThanOrEqual(budget.maxUpstreamBytes);
    expect(warm.total, JSON.stringify(warm.calls)).toBeLessThanOrEqual(budget.maxUpstreamCallsWarm ?? budget.maxUpstreamCalls);
  });

  // Wall time is the one noisy kind: a second median is taken before a miss counts.
  it.runIf(BENCH).each(rows)("%s answers within its time budget", async (_rpc, budget) => {
    const first = await medianMs(budget);
    const median = first <= budget.maxMs ? first : await medianMs(budget);

    // Printed so the next re-baseline reads each row's median from the CI log: maxMs = ceil(4 x median) to 50 ms.
    console.info(`bench median ${budget.rpc} ${median.toFixed(1)} ms (maxMs ${budget.maxMs})`);
    expect(median, `medians ${first.toFixed(1)} and ${median.toFixed(1)} ms`).toBeLessThanOrEqual(budget.maxMs);
  }, TIME_TEST_TIMEOUT_MS);
});
