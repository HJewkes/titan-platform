import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGitHub, fakeSha, githubPort, successRun, type CheckRun, type FakeGitHub } from "@titan-design/github";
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
import { mainLateRoutes } from "./main-ci-late.js";
import { headGreenOnSameTree } from "./main-ci-tree.js";
import { POST_MERGE_STEPS, shepherdMainCi } from "./post-merge.js";
import type { ExitNoticePorts } from "./ports.js";
import { configuredStatusContexts, withStatusChecks } from "./status-checks.js";
import { shepherdStoreRef } from "./store.js";

const MERGE = fakeSha("merge");
const HEAD = fakeSha("head");

const dirs: string[] = [];
const hosts: FactoryHost[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.close());
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

/** The main-ci-timeout gate as post-merge opened it before TP-2400 b, after the same `sh-main-ci` read. */
async function beforeTp2400b(ctx: WorkflowContext): Promise<void> {
  await step(ctx, "sh-main-ci", { repo: REPO, pr: 1, mergeSha: MERGE, after: [] }, z.looseObject({}));
  const about = { repo: REPO, mergeSha: MERGE, headline: `No completed main CI run on ${REPO} contains the merge`, detail: "unread" };
  await ctx.assisted("main-ci-timeout", `Main CI on ${REPO} at merge ${MERGE} (PR #1) is not red, but unread. Acknowledge.`, { schema: z.object({ decision: z.literal("acknowledged"), mergeSha: z.string() }), brief: acknowledgeBrief(about), recordCancel: true });
}

const postMerge = (legacy: boolean) =>
  defineWorkflow({
    name: "post-merge-replay",
    steps: POST_MERGE_STEPS,
    run: async (ctx) => (legacy ? beforeTp2400b(ctx) : void (await shepherdMainCi(ctx, { repo: REPO, pr: 1, mergeSha: MERGE }, []))),
  });

function hostOn(dbPath: string, legacy: boolean, fake: FakeGitHub): FactoryHost {
  let clock = 0;
  const routes = factoryRoutesFor({ port: githubPort(fake.wire), store: shepherdStoreRef(), now: () => clock, sleep: async (ms) => void (clock += ms) });
  const host = openFactoryHost({ dbPath, workflows: [postMerge(legacy)], routes, gatePollMs: 5 });
  hosts.push(host);
  return host;
}

describe("a run paused on the main-ci-timeout gate before TP-2400 b", () => {
  it("replays to the same pending gate on the build that notifies instead, and finishes on the owner's acknowledgement", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tp2400b-"));
    dirs.push(dir);
    const dbPath = join(dir, "factory.sqlite3");
    const fake = fakeGitHub();
    fake.addPr({ headSha: HEAD });
    const first = hostOn(dbPath, true, fake);
    const runId = first.runtime.start("post-merge-replay", {});
    await gateOpened(first, gateId(runId, "main-ci-timeout"));
    first.close();

    const second = hostOn(dbPath, false, fake);
    await second.adopt();
    await vi.waitFor(() => expect(second.pendingGates().map((gate) => gate.stepId)).toContain("main-ci-timeout"));
    second.runtime.signal(runId, "main-ci-timeout", { decision: "acknowledged", mergeSha: MERGE }, OWNER);
    const run = await second.runtime.wait(runId);

    const ids = Object.values(run.stepResults).map((result) => result.stepId);
    expect(run.status).toBe("completed");
    expect(ids).not.toContain("sh-main-notice");
    expect(ids).toContain("sh-cleanup");
  }, 20_000);
});

