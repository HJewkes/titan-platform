import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeSha, githubPort } from "@titan-design/github";
import type { WorkflowContext } from "@titan-design/workflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineWorkflow } from "../definition.js";
import { frozenDecision } from "../gate-brief.js";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { REPO, gateId, gateOpened } from "../test-support/land.js";
import { MERGE, mainWorld, settled } from "../test-support/main-ci.js";
import { OWNER } from "../test-support/resolver.js";
import { factoryRoutesFor } from "../workflows.js";
import { step } from "../workflows/land.js";
import { freezeStoreRef, type FreezeStore } from "./freeze.js";
import type { MainRedWiring } from "./main-red.js";
import { POST_MERGE_STEPS, shepherdMainCi } from "./post-merge.js";
import { shepherdStoreRef } from "./store.js";

const NAME = "main-gate-replay";
const EARLIER_RED = fakeSha("earlier-red");
const Any = z.looseObject({});
const target = { repo: REPO, pr: 1, mergeSha: MERGE };
const red = (ctx: WorkflowContext) => ({ ...target, runId: ctx.runId, episode: 1 });

const dirs: string[] = [];
const hosts: FactoryHost[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.close());
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

/** One factory database that successive builds open; `conclusion` is main CI at the merge, and every seat message and fix task is kept. */
function deployments(conclusion: "success" | "failure") {
  const dir = mkdtempSync(join(tmpdir(), "tp6969-"));
  dirs.push(dir);
  const told: string[] = [];
  const added: string[] = [];
  const mainRed: Omit<MainRedWiring, "freezes"> = { tasks: { findByTag: async () => undefined, add: async (_initiative, fields) => `FX-${added.push(fields.title)}` } };
  const open = (run: (ctx: WorkflowContext) => Promise<unknown>) => {
    const fake = mainWorld();
    fake.setRuns(MERGE, [settled(6, conclusion, 0)]);
    if (conclusion === "success") fake.compares.set(`${EARLIER_RED}...${MERGE}`, { mergeBaseSha: fakeSha("older"), files: [] });
    let clock = 0;
    const freeze = freezeStoreRef(() => clock);
    const exitNotice = { seatFor: () => "demo-seat", lastReport: async () => undefined, send: async (_seat: string, text: string) => void told.push(text) };
    const routes = factoryRoutesFor({ port: githubPort(fake.wire), store: shepherdStoreRef(), freeze, now: () => clock, sleep: async (ms) => void (clock += ms), mainRed, exitNotice });
    const host = openFactoryHost({ dbPath: join(dir, "factory.sqlite3"), workflows: [defineWorkflow({ name: NAME, steps: POST_MERGE_STEPS, run: async (ctx) => void (await run(ctx)) })], routes, gatePollMs: 5 });
    hosts.push(host);
    return { host, freezes: () => freeze.get() };
  };
  return { open, told, added };
}

/** Post-merge as it is now, with an after stage so a run past the main gates has somewhere to wait. */
const thisBuild = (ctx: WorkflowContext) => shepherdMainCi(ctx, target, ["deploy"]);

async function askAs(ctx: WorkflowContext, gate: string): Promise<void> {
  await ctx.assisted(gate, "Stay frozen, or unfreeze?", { ...frozenDecision({ repo: REPO, mergeSha: MERGE, situation: "main is red" }), recordCancel: true });
}

async function readMain(ctx: WorkflowContext): Promise<void> {
  await step(ctx, "sh-main-ci", { ...target, after: ["deploy"] }, Any);
}

const frozenBefore = (freezes: FreezeStore) => {
  freezes.freeze(REPO, EARLIER_RED);
  freezes.setFixer(REPO, 1, "fix-demo-aaaaaaa");
};

/** The build before TP-6969, up to each gate. The fixer step finished before the rerun, as it does while the rerun waits on CI. */
const EARLIER_BUILD = {
  again: async (ctx: WorkflowContext) => {
    await readMain(ctx);
    await step(ctx, "sh-freeze", red(ctx), Any);
    await askAs(ctx, "main-red-again");
  },
  noFixer: async (ctx: WorkflowContext) => {
    await readMain(ctx);
    await step(ctx, "sh-freeze", red(ctx), Any);
    await step(ctx, "sh-file-fix-task", red(ctx), Any);
    await step(ctx, "sh-spawn-fixer", { ...red(ctx), task: "titan-platform/FX-1", fixer: false }, Any);
    await step(ctx, "sh-main-rerun", { ...red(ctx), task: "titan-platform/FX-1" }, Any);
    await askAs(ctx, "main-frozen");
  },
  stillFrozen: async (ctx: WorkflowContext) => {
    await readMain(ctx);
    await step(ctx, "sh-unfreeze", red(ctx), Any);
    await askAs(ctx, "main-frozen");
  },
};

