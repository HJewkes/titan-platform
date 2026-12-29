import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGitHub, fakeSha, githubPort, successRun, type CheckRun, type FakeGitHub, type GitHubPort } from "@titan-design/github";
import type { RoutedStepInput, WorkflowContext } from "@titan-design/workflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineWorkflow } from "../definition.js";
import { acknowledgeBrief } from "../gate-brief.js";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { REPO, gateId, gateOpened } from "../test-support/land.js";
import { OWNER } from "../test-support/resolver.js";
import { factoryRoutesFor } from "../workflows.js";
import { step } from "../workflows/land.js";
import { freezeStoreRef } from "./freeze.js";
import type { MainCi } from "./main-ci-judge.js";
import { mainLateRoutes } from "./main-ci-late.js";
import type { MainRedWiring } from "./main-red.js";
import type { ExitNoticePorts } from "./ports.js";
import { POST_MERGE_STEPS, shepherdMainCi } from "./post-merge.js";
import { shepherdStoreRef } from "./store.js";

const HEAD = fakeSha("head");
const MERGE = fakeSha("merge");
const TIP = fakeSha("later-main");
const EARLIER_RED = fakeSha("earlier-red");
const HOUR = 60 * 60_000;
const MIN = 60_000;

const dirs: string[] = [];
const hosts: FactoryHost[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.close());
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

const settled = (id: number, conclusion: string, at: number): CheckRun => successRun("validate", id, new Date(at).toISOString(), conclusion);
const running = (id: number): CheckRun => ({ ...settled(id, "success", 0), status: "in_progress", conclusion: null, completedAt: null });

function mainWorld(): FakeGitHub {
  const fake = fakeGitHub();
  fake.rules = { contexts: ["validate"], strict: false };
  fake.addPr({ headSha: HEAD, baseRef: "main" });
  fake.setRuns(HEAD, [successRun("validate", 1)]);
  fake.refs.set("main", MERGE);
  return fake;
}

/** Main moves to `sha`, a later commit containing every sha in `over`, listed newest first. */
function pushMain(fake: FakeGitHub, sha: string, over: string[], runs: CheckRun[]): void {
  for (const older of over) fake.compares.set(`${older}...${sha}`, { mergeBaseSha: older, files: [] });
  fake.history = [sha, ...over].map((commit) => ({ sha: commit, message: commit, committedAt: "2026-10-25T10:00:00Z" }));
  fake.setRuns(sha, runs);
  fake.refs.set("main", sha);
}

/** `port` with `events` applied to the fake once the clock reaches each one's time. */
function scheduled(fake: FakeGitHub, clock: () => number, events: [number, () => void][]): GitHubPort {
  const due = [...events];
  const apply = () => {
    while (due[0] !== undefined && clock() >= due[0][0]) due.shift()![1]();
  };
  const port = githubPort(fake.wire);
  return { ...port, checkRuns: async (repo, sha) => (apply(), port.checkRuns(repo, sha)), getHeadSha: async (repo, ref) => (apply(), port.getHeadSha(repo, ref)) };
}

interface PostMergeOptions {
  events?: (fake: FakeGitHub) => [number, () => void][];
  after?: ("deploy" | "release")[];
  notice?: Partial<ExitNoticePorts>;
}

/** Post-merge alone, for PR 1 merged at MERGE, on a clock that starts at 0. */
function postMergeWorld({ events = () => [], after = [], notice }: PostMergeOptions = {}) {
  const fake = mainWorld();
  const clock = { now: 0 };
  const told: { seat: string; text: string }[] = [];
  const added: string[] = [];
  const spawned: string[] = [];
  const verdicts: MainCi[] = [];
  const freeze = freezeStoreRef(() => clock.now);
  const exitNotice: ExitNoticePorts = { seatFor: () => "demo-seat", lastReport: async () => undefined, send: async (seat, text) => void told.push({ seat, text }), ...notice };
  const mainRed: Omit<MainRedWiring, "freezes"> = {
    tasks: { findByTag: async () => undefined, add: async (_initiative, fields) => `FX-${added.push(fields.title)}` },
    fixers: { roster: async () => [], spawn: async (name) => void spawned.push(name) },
    checkoutFor: () => tmpdir(),
  };
  const port = scheduled(fake, () => clock.now, events(fake));
  const routes = factoryRoutesFor({ port, store: shepherdStoreRef(), freeze, now: () => clock.now, sleep: async (ms, signal) => (signal.throwIfAborted(), void (clock.now += ms)), mainRed, exitNotice });
  const workflow = defineWorkflow({ name: "post-merge-late", steps: POST_MERGE_STEPS, run: async (ctx) => void verdicts.push(await shepherdMainCi(ctx, { repo: REPO, pr: 1, mergeSha: MERGE }, after, true)) });
  const host = openFactoryHost({ dbPath: ":memory:", workflows: [workflow], routes, gatePollMs: 5 });
  hosts.push(host);
  const runId = host.runtime.start("post-merge-late", {});
  const steps = () => Object.values(host.runtime.status(runId)!.stepResults);
  return { host, runId, told, added, spawned, verdicts, freezes: () => freeze.get(), ids: () => steps().map((result) => result.stepId), resultOf: (stepId: string) => steps().find((result) => result.stepId === stepId)?.data?.result };
}

