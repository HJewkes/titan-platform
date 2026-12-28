import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGitHub, fakeSha, githubPort, successRun, type FakeGitHub } from "@titan-design/github";
import type { WorkflowContext } from "@titan-design/workflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineWorkflow } from "../definition.js";
import { acknowledgeBrief } from "../gate-brief.js";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { REPO, gateId, gateOpened } from "../test-support/land.js";
import { OWNER } from "../test-support/resolver.js";
import { factoryRoutesFor } from "../workflows.js";
import { step } from "../workflows/land.js";
import { headGreenOnSameTree } from "./main-ci-tree.js";
import { POST_MERGE_STEPS, shepherdMainCi } from "./post-merge.js";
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

  function world(headRuns = [successRun("validate", 1), successRun("dag-check", 2)], mergeTree = "same") {
    const fake = fakeGitHub();
    fake.setRuns(HEAD, headRuns);
    fake.commits.set(HEAD, { sha: HEAD, parents: [], tree: fakeSha("same") });
    fake.commits.set(MERGE, { sha: MERGE, parents: [HEAD], tree: fakeSha(mergeTree) });
    return githubPort(fake.wire);
  }

  it("is green on the head when the merge commit records the head's tree and the head is green on every required context", async () => {
    expect(await headGreenOnSameTree(world(), ["validate"], input)).toMatchObject({ verdict: "green", headSha: HEAD });
  });

  it("is unread when the merge commit records another tree", async () => {
    expect(await headGreenOnSameTree(world(undefined, "other"), ["validate"], input)).toBeUndefined();
  });

  it("is unread when the head misses a required context", async () => {
    expect(await headGreenOnSameTree(world([successRun("validate", 1)]), ["validate"], input)).toBeUndefined();
  });

  it("is unread for a repo with no status contexts, whose main runs its own CI", async () => {
    expect(await headGreenOnSameTree(world(), [], input)).toBeUndefined();
  });

  it("is unread when the merge named no head, as for a PR merged elsewhere", async () => {
    expect(await headGreenOnSameTree(world(), ["validate"], { repo: REPO, mergeSha: MERGE, baseRef: "main" })).toBeUndefined();
  });
});
