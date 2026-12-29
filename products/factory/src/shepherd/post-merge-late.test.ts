import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeSha, githubPort, type FakeGitHub, type GitHubPort } from "@titan-design/github";
import type { WorkflowContext } from "@titan-design/workflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineWorkflow } from "../definition.js";
import { acknowledgeBrief } from "../gate-brief.js";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { REPO, gateId, gateOpened } from "../test-support/land.js";
import { HOUR, MERGE, TIP, mainWorld, pushMain, running, scheduled, settled, type MainEvents } from "../test-support/main-ci.js";
import { OWNER } from "../test-support/resolver.js";
import { factoryRoutesFor } from "../workflows.js";
import { step } from "../workflows/land.js";
import { freezeStoreRef } from "./freeze.js";
import type { MainCi } from "./main-ci-judge.js";
import type { MainRedWiring } from "./main-red.js";
import type { ExitNoticePorts } from "./ports.js";
import { POST_MERGE_STEPS, shepherdMainCi } from "./post-merge.js";
import { shepherdStoreRef } from "./store.js";

const EARLIER_RED = fakeSha("earlier-red");

const dirs: string[] = [];
const hosts: FactoryHost[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.close());
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

interface PostMergeOptions {
  events?: MainEvents;
  after?: ("deploy" | "release")[];
  notice?: Partial<ExitNoticePorts>;
  fixer?: boolean;
  /** Whether compare can be read. */
  comparable?: (base: string, head: string) => boolean;
}

const FLAKE_LOG = "FAIL  src/linear.test.ts > grows linearly\nAssertionError: ratio 8.1 is above the limit 5";

/** Post-merge alone, for PR 1 merged at MERGE, on a clock that starts at 0. */
function postMergeWorld({ events = () => [], after = [], notice, fixer = true, comparable = () => true }: PostMergeOptions = {}) {
  const fake = mainWorld();
  const clock = { now: 0 };
  const told: { seat: string; text: string }[] = [];
  const added: string[] = [];
  const spawned: string[] = [];
  const verdicts: MainCi[] = [];
  const freeze = freezeStoreRef(() => clock.now);
  const exitNotice: ExitNoticePorts = { seatFor: () => "demo-seat", lastReport: async () => undefined, send: async (seat, text) => void told.push({ seat, text }), ...notice };
  const mainRed: Omit<MainRedWiring, "freezes"> = {
    tasks: { findByTag: async () => undefined, add: async (_initiative, fields) => `FX-${added.push(fields.title)}`, markFlake: async () => undefined },
    fixers: { roster: async () => [], spawn: async (name) => void spawned.push(name) },
    checkoutFor: () => tmpdir(),
  };
  const reads = scheduled(fake, () => clock.now, events(fake));
  const rerunGreen = () => fake.setRuns(MERGE, [settled(6, "failure", 8 * HOUR), settled(20, "success", clock.now)]);
  const port: GitHubPort = {
    ...reads,
    compareFiles: async (repo, base, head) => (comparable(base, head) ? reads.compareFiles(repo, base, head) : Promise.reject(new Error("compare is down"))),
    rerunFailed: async () => (rerunGreen(), { done: true as const }),
  };
  const routes = factoryRoutesFor({ port, store: shepherdStoreRef(), freeze, now: () => clock.now, sleep: async (ms, signal) => (signal.throwIfAborted(), void (clock.now += ms)), mainRed, exitNotice });
  const workflow = defineWorkflow({ name: "post-merge-late", steps: POST_MERGE_STEPS, run: async (ctx) => void verdicts.push(await shepherdMainCi(ctx, { repo: REPO, pr: 1, mergeSha: MERGE }, after, fixer)) });
  const host = openFactoryHost({ dbPath: ":memory:", workflows: [workflow], routes, gatePollMs: 5 });
  hosts.push(host);
  const runId = host.runtime.start("post-merge-late", {});
  const steps = () => Object.values(host.runtime.status(runId)!.stepResults);
  return { host, runId, told, added, spawned, verdicts, freezes: () => freeze.get(), ids: () => steps().map((result) => result.stepId), resultOf: (stepId: string) => steps().find((result) => result.stepId === stepId)?.data?.result };
}

const cleanups = (ids: string[]) => ids.filter((id) => id === "sh-cleanup").length;
const redAfter = (hours: number) => (fake: FakeGitHub): ReturnType<MainEvents> => {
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
    const events = (fake: FakeGitHub): ReturnType<MainEvents> => {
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

describe("a late red while the repo is already frozen", () => {
  /** Main moves to TIP, red with no failing test named, at 5 h; the merge's own run then fails on a flake at 8 h. */
  const redUnderRedTip = (fake: FakeGitHub): ReturnType<MainEvents> => {
    fake.setRuns(MERGE, [running(5)]);
    fake.jobLogs.set(6, FLAKE_LOG);
    return [
      [5 * HOUR, () => pushMain(fake, TIP, [MERGE], [settled(7, "failure", 5 * HOUR)])],
      [8 * HOUR, () => fake.setRuns(MERGE, [settled(6, "failure", 8 * HOUR)])],
    ];
  };
  const readable: [string, PostMergeOptions["comparable"]][] = [
    ["contains the merge", () => true],
    ["cannot be compared with the merge", (base, head) => !(base === MERGE && head === TIP)],
  ];
  it.each(readable)("keeps the newer red, so the merge's green rerun never thaws it, when the live red %s", async (_case, comparable) => {
    const w = postMergeWorld({ events: redUnderRedTip, fixer: false, comparable });
    w.freezes().freeze(REPO, TIP);

    w.host.runtime.wait(w.runId).catch(() => undefined);
    await gateOpened(w.host, gateId(w.runId, "main-frozen"));

    expect(w.verdicts).toEqual([]);
    expect(w.freezes().get(REPO)).toMatchObject({ redSha: TIP, redCount: 1 });
    expect(w.resultOf("sh-main-rerun")).toMatchObject({ thawed: false, detail: expect.stringContaining(`moved on to ${TIP}`) });
  });

  it("moves the freeze to the merge when the live red is an older commit", async () => {
    const events = (fake: FakeGitHub): ReturnType<MainEvents> => {
      fake.compares.set(`${MERGE}...${EARLIER_RED}`, { mergeBaseSha: EARLIER_RED, files: [] });
      return redAfter(8)(fake);
    };
    const w = postMergeWorld({ events });
    w.freezes().freeze(REPO, EARLIER_RED);

    await w.host.runtime.wait(w.runId);

    expect(w.freezes().get(REPO)).toMatchObject({ redSha: MERGE, redCount: 2 });
  });

  it("opens a new episode at the merge when the live red thaws while the compare is down", async () => {
    let thaw = () => {};
    const w = postMergeWorld({ events: redAfter(8), comparable: () => (thaw(), false) });
    const { episode } = w.freezes().freeze(REPO, EARLIER_RED);
    thaw = () => void w.freezes().release(REPO, episode);

    await w.host.runtime.wait(w.runId);

    expect(w.freezes().get(REPO)).toMatchObject({ redSha: MERGE, episode: episode + 1 });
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
