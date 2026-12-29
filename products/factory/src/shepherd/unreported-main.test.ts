import { fakeGitHub, fakeSha, githubPort, successRun, type CommitStatus, type FakeGitHub, type GitHubPort } from "@titan-design/github";
import { afterEach, describe, expect, it } from "vitest";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { H1, REPO, gateId, gateOpened } from "../test-support/land.js";
import { OWNER } from "../test-support/resolver.js";
import { factoryRoutesFor } from "../workflows.js";
import { freezeStoreRef } from "./freeze.js";
import { readMainCi, SH_MAIN_CI_TIMEOUT_MS, type MainCi } from "./main-ci-judge.js";
import { OWNER_GATE_POLICY } from "./policy.js";
import { shepherdPrWorkflow } from "./pr.js";
import { shepherdStoreRef } from "./store.js";
import { configuredStatusContexts, withStatusChecks } from "./status-checks.js";

const MERGE = fakeSha("merge");
const BEFORE = fakeSha("before-merge");
const OLDEST = fakeSha("oldest");
const TIP = fakeSha("newer-main-push");
const NEWEST = fakeSha("newest-main-push");
const CREATED = "0".repeat(40);
const GATE = "local-gate";
const CI = ".github/workflows/ci.yml";
const POLICY = ".github/required-checks.json";
const MANUAL = "on: workflow_dispatch\njobs: {}\n";
const PUSH = "on:\n  push:\n    branches: [main]\njobs: {}\n";

const status = (state: string, context = GATE): CommitStatus => ({ context, state, targetUrl: null, description: null, createdAt: null, updatedAt: null });
const configured = configuredStatusContexts(() => ({ [REPO]: { statusContexts: [GATE] } }));

/** The branch's moves, newest first, as it went through `tips`, oldest first. */
const movesThrough = (...tips: string[]): Awaited<ReturnType<GitHubPort["refActivity"]>> =>
  tips.slice(1).map((after, at) => ({ before: tips[at]!, after, ref: "refs/heads/main", activityType: "push", actor: "dev" })).reverse();

/** Moves main past the merge through `tips`, each with the manual workflow. */
function advance(fake: FakeGitHub, ...tips: string[]): void {
  const line = [MERGE, ...tips];
  fake.refs.set("main", line.at(-1)!);
  fake.refActivity.set("main", movesThrough(CREATED, OLDEST, BEFORE, ...line));
  tips.forEach((tip) => fake.files.set(`${tip}:${CI}`, { content: MANUAL, blobSha: fakeSha("blob") }));
  line.forEach((from, at) => line.slice(at + 1).forEach((to) => fake.compares.set(`${from}...${to}`, { mergeBaseSha: from, files: [] })));
}

/** A merge into main with two tips before it, whose only workflow starts by hand. */
function manualRepo(workflow = MANUAL): FakeGitHub {
  const fake = fakeGitHub();
  fake.addPr({ headSha: fakeSha("head"), baseRef: "main" });
  fake.refs.set("main", MERGE);
  fake.refActivity.set("main", movesThrough(CREATED, OLDEST, BEFORE, MERGE));
  fake.commits.set(MERGE, { sha: MERGE, parents: [BEFORE], tree: fakeSha("tree-1") });
  fake.files.set(`${MERGE}:${CI}`, { content: workflow, blobSha: fakeSha("blob") });
  return fake;
}

async function readMain(fake: FakeGitHub, port: GitHubPort = githubPort(fake.wire), onTick: (clock: number) => void = () => undefined): Promise<{ result: MainCi; waited: number }> {
  let clock = 0;
  const timing = { now: () => clock, sleep: async (ms: number) => onTick((clock += ms)), pollMs: 10 * 60_000, timeoutMs: SH_MAIN_CI_TIMEOUT_MS };
  const result = await readMainCi(port, { repo: REPO, pr: 1, baseRef: "main", mergeSha: MERGE, after: [] }, timing, new AbortController().signal);
  return { result, waited: clock };
}

const expectStillUnread = (result: MainCi): void => {
  expect(result.verdict).toBe("none");
  expect(result.unreported).toBeUndefined();
};