const cleanups = (ids: string[]) => ids.filter((id) => id === "sh-cleanup").length;
const redAfter = (hours: number) => (fake: FakeGitHub): [number, () => void][] => {
  fake.setRuns(MERGE, [running(5)]);
  return [[hours * HOUR, () => fake.setRuns(MERGE, [settled(6, "failure", hours * HOUR)])]];
};

describe("post-merge on an unread main", () => {
  it("opens no gate on an unread main: tells the seat, cleans up, then keeps reading", async () => {
    const w = postMergeWorld();

    await w.host.runtime.wait(w.runId);

    expect(w.ids().slice(-4)).toEqual(["sh-main-ci", "sh-main-notice", "sh-cleanup", "sh-main-ci-late"]);
    expect(w.host.gates.listPending()).toEqual([]);
    expect(w.verdicts).toMatchObject([{ verdict: "none", detail: expect.stringContaining("within 1440 min") }]);
    expect(w.told).toEqual([{ seat: "demo-seat", text: expect.stringContaining(`at merge ${MERGE} (PR #1) is not red, but unread`) }]);
    expect(w.told[0]!.text).toContain("No owner gate is open");
    expect(w.told[0]!.text).toContain("until about 1970-01-02T01:00:00.000Z");
  });

  it("a run still going past the first budget that then turns red freezes the repo, files one fix task, spawns one fixer and tells the seat", async () => {
    const w = postMergeWorld({ events: redAfter(8) });

    await w.host.runtime.wait(w.runId);

    expect(w.verdicts).toMatchObject([{ verdict: "red", detail: "failed: validate" }]);
    expect(w.freezes().get(REPO)).toMatchObject({ redSha: MERGE });
    expect(w.added).toHaveLength(1);
    expect(w.spawned).toHaveLength(1);
    expect(w.told.map(({ text }) => text)).toEqual([expect.stringContaining("not red, but unread"), expect.stringContaining("turned red after it was reported unread")]);
    expect(cleanups(w.ids())).toBe(1);
  });

  it("freezes at the later main commit the red was read at, not at the merge", async () => {
    const events = (fake: FakeGitHub): [number, () => void][] => {
      fake.setRuns(MERGE, [running(5)]);
      return [[8 * HOUR, () => (fake.setRuns(MERGE, [settled(6, "cancelled", 8 * HOUR)]), pushMain(fake, TIP, [MERGE], [settled(7, "failure", 8 * HOUR)]))]];
    };
    const w = postMergeWorld({ events });

    await w.host.runtime.wait(w.runId);

    expect(w.freezes().get(REPO)).toMatchObject({ redSha: TIP });
  });

  it("a late green unfreezes the repo and answers green, so a release follows", async () => {
    const w = postMergeWorld({
      events: (fake) => {
        fake.setRuns(EARLIER_RED, [settled(3, "failure", 0)]);
        fake.compares.set(`${EARLIER_RED}...${MERGE}`, { mergeBaseSha: EARLIER_RED, files: [] });
        return [[8 * HOUR, () => fake.setRuns(MERGE, [settled(6, "success", 8 * HOUR)])]];
      },
    });
    w.freezes().freeze(REPO, EARLIER_RED);

    await w.host.runtime.wait(w.runId);

    expect(w.verdicts).toMatchObject([{ verdict: "green" }]);
    expect(w.freezes().isFrozen(REPO)).toBe(false);
    expect(w.told).toHaveLength(1);
    expect(cleanups(w.ids())).toBe(1);
  });

  it("a repo whose CI posts only on PR heads stays unread, with no unfreeze, though the head is green", async () => {
    const w = postMergeWorld();
    w.freezes().freeze(REPO, EARLIER_RED);

    await w.host.runtime.wait(w.runId);

    expect(w.verdicts).toMatchObject([{ verdict: "none" }]);
    expect(w.ids()).not.toContain("sh-unfreeze");
    expect(w.freezes().isFrozen(REPO)).toBe(true);
    expect(cleanups(w.ids())).toBe(1);
  });

  it("asks about the after stages last, once the late watch has ended", async () => {
    const w = postMergeWorld({ after: ["deploy"] });

    await gateOpened(w.host, gateId(w.runId, "after-stages"));
    const before = w.ids();
    w.host.runtime.signal(w.runId, "after-stages", { decision: "acknowledged", mergeSha: MERGE }, OWNER);
    await w.host.runtime.wait(w.runId);

    expect(before.at(-1)).toBe("sh-main-ci-late");
    expect(cleanups(w.ids())).toBe(1);
  });
});