async function acknowledgeAfterStages(host: FactoryHost, runId: string) {
  await vi.waitFor(() => expect(host.pendingGates().map((gate) => gate.stepId)).toEqual(["after-stages"]));
  host.runtime.signal(runId, "after-stages", { decision: "acknowledged", mergeSha: MERGE }, OWNER);
  return host.runtime.wait(runId);
}

const idsOf = (host: FactoryHost, runId: string) => Object.values(host.runtime.status(runId)!.stepResults).map((result) => result.stepId);

describe("a run an earlier build left on a main gate", () => {
  it.each([
    ["main-red-again after a red under a fixer", "main-red-again", "failure", EARLIER_BUILD.again, frozenBefore],
    ["main-frozen after no fixer was spawned", "main-frozen", "failure", EARLIER_BUILD.noFixer, () => undefined],
    ["main-frozen after a green merge left the repo frozen", "main-frozen", "success", EARLIER_BUILD.stillFrozen, frozenBefore],
  ] as const)("replays %s, thaws on the owner's word and tells no seat", async (_case, gate, conclusion, earlier, before) => {
    const deploys = deployments(conclusion);
    const first = deploys.open(earlier);
    before(first.freezes());
    const runId = first.host.runtime.start(NAME, {});
    await gateOpened(first.host, gateId(runId, gate));
    first.host.close();

    const second = deploys.open(thisBuild);
    await second.host.adopt();
    await vi.waitFor(() => expect(second.host.pendingGates().map((pending) => pending.stepId)).toEqual([gate]));
    second.host.runtime.signal(runId, gate, { decision: "unfreeze", mergeSha: MERGE }, OWNER);
    const run = await acknowledgeAfterStages(second.host, runId);

    expect(run.status).toBe("completed");
    expect(second.freezes().isFrozen(REPO)).toBe(false);
    expect(deploys.told).toEqual([]);
    expect(idsOf(second.host, runId)).toEqual(expect.arrayContaining(["sh-thaw", "sh-cleanup"]));
  }, 20_000);

  it("replays past a main-frozen gate the owner already answered", async () => {
    const deploys = deployments("failure");
    const first = deploys.open(async (ctx) => {
      await EARLIER_BUILD.noFixer(ctx);
      await ctx.assisted("after-stages", "Do them by hand.", { schema: z.object({ decision: z.literal("acknowledged"), mergeSha: z.string() }), brief: { summary: "After stages wait.", evidenceRef: "$ git status" } });
    });
    const runId = first.host.runtime.start(NAME, {});
    await gateOpened(first.host, gateId(runId, "main-frozen"));
    first.host.runtime.signal(runId, "main-frozen", { decision: "stay-frozen", mergeSha: MERGE }, OWNER);
    await gateOpened(first.host, gateId(runId, "after-stages"));
    first.host.close();

    const second = deploys.open(thisBuild);
    await second.host.adopt();
    const run = await acknowledgeAfterStages(second.host, runId);

    expect(run.status).toBe("completed");
    expect(deploys.told).toEqual([]);
  }, 20_000);

  it("refuses an unfreeze answer once a later red has frozen the repo again", async () => {
    const deploys = deployments("failure");
    const first = deploys.open(EARLIER_BUILD.noFixer);
    const runId = first.host.runtime.start(NAME, {});
    await gateOpened(first.host, gateId(runId, "main-frozen"));
    first.freezes().release(REPO, 1);
    first.freezes().freeze(REPO, EARLIER_RED);
    first.host.close();

    const second = deploys.open(thisBuild);
    await second.host.adopt();
    await vi.waitFor(() => expect(second.host.pendingGates()).toHaveLength(1));
    second.host.runtime.signal(runId, "main-frozen", { decision: "unfreeze", mergeSha: MERGE }, OWNER);
    await acknowledgeAfterStages(second.host, runId);

    expect(second.freezes().get(REPO)).toMatchObject({ episode: 2, redSha: EARLIER_RED });
  }, 20_000);
});

describe("a run restarted after its seat notice", () => {
  it.each([
    ["red again", frozenBefore, "sh-main-notice:red-again"],
    ["red with no fixer", () => undefined, "sh-main-notice:no-fixer"],
  ] as const)("files no second task and sends no second message when main was %s", async (_case, before, notice) => {
    const deploys = deployments("failure");
    const first = deploys.open(thisBuild);
    before(first.freezes());
    const runId = first.host.runtime.start(NAME, {});
    await gateOpened(first.host, gateId(runId, "after-stages"));
    first.host.close();

    const second = deploys.open(thisBuild);
    await second.host.adopt();
    const run = await acknowledgeAfterStages(second.host, runId);

    expect(run.status).toBe("completed");
    expect(idsOf(second.host, runId)).toContain(notice);
    expect(deploys.added).toHaveLength(1);
    expect(deploys.told).toHaveLength(1);
  }, 20_000);
});