describe("readMainCi on a base branch nothing reports on", () => {
  it("ends at the first limit as none, never green, and says why", async () => {
    const { result, waited } = await readMain(manualRepo());

    expect(result).toMatchObject({ verdict: "none", unreported: true, detail: expect.stringContaining("main was not checked") });
    expect(waited).toBe(SH_MAIN_CI_TIMEOUT_MS);
  });

  it("does the same when a configured status context is posted on pull request heads only", async () => {
    const fake = manualRepo();
    fake.rules = { contexts: [GATE], strict: false };

    const { result, waited } = await readMain(fake, withStatusChecks(githubPort(fake.wire), configured));

    expect(result).toMatchObject({ verdict: "none", unreported: true });
    expect(waited).toBe(SH_MAIN_CI_TIMEOUT_MS);
  });

  it.each(["on: [pull_request, workflow_dispatch]", "on:\n  pull_request:\n  workflow_call:"])("accepts %j", async (on) => {
    expect((await readMain(manualRepo(`${on}\njobs: {}\n`))).result.unreported).toBe(true);
  });

  it("does the same when main moved on through silent pushes", async () => {
    const fake = manualRepo();
    advance(fake, TIP, NEWEST);

    const { result, waited } = await readMain(fake);

    expect(result).toMatchObject({ verdict: "none", unreported: true });
    expect(waited).toBe(SH_MAIN_CI_TIMEOUT_MS);
  });

  it("needs only the ten tips before the merge in an older branch", async () => {
    const fake = manualRepo();
    const tips = Array.from({ length: 11 }, (_, at) => fakeSha(`tip-${at}`));
    fake.refActivity.set("main", movesThrough(...tips, MERGE));
    fake.statuses.set(tips[0]!, [status("success", "outside-ci")]);

    expect((await readMain(fake)).result.unreported).toBe(true);
  });
});

describe("readMainCi keeps main unread when silence is not proven", () => {
  it.each([PUSH, "on: [push]\n", "on: push\n", "on:\n  schedule:\n    - cron: '0 0 * * *'\n", "on: merge_group\n", "jobs: {}\n", "on: [workflow_dispatch\n"])("with a workflow reading %j", async (workflow) => {
    expectStillUnread((await readMain(manualRepo(workflow))).result);
  });

  it("with a push workflow beside the manual one", async () => {
    const fake = manualRepo();
    fake.files.set(`${MERGE}:.github/workflows/push.yaml`, { content: PUSH, blobSha: fakeSha("blob-2") });

    expectStillUnread((await readMain(fake)).result);
  });

  it("with no workflow file found", async () => {
    const fake = manualRepo();
    fake.files.clear();

    expectStillUnread((await readMain(fake)).result);
  });

  it.each(["listFiles", "getFile", "refActivity", "commitStatuses"] as const)("with a %s read that fails", async (read) => {
    const fake = manualRepo();
    const failing = async (): Promise<never> => Promise.reject(new Error("HTTP 403"));

    expectStillUnread((await readMain(fake, { ...githubPort(fake.wire), [read]: failing })).result);
  });

  it("with a check run of any app on an earlier main commit", async () => {
    const fake = manualRepo();
    fake.setRuns(OLDEST, [successRun("scan", 1, undefined, "success", 999)]);

    expectStillUnread((await readMain(fake)).result);
  });

  it("with the configured status on an earlier main commit, so this one is only late", async () => {
    const fake = manualRepo();
    fake.rules = { contexts: [GATE], strict: false };
    fake.statuses.set(BEFORE, [status("success")]);

    const { result, waited } = await readMain(fake, withStatusChecks(githubPort(fake.wire), configured));

    expectStillUnread(result);
    expect(waited).toBe(4 * SH_MAIN_CI_TIMEOUT_MS);
  });

  it("with an unrelated status on the merge itself", async () => {
    const fake = manualRepo();
    fake.statuses.set(MERGE, [status("pending", "outside-ci")]);

    expectStillUnread((await readMain(fake)).result);
  });

  it("with a report on the main tip before a rebase merge longer than the history read", async () => {
    const fake = manualRepo();
    const rebased = Array.from({ length: 12 }, (_, at) => fakeSha(`rebased-${at}`));
    [MERGE, ...rebased].forEach((sha, at) => fake.commits.set(sha, { sha, parents: [rebased[at] ?? BEFORE], tree: fakeSha("tree") }));
    fake.statuses.set(BEFORE, [status("success", "outside-ci")]);

    expectStillUnread((await readMain(fake)).result);
  });

  it.each([
    ["no moves", []],
    ["only the branch's creation at the merge", movesThrough(CREATED, MERGE)],
    ["no move to the merge", movesThrough(CREATED, OLDEST, BEFORE)],
    ["a gap before the merge", [...movesThrough(BEFORE, MERGE), ...movesThrough(CREATED, OLDEST)]],
    ["too few earlier tips and no creation", movesThrough(OLDEST, BEFORE, MERGE)],
    ["a branch deleted and created again", movesThrough(CREATED, OLDEST, CREATED, BEFORE, MERGE)],
    ["a newest move that is not the current tip", movesThrough(CREATED, OLDEST, BEFORE, MERGE, TIP)],
  ])("with %s in the branch's activity", async (_name, moves) => {
    const fake = manualRepo();
    fake.refActivity.set("main", moves);

    expectStillUnread((await readMain(fake)).result);
  });

  it("with a report on a tip between the merge and the current one", async () => {
    const fake = manualRepo();
    advance(fake, TIP, NEWEST);
    fake.statuses.set(TIP, [status("success", "outside-ci")]);

    expectStillUnread((await readMain(fake)).result);
  });

  it("with a run in progress on the newer push it follows, and reads that run's red after main moves on", async () => {
    const fake = manualRepo();
    fake.rules = { contexts: [], strict: false };
    advance(fake, TIP);
    fake.setRuns(TIP, [{ ...successRun("manual", 1), status: "in_progress", conclusion: null }]);

    const { result, waited } = await readMain(fake, undefined, (clock) => {
      if (clock === 30 * 60_000) advance(fake, TIP, NEWEST);
      if (clock === 90 * 60_000) fake.setRuns(TIP, [successRun("manual", 1, undefined, "failure")]);
    });

    expect(result, result.detail).toMatchObject({ verdict: "red", readSha: TIP });
    expect(waited).toBeGreaterThan(SH_MAIN_CI_TIMEOUT_MS);
  });

  it("with a main-only context named by the checks policy", async () => {
    const fake = manualRepo();
    const policy = { version: 1, branches: { main: { contexts: ["validate"], mainContexts: ["shard"] } } };
    fake.files.set(`main:${POLICY}`, { content: JSON.stringify(policy), blobSha: fakeSha("blob-3") });

    expectStillUnread((await readMain(fake)).result);
  });

  it("with a push workflow that arrived on a newer main commit", async () => {
    const fake = manualRepo();
    advance(fake, TIP);
    fake.files.set(`${TIP}:${CI}`, { content: PUSH, blobSha: fakeSha("blob-4") });

    expectStillUnread((await readMain(fake)).result);
  });
});