describe("the main notice", () => {
  const throwing = () => {
    throw new Error("malformed config");
  };
  const noNotice: [string, Partial<ExitNoticePorts>][] = [
    ["the seat book throws", { seatFor: throwing }],
    ["the send fails", { send: async () => throwing() }],
    ["no seat owns the repo and no hub seat is set", { seatFor: () => undefined }],
  ];
  it.each(noNotice)("records an unsent notice and the run goes on when %s", async (_case, notice) => {
    const w = postMergeWorld({ notice });

    await w.host.runtime.wait(w.runId);

    expect(w.resultOf("sh-main-notice")).toMatchObject({ sent: false });
    expect(w.verdicts).toHaveLength(1);
  });

  it("goes to the hub seat when no seat owns the repo", async () => {
    const w = postMergeWorld({ notice: { seatFor: () => undefined, hubSeat: () => "hub-seat" } });

    await w.host.runtime.wait(w.runId);

    expect(w.told.map(({ seat }) => seat)).toEqual(["hub-seat"]);
  });
});

const T0 = Date.parse("2026-10-25T10:00:00Z");

/** Runs the late step with this process at `restartedAt` ms after the step first started at T0. */
async function lateRead(restartedAt: number, events: (fake: FakeGitHub) => [number, () => void][]) {
  const fake = mainWorld();
  const clock = { now: T0 + restartedAt, waits: [] as number[] };
  const port = scheduled(fake, () => clock.now - T0, events(fake));
  const sleep = async (ms: number) => void ((clock.now += ms), clock.waits.push(ms / MIN));
  const route = mainLateRoutes(port, { now: () => clock.now, sleep }, undefined).find((candidate) => candidate.match === "sh-main-ci-late")!;
  const prompt = JSON.stringify({ repo: REPO, pr: 1, mergeSha: MERGE, baseRef: "main", after: [] });
  const routed: RoutedStepInput = { runId: "r", workflowName: "w", stepId: "sh-main-ci-late", iteration: 0, prompt, signal: new AbortController().signal, attempt: 0, requestKey: "k", firstStartedAt: new Date(T0).toISOString(), restarts: 1 };
  const outcome = z.object({ ok: z.literal(true), output: z.string() }).parse(await route.runner.run(routed));
  return { result: z.object({ result: z.looseObject({}) }).parse(JSON.parse(outcome.output)).result, endedAt: clock.now - T0, waits: clock.waits };
}

const from = (at: number, change: (fake: FakeGitHub) => void) => (fake: FakeGitHub): [number, () => void][] => [[at, () => change(fake)]];

