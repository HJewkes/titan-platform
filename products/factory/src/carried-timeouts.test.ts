import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGitHub, fakeSha, githubPort, successRun, type CheckRun, type FakeGitHub } from "@titan-design/github";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineWorkflow } from "./definition.js";
import { CI_WAIT_BOUNDS } from "./carried-timeouts.js";
import { DEFAULT_WATCH_WINDOW, watchServe } from "./deploy-watch-window.js";
import { openFactoryHost, type FactoryHost } from "./host.js";
import { factoryHealth } from "./serve-health.js";
import { classifyingFailures } from "./shepherd/failure-class.js";
import { REPO } from "./test-support/land.js";
import { landRoutes } from "./workflows/land.js";

const HEAD = fakeSha("carried-head");
const OLD = "b".repeat(40);
const TARGET = "a".repeat(40);
const WAIT = "ci-wait:r1:0";
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach((clean) => clean()));

const MIN = 60_000;
/** The old serve's two timers. */
const TIMEOUT = 45 * MIN;
const CEILING = 135 * MIN;

const queued: CheckRun = { ...successRun("validate", 1), status: "queued", conclusion: null };

/** A repo whose one required check never leaves the queue. */
function backlogged(): FakeGitHub {
  const fake = fakeGitHub();
  fake.rules = { contexts: ["validate"], strict: false };
  fake.addPr({ headSha: HEAD, mergeableState: "clean" });
  fake.setRuns(HEAD, [queued]);
  return fake;
}

const waits = defineWorkflow({
  name: "waits-on-ci",
  steps: [{ id: "ci-wait", kind: "dispatch" }],
  run: classifyingFailures(async (ctx) => void (await ctx.dispatch(WAIT, JSON.stringify({ repo: REPO, pr: 1, contexts: ["validate"], strict: false })))),
});

/** A serve on `dbPath`; `stuck` leaves every poll asleep, else each sleep moves the routes' clock at once. */
function serve(dbPath: string, fake: FakeGitHub, stuck: boolean, ciTimeoutMs?: number): FactoryHost {
  const clock = { now: Date.now() };
  const sleep = stuck ? () => new Promise<void>(() => undefined) : async (ms: number) => void (clock.now += ms);
  const host = openFactoryHost({ dbPath, workflows: [waits], routes: landRoutes({ port: githubPort(fake.wire), now: () => clock.now, sleep, ciTimeoutMs }) });
  let open = true;
  cleanups.push(() => void (open && host.close()));
  return { ...host, close: () => void ((open = false), host.close()) };
}

const answer = (host: FactoryHost, sha: string, pid: number) => ({ ok: true, pid, build: { sha }, ...factoryHealth(host) });

interface Deploy {
  /** How old the wait already polling is when the old serve stops; absent, the wait starts under the new serve. */
  ageMs?: number;
  /** What the new build does to GitHub reads. */
  onRestart?: (fake: FakeGitHub) => void;
  /** The new build's `ci-wait` timer, when it changed it. */
  ciTimeoutMs?: number;
}

/** Moves the stored wait's first start back, as if it had polled for `ageMs`. */
function backdate(host: FactoryHost, runId: string, ageMs: number): void {
  const step = host.runtime.status(runId)?.activeSteps[WAIT];
  const at = new Date(Date.now() - ageMs).toISOString();
  host.db.prepare("UPDATE workflow_run SET active_steps = ? WHERE id = ?").run(JSON.stringify({ [WAIT]: { ...step, startedAt: at, firstStartedAt: at } }), runId);
}