describe("main CI read off a status-context repo's PR head", () => {
  const input = { repo: REPO, mergeSha: MERGE, headSha: HEAD, baseRef: "main" };

  const STATUS = ["validate", "dag-check"];

  interface MainSide {
    mergeRuns?: CheckRun[];
    policy?: string;
  }

  function fakeWorld(headRuns = [successRun("validate", 1), successRun("dag-check", 2)], mergeTree = "same", { mergeRuns = [], policy }: MainSide = {}) {
    const fake = fakeGitHub();
    fake.setRuns(MERGE, mergeRuns);
    if (policy !== undefined) fake.files.set("main:.github/required-checks.json", { content: policy, blobSha: fakeSha("policy") });
    fake.setRuns(HEAD, headRuns);
    fake.commits.set(HEAD, { sha: HEAD, parents: [], tree: fakeSha("same") });
    fake.commits.set(MERGE, { sha: MERGE, parents: [HEAD], tree: fakeSha(mergeTree) });
    return fake;
  }

  const world = (...args: Parameters<typeof fakeWorld>) => githubPort(fakeWorld(...args).wire);
  const withMain = (main: MainSide) => world(undefined, undefined, main);
  const policyOf = (branch: object) => JSON.stringify({ version: 1, branches: { main: { contexts: ["validate"], ...branch } } });

  it("is green on the head when the merge commit records the head's tree and the head is green on every required context", async () => {
    expect(await headGreenOnSameTree(world(), STATUS, input)).toMatchObject({ verdict: "green", headSha: HEAD });
  });

  it("is unread when the merge commit records another tree", async () => {
    expect(await headGreenOnSameTree(world(undefined, "other"), STATUS, input)).toBeUndefined();
  });

  it("is unread when the head misses a required context", async () => {
    expect(await headGreenOnSameTree(world([successRun("validate", 1)]), STATUS, input)).toBeUndefined();
  });

  it("is unread when a required context is no status context, so main may run it and has reported nothing", async () => {
    expect(await headGreenOnSameTree(world(), ["validate"], input)).toBeUndefined();
  });

  it("is unread for a repo with no status contexts, whose main runs its own CI", async () => {
    expect(await headGreenOnSameTree(world(), [], input)).toBeUndefined();
  });

  it("is unread when the merge named no head, as for a PR merged elsewhere", async () => {
    expect(await headGreenOnSameTree(world(), STATUS, { repo: REPO, mergeSha: MERGE, baseRef: "main" })).toBeUndefined();
  });

  it("is unread when a required context is red at the merge commit, though the trees match", async () => {
    const port = withMain({ mergeRuns: [successRun("validate", 3, undefined, "failure")] });

    expect(await headGreenOnSameTree(port, STATUS, input)).toBeUndefined();
  });

  it("is unread while a run at the merge commit is still going", async () => {
    const port = withMain({ mergeRuns: [{ ...successRun("push-only", 3), status: "in_progress", conclusion: null, completedAt: null }] });

    expect(await headGreenOnSameTree(port, STATUS, input)).toBeUndefined();
  });

  it("is unread when the repo names a main-only context, which never ran on the head", async () => {
    const port = withMain({ policy: policyOf({ mainContexts: ["test-shard"] }) });

    expect(await headGreenOnSameTree(port, STATUS, input)).toBeUndefined();
  });

  it("is unread when the required-checks policy file is malformed", async () => {
    expect(await headGreenOnSameTree(withMain({ policy: "{" }), STATUS, input)).toBeUndefined();
  });

  it("is green when the policy names no main-only context and main's own runs passed", async () => {
    const port = withMain({ policy: policyOf({}), mergeRuns: [successRun("validate", 3)] });

    expect(await headGreenOnSameTree(port, STATUS, input)).toMatchObject({ verdict: "green" });
  });

  const statusPort = (state?: "failure" | "pending") => {
    const fake = fakeWorld();
    fake.rules = { contexts: ["ci/gate"], strict: false };
    const status = { context: "ci/gate", description: null, targetUrl: null };
    fake.statuses.set(HEAD, [{ ...status, state: "success" }]);
    if (state !== undefined) fake.statuses.set(MERGE, [{ ...status, state }]);
    return withStatusChecks(githubPort(fake.wire), configuredStatusContexts(() => ({ [REPO]: { statusContexts: ["ci/gate"] } })));
  };

  it("is green when nobody posted the status context at the merge commit, whose stand-in run reads queued", async () => {
    expect(await headGreenOnSameTree(statusPort(), ["ci/gate"], input)).toMatchObject({ verdict: "green" });
  });

  it.each(["failure", "pending"] as const)("is unread when the status context is posted %s at the merge commit", async (state) => {
    expect(await headGreenOnSameTree(statusPort(state), ["ci/gate"], input)).toBeUndefined();
  });
});

const HOUR = 60 * 60_000;
const T0 = 1_800_000_000_000;

/** Runs one unread-main step on a clock that starts at T0, re-dispatched after a restart when `firstStartedAt` is given. */
async function lateStep(stepId: string, input: object, { firstStartedAt, notice }: { firstStartedAt?: number; notice?: ExitNoticePorts } = {}) {
  const fake = fakeGitHub();
  fake.refs.set("main", MERGE);
  const clock = { now: T0, sleeps: 0 };
  const sleep = async (ms: number) => void ((clock.now += ms), (clock.sleeps += 1));
  const route = mainLateRoutes(githubPort(fake.wire), { now: () => clock.now, sleep }, notice).find((candidate) => candidate.match === stepId)!;
  const restart = firstStartedAt === undefined ? {} : { firstStartedAt: new Date(firstStartedAt).toISOString(), restarts: 1 };
  const routed: RoutedStepInput = { runId: "r", workflowName: "w", stepId, iteration: 0, prompt: JSON.stringify(input), signal: new AbortController().signal, attempt: 0, requestKey: "k", ...restart };
  const outcome = z.object({ ok: z.literal(true), output: z.string() }).parse(await route.runner.run(routed));
  return { result: z.object({ result: z.looseObject({}) }).parse(JSON.parse(outcome.output)).result, elapsed: clock.now - T0, sleeps: clock.sleeps };
}

describe("the late main watch across a serve restart", () => {
  const watch = (firstStartedAt?: number) => lateStep("sh-main-ci-late", { repo: REPO, pr: 1, mergeSha: MERGE, baseRef: "main" }, { firstStartedAt });

  it("ends after one read when its first start is over 24 h old", async () => {
    const { result, sleeps } = await watch(T0 - 25 * HOUR);

    expect(result).toMatchObject({ closed: false });
    expect(sleeps).toBe(0);
  });

  it("waits only what is left of the 24 h when restarted partway", async () => {
    const { result, elapsed } = await watch(T0 - 20 * HOUR);

    expect(result).toMatchObject({ closed: false });
    expect(elapsed).toBeGreaterThanOrEqual(4 * HOUR);
    expect(elapsed).toBeLessThanOrEqual(5 * HOUR);
  });

  it("waits the whole 24 h on a first run", async () => {
    expect((await watch()).elapsed).toBeGreaterThanOrEqual(24 * HOUR);
  });
});

describe("the unread main notice", () => {
  it("is recorded as unsent, so the run goes on, when the seat book cannot be read", async () => {
    const seatFor = () => {
      throw new Error("malformed config");
    };
    const notice: ExitNoticePorts = { seatFor, lastReport: async () => undefined, send: async () => undefined };

    const { result } = await lateStep("sh-main-notice", { repo: REPO, text: "unread" }, { notice });

    expect(result).toMatchObject({ sent: false });
  });
});