describe("shepherd-pr after a merge that nothing on main reports on", () => {
  const hosts: FactoryHost[] = [];
  afterEach(() => hosts.splice(0).forEach((host) => host.close()));

  /** Lands PR 1 in a repo whose only workflow reads `workflow` at every ref; undefined makes the workflow list unreadable. */
  async function merged(workflow: string | undefined) {
    const fake = fakeGitHub();
    fake.addPr({ headSha: H1 });
    fake.onGetPr = (pr) => fake.setRuns(pr.headSha, [successRun("validate", 1), successRun("dag-check", 2)]);
    const base = githubPort(fake.wire);
    const port: GitHubPort = {
      ...base,
      listFiles: async () => (workflow === undefined ? Promise.reject(new Error("HTTP 403")) : [{ path: CI, blobSha: fakeSha("blob") }]),
      getFile: async (repo, path, ref) => (path === CI && workflow !== undefined ? { path, content: workflow, blobSha: fakeSha("blob") } : base.getFile(repo, path, ref)),
      refActivity: async (repo, branch) => movesThrough(CREATED, OLDEST, (await base.getHeadSha(repo, branch))!),
    };
    let clock = 0;
    const routes = factoryRoutesFor({ port, store: shepherdStoreRef(), freeze: freezeStoreRef(() => clock), now: () => clock, sleep: async (ms, signal) => (signal.throwIfAborted(), void (clock += ms)) });
    const host = openFactoryHost({ dbPath: ":memory:", workflows: [shepherdPrWorkflow()], routes, gatePollMs: 5 });
    hosts.push(host);
    const runId = host.runtime.start("shepherd-pr", { repo: REPO, pr: "1", policy: JSON.stringify(OWNER_GATE_POLICY) });
    await gateOpened(host, gateId(runId, "approve-merge"));
    host.runtime.signal(runId, "approve-merge", { decision: "merge", headSha: H1 }, OWNER);
    return { host, runId };
  }

  it("settles a manual-only repo with no notice or late watch, recording that main was not checked, and touches no freeze or deploy", async () => {
    const { host, runId } = await merged(MANUAL);

    await host.runtime.wait(runId);

    const steps = Object.values(host.runtime.status(runId)!.stepResults);
    expect(steps.find((step) => step.stepId === "sh-main-ci")?.data).toMatchObject({ result: { verdict: "none", unreported: true, detail: expect.stringContaining("nothing reports on main") } });
    const ids = steps.map((step) => step.stepId);
    expect(ids).toContain("sh-cleanup");
    expect(ids.filter((id) => ["sh-main-notice", "sh-main-ci-late", "main-ci-timeout", "main-red", "sh-unfreeze", "sh-freeze", "sh-redeploy"].includes(id))).toEqual([]);
    expect(host.gates.listPending()).toEqual([]);
  });

  it.each([["a push workflow whose main run is missing", PUSH], ["an unreadable workflow list", undefined]])("still tells the seat and watches main late for %s", async (_name, workflow) => {
    const { host, runId } = await merged(workflow);

    await host.runtime.wait(runId);

    const ids = Object.values(host.runtime.status(runId)!.stepResults).map((step) => step.stepId);
    expect(ids).toEqual(expect.arrayContaining(["sh-main-notice", "sh-main-ci-late", "sh-cleanup"]));
  });
});