/** Restarts serve onto TARGET around one ci-wait, lets that run end, and answers what the health watch says of the new build. */
async function deployAround({ ageMs, onRestart, ciTimeoutMs }: Deploy) {
  const dir = mkdtempSync(join(tmpdir(), "factory-carried-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "factory.sqlite3");
  const fake = backlogged();
  const old = serve(dbPath, fake, true);
  const carried = ageMs !== undefined ? old.runtime.start(waits.name) : undefined;
  if (carried !== undefined) await vi.waitFor(() => expect(old.runtime.status(carried)?.activeSteps[WAIT]?.kind).toBe("recoverable"));
  const atRestart = answer(old, OLD, 1);
  if (carried !== undefined && ageMs !== undefined) backdate(old, carried, ageMs);
  old.close();

  onRestart?.(fake);
  const next = serve(dbPath, fake, false, ciTimeoutMs);
  const confirmed = answer(next, TARGET, 2);
  await next.adopt();
  const run = await next.runtime.wait(carried ?? next.runtime.start(waits.name));

  let clock = 0;
  const reported: string[] = [];
  const ports = { probe: async () => answer(next, TARGET, 2), sleep: async (ms: number) => void (clock += ms), now: () => clock, alive: () => true, report: (line: string) => void reported.push(line) };
  const why = await watchServe(ports, { confirmed, atRestart }, TARGET, DEFAULT_WATCH_WINDOW);
  return { run, why, reported };
}

const ROLLED_BACK = "1 more run(s) failed or need recovery during the 120 s watch";

describe("the deploy health watch over a ci-wait (TP-7011)", () => {
  it("a ci-wait give-up that began before the deploy does not roll it back", async () => {
    const { run, why, reported } = await deployAround({ ageMs: CEILING });

    expect(run.status).toBe("failed");
    expect(run.error).toContain("on a CI backlog");
    expect(why).toBeUndefined();
    expect(reported).toEqual([`1 run(s) failed on a timer that began before the restart, not counted against the build: ${run.id}\n`]);
  });

  it("a ci-wait timeout on a check that never reported, due at the restart, does not roll it back", async () => {
    const { run, why } = await deployAround({ ageMs: TIMEOUT, onRestart: (fake) => fake.setRuns(HEAD, []) });

    expect(run.error).toContain(`ci-wait timed out after ${TIMEOUT} ms`);
    expect(why).toBeUndefined();
  });

  it("publishes the timers the real ci-wait route runs on", async () => {
    const gaveUp = await deployAround({ ageMs: CEILING });
    const timedOut = await deployAround({ ageMs: TIMEOUT, onRestart: (fake) => fake.setRuns(HEAD, []) });

    expect(gaveUp.run.error).toContain(`gave up after ${CI_WAIT_BOUNDS.backlog} ms`);
    expect(timedOut.run.error).toContain(`timed out after ${CI_WAIT_BOUNDS.timeout} ms`);
  });

  it("a 60 min backlogged ci-wait the new build no longer reads as a backlog rolls back", async () => {
    const { run, why } = await deployAround({ ageMs: 60 * MIN, onRestart: (fake) => fake.setRuns(HEAD, []) });

    expect(run.error).toContain(`ci-wait timed out after ${TIMEOUT} ms: waiting on validate`);
    expect(why).toContain(ROLLED_BACK);
  });

  it.each([
    ["long past at the restart", 60 * MIN, 1],
    ["due at the restart", 5 * MIN, 5 * MIN],
  ])("a new build that shortens the ci-wait timer rolls back when the short deadline was %s", async (_name, ageMs, ciTimeoutMs) => {
    const { run, why } = await deployAround({ ageMs, ciTimeoutMs, onRestart: (fake) => fake.setRuns(HEAD, []) });

    expect(run.error).toContain(`ci-wait timed out after ${ciTimeoutMs} ms`);
    expect(why).toContain(ROLLED_BACK);
  });

  it("a new build that ends a ci-wait before its timer has run rolls back", async () => {
    const { run, why } = await deployAround({ ageMs: 10 * MIN });

    expect(run.error).toContain(`gave up after ${CEILING} ms on a CI backlog`);
    expect(why).toContain(ROLLED_BACK);
  });

  it("a ci-wait that began after the restart and gave up rolls back", async () => {
    const { run, why } = await deployAround({});

    expect(run.error).toContain("on a CI backlog");
    expect(why).toContain(ROLLED_BACK);
  });

  it("a ci-wait begun before the deploy whose reads the new build breaks rolls back when it times out", async () => {
    const breakReads = (fake: FakeGitHub): void => void (fake.wire.getPr = async () => Promise.reject(new TypeError("pr.head is undefined")));

    const { run, why } = await deployAround({ ageMs: TIMEOUT, onRestart: breakReads });

    expect(run.error).toContain("pr.head is undefined");
    expect(why).toContain(ROLLED_BACK);
  });
});