describe("the late watch of main", () => {
  it("restarted after 24 h judges main once more: a red is answered, and an unread main ends it", async () => {
    const red = await lateRead(30 * HOUR, from(0, (fake) => fake.setRuns(MERGE, [settled(6, "failure", T0 + 20 * HOUR)])));
    const unread = await lateRead(30 * HOUR, () => []);

    expect(red).toMatchObject({ result: { verdict: "red" }, waits: [] });
    expect(unread).toMatchObject({ result: { verdict: "none" }, waits: [] });
  });

  it("restarted partway waits only what is left of the 24 h", async () => {
    expect(await lateRead(20 * HOUR, () => [])).toMatchObject({ result: { verdict: "none" }, endedAt: 24 * HOUR });
  });

  it("backs off from 5 to 60 min while main is unread", async () => {
    const { waits } = await lateRead(0, () => []);

    expect(waits.slice(0, 6)).toEqual([5, 10, 20, 40, 60, 60]);
  });

  it("re-reads a failed last read at the exit rate, not an hour later", async () => {
    const { result, endedAt } = await lateRead(24 * HOUR, (fake) => {
      fake.readFaults.listCheckRuns = [new Error("bad gateway")];
      fake.setRuns(MERGE, [settled(6, "failure", T0 + 20 * HOUR)]);
      return [];
    });

    expect(result).toMatchObject({ verdict: "red" });
    expect(endedAt).toBe(24 * HOUR + MIN / 2);
  });

  it("reads main every 5 min while it holds a red, and lets a fix that turns green within the hour clear it", async () => {
    const { result, waits } = await lateRead(20 * HOUR, (fake) => {
      fake.setRuns(MERGE, [settled(6, "failure", T0 + 20 * HOUR)]);
      return [[20.5 * HOUR, () => pushMain(fake, TIP, [MERGE], [settled(7, "success", T0 + 20.5 * HOUR)])]];
    });

    expect(result).toMatchObject({ verdict: "green", acknowledgedSha: TIP });
    expect(waits).toEqual([5, 5, 5, 5, 5, 5]);
  });

  it("holds a red for the full hour past the end of the watch rather than dropping it", async () => {
    const { result, endedAt } = await lateRead(23.5 * HOUR, (fake) => (fake.setRuns(MERGE, [settled(6, "failure", T0 + 23.5 * HOUR)]), []));

    expect(result).toMatchObject({ verdict: "red" });
    expect(endedAt).toBe(24.5 * HOUR);
  });

  it("counts a green on a later main commit that is no longer the tip, while the merge's own run still goes", async () => {
    const GREEN = fakeSha("green-then-passed");
    const { result } = await lateRead(0, (fake) => {
      fake.setRuns(MERGE, [running(5)]);
      fake.setRuns(GREEN, [settled(6, "success", T0)]);
      fake.compares.set(`${MERGE}...${GREEN}`, { mergeBaseSha: MERGE, files: [] });
      pushMain(fake, TIP, [GREEN, MERGE], [running(7)]);
      return [];
    });

    expect(result).toMatchObject({ verdict: "green", acknowledgedSha: GREEN });
  });

  it("never clears a red with a green main commit older than it", async () => {
    const GREEN = fakeSha("green-before-red");
    const { result } = await lateRead(0, (fake) => {
      fake.setRuns(MERGE, [settled(5, "cancelled", T0)]);
      pushMain(fake, TIP, [GREEN, MERGE], [settled(7, "failure", T0)]);
      return [[6 * MIN, () => (fake.compares.set(`${MERGE}...${GREEN}`, { mergeBaseSha: MERGE, files: [] }), fake.setRuns(GREEN, [settled(6, "success", T0)]))]];
    });

    expect(result).toMatchObject({ verdict: "red", readSha: TIP });
  });
});

/** The main-ci-timeout gate as post-merge opened it before TP-2400 b, after the same `sh-main-ci` read. */
async function beforeTp2400b(ctx: WorkflowContext): Promise<void> {
  await step(ctx, "sh-main-ci", { repo: REPO, pr: 1, mergeSha: MERGE, after: [] }, z.looseObject({}));
  const about = { repo: REPO, mergeSha: MERGE, headline: `No completed main CI run on ${REPO} contains the merge`, detail: "unread" };
  await ctx.assisted("main-ci-timeout", `Main CI on ${REPO} at merge ${MERGE} (PR #1) is not red, but unread. Acknowledge.`, { schema: z.object({ decision: z.literal("acknowledged"), mergeSha: z.string() }), brief: acknowledgeBrief(about), recordCancel: true });
}

function replayHost(dbPath: string, legacy: boolean): FactoryHost {
  let clock = 0;
  const run = async (ctx: WorkflowContext) => (legacy ? beforeTp2400b(ctx) : void (await shepherdMainCi(ctx, { repo: REPO, pr: 1, mergeSha: MERGE }, [])));
  const routes = factoryRoutesFor({ port: githubPort(mainWorld().wire), store: shepherdStoreRef(), now: () => clock, sleep: async (ms) => void (clock += ms) });
  const host = openFactoryHost({ dbPath, workflows: [defineWorkflow({ name: "post-merge-replay", steps: POST_MERGE_STEPS, run })], routes, gatePollMs: 5 });
  hosts.push(host);
  return host;
}

describe("a run paused on main-ci-timeout by the earlier build", () => {
  it("replays to the same gate, and finishes on the owner's acknowledgement with no notice and no late watch", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tp2400b2-"));
    dirs.push(dir);
    const dbPath = join(dir, "factory.sqlite3");
    const first = replayHost(dbPath, true);
    const runId = first.runtime.start("post-merge-replay", {});
    await gateOpened(first, gateId(runId, "main-ci-timeout"));
    first.close();

    const second = replayHost(dbPath, false);
    await second.adopt();
    await vi.waitFor(() => expect(second.pendingGates().map((gate) => gate.stepId)).toContain("main-ci-timeout"));
    second.runtime.signal(runId, "main-ci-timeout", { decision: "acknowledged", mergeSha: MERGE }, OWNER);
    const run = await second.runtime.wait(runId);

    const ids = Object.values(run.stepResults).map((result) => result.stepId);
    expect(run.status).toBe("completed");
    expect(ids).not.toContain("sh-main-notice");
    expect(ids).not.toContain("sh-main-ci-late");
    expect(cleanups(ids)).toBe(1);
  }, 20_000);
});
