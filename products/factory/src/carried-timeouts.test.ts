import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGitHub, fakeSha, githubPort, successRun, type CheckRun, type FakeGitHub } from "@titan-design/github";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineWorkflow } from "./definition.js";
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
function serve(dbPath: string, fake: FakeGitHub, stuck: boolean): FactoryHost {
  const clock = { now: Date.now() };
  const sleep = stuck ? () => new Promise<void>(() => undefined) : async (ms: number) => void (clock.now += ms);
  const host = openFactoryHost({ dbPath, workflows: [waits], routes: landRoutes({ port: githubPort(fake.wire), now: () => clock.now, sleep }) });
  let open = true;
  cleanups.push(() => void (open && host.close()));
  return { ...host, close: () => void ((open = false), host.close()) };
}

const answer = (host: FactoryHost, sha: string, pid: number) => ({ ok: true, pid, build: { sha }, ...factoryHealth(host) });

interface Deploy {
  /** Whether the wait was already polling when the old serve stopped, or starts under the new one. */
  startsBefore: boolean;
  /** What the new build does to GitHub reads. */
  onRestart?: (fake: FakeGitHub) => void;
}

/** Restarts serve onto TARGET around one ci-wait, lets that run end, and answers what the health watch says of the new build. */
async function deployAround({ startsBefore, onRestart }: Deploy) {
  const dir = mkdtempSync(join(tmpdir(), "factory-carried-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "factory.sqlite3");
  const fake = backlogged();
  const old = serve(dbPath, fake, true);
  const carried = startsBefore ? old.runtime.start(waits.name) : undefined;
  if (carried !== undefined) await vi.waitFor(() => expect(Date.parse(old.runtime.status(carried)?.activeSteps[WAIT]?.startedAt ?? "")).toBeLessThan(Date.now()));
  const atRestart = answer(old, OLD, 1);
  old.close();

  onRestart?.(fake);
  const next = serve(dbPath, fake, false);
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
    const { run, why, reported } = await deployAround({ startsBefore: true });

    expect(run.status).toBe("failed");
    expect(run.error).toContain("on a CI backlog");
    expect(why).toBeUndefined();
    expect(reported).toEqual([`1 run(s) failed on a timer that began before the restart, not counted against the build: ${run.id}\n`]);
  });

  it("a ci-wait timeout on a check that never reported, begun before the deploy, does not roll it back", async () => {
    const { run, why } = await deployAround({ startsBefore: true, onRestart: (fake) => fake.setRuns(HEAD, []) });

    expect(run.error).toContain("ci-wait timed out after");
    expect(why).toBeUndefined();
  });

  it("a ci-wait that began after the restart and gave up rolls back", async () => {
    const { run, why } = await deployAround({ startsBefore: false });

    expect(run.error).toContain("on a CI backlog");
    expect(why).toContain(ROLLED_BACK);
  });

  it("a ci-wait begun before the deploy whose reads the new build breaks rolls back when it times out", async () => {
    const breakReads = (fake: FakeGitHub): void => void (fake.wire.getPr = async () => Promise.reject(new TypeError("pr.head is undefined")));

    const { run, why } = await deployAround({ startsBefore: true, onRestart: breakReads });

    expect(run.error).toContain("pr.head is undefined");
    expect(why).toContain(ROLLED_BACK);
  });
});
