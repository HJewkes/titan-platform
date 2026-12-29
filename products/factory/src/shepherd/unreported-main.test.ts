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
const GATE = "local-gate";
const CI = ".github/workflows/ci.yml";
const POLICY = ".github/required-checks.json";
const MANUAL = "on: workflow_dispatch\njobs: {}\n";
const PUSH = "on:\n  push:\n    branches: [main]\njobs: {}\n";

const status = (state: string, context = GATE): CommitStatus => ({ context, state, targetUrl: null, description: null, createdAt: null, updatedAt: null });
const configured = configuredStatusContexts(() => ({ [REPO]: { statusContexts: [GATE] } }));

/** A merge into main with two commits before it, whose only workflow starts by hand. */
function manualRepo(workflow = MANUAL): FakeGitHub {
  const fake = fakeGitHub();
  fake.addPr({ headSha: fakeSha("head"), baseRef: "main" });
  fake.refs.set("main", MERGE);
  fake.commits.set(MERGE, { sha: MERGE, parents: [BEFORE], tree: fakeSha("tree-1") });
  fake.commits.set(BEFORE, { sha: BEFORE, parents: [OLDEST], tree: fakeSha("tree-2") });
  fake.files.set(`${MERGE}:${CI}`, { content: workflow, blobSha: fakeSha("blob") });
  return fake;
}

async function readMain(fake: FakeGitHub, port: GitHubPort = githubPort(fake.wire)): Promise<{ result: MainCi; waited: number }> {
  let clock = 0;
  const timing = { now: () => clock, sleep: async (ms: number) => void (clock += ms), pollMs: 10 * 60_000, timeoutMs: SH_MAIN_CI_TIMEOUT_MS };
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
});

describe("readMainCi keeps waiting for the owner when silence is not proven", () => {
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

  it.each(["listFiles", "getFile", "getCommit", "commitStatuses"] as const)("with a %s read that fails", async (read) => {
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

  it("with no earlier commit to judge by", async () => {
    const fake = manualRepo();
    fake.commits.clear();

    expectStillUnread((await readMain(fake)).result);
  });

  it("with a main-only context named by the checks policy", async () => {
    const fake = manualRepo();
    const policy = { version: 1, branches: { main: { contexts: ["validate"], mainContexts: ["shard"] } } };
    fake.files.set(`main:${POLICY}`, { content: JSON.stringify(policy), blobSha: fakeSha("blob-3") });

    expectStillUnread((await readMain(fake)).result);
  });

  it("with a push workflow that arrived on a newer main commit", async () => {
    const fake = manualRepo();
    fake.refs.set("main", TIP);
    fake.compares.set(`${MERGE}...${TIP}`, { mergeBaseSha: MERGE, files: [] });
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
      getCommit: async (_repo, sha) => ({ sha, parents: sha === OLDEST ? [] : [OLDEST], tree: fakeSha("tree") }),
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

  it("settles a manual-only repo with no gate, recording that main was not checked, and touches no freeze or deploy", async () => {
    const { host, runId } = await merged(MANUAL);

    await host.runtime.wait(runId);

    const steps = Object.values(host.runtime.status(runId)!.stepResults);
    expect(steps.find((step) => step.stepId === "sh-main-ci")?.data).toMatchObject({ result: { verdict: "none", unreported: true, detail: expect.stringContaining("nothing reports on main") } });
    const ids = steps.map((step) => step.stepId);
    expect(ids).toContain("sh-cleanup");
    expect(ids.filter((id) => ["main-ci-timeout", "main-red", "sh-unfreeze", "sh-freeze", "sh-redeploy"].includes(id))).toEqual([]);
    expect(host.gates.listPending()).toEqual([]);
  });

  it.each([["a push workflow whose main run is missing", PUSH], ["an unreadable workflow list", undefined]])("still asks the owner for %s", async (_name, workflow) => {
    const { host, runId } = await merged(workflow);

    await gateOpened(host, gateId(runId, "main-ci-timeout"));

    expect(host.gates.get(gateId(runId, "main-ci-timeout"))?.status).toBe("pending");
  });
});
