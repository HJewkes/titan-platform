import { fakeGitHub, fakeSha, githubPort, successRun, type CheckRun, type CommitStatus } from "@titan-design/github";
import { describe, expect, it } from "vitest";
import { landRoutes } from "../workflows/land.js";
import { prSnapshot } from "../workflows/pr-snapshot.js";
import { configuredStatusContexts, withStatusChecks } from "./status-checks.js";

const REPO = "Octo/private-repo";
const HEAD = fakeSha("actions-head");
const JOBS = ["build", "lint", "test"];
const TIMEOUT_MS = 45 * 60_000;

const green = JOBS.map((name, index) => successRun(name, index + 1));
const withRun = (name: string, change: Partial<CheckRun>): CheckRun[] => green.map((run) => (run.name === name ? { ...run, ...change } : run));
const status = (context: string, state: string): CommitStatus => ({ context, state, targetUrl: null, description: null, createdAt: null, updatedAt: null });

/** A free-plan repo whose config lists its Actions jobs as contexts, registered in another case than the config key. */
async function ciWait(runs: CheckRun[], statuses: CommitStatus[] = []) {
  const fake = fakeGitHub({ repo: REPO });
  fake.addPr({ headSha: HEAD, mergeableState: "clean", behind: false });
  fake.setRuns(HEAD, runs);
  fake.statuses.set(HEAD, statuses);
  fake.wire.getBranchRules = async () => ({ contexts: [], strict: false, planRefused: true });
  const port = withStatusChecks(githubPort(fake.wire), configuredStatusContexts(() => ({ [REPO]: { statusContexts: JOBS } })), () => {});
  const clock = { now: 0 };
  const now = () => clock.now;
  const sleep = async (ms: number) => void (clock.now += ms);
  const route = landRoutes({ port, snapshot: prSnapshot(port, { now }), now, sleep, pollMs: 30_000, ciTimeoutMs: TIMEOUT_MS }).find((candidate) => candidate.match === "ci-wait")!;
  const prompt = JSON.stringify({ repo: REPO.toLowerCase(), pr: 1, contexts: JOBS, strict: false });
  const out = (await route.runner.run({ runId: "r", workflowName: "w", stepId: "ci-wait", iteration: 0, prompt, signal: new AbortController().signal, attempt: 1, requestKey: "k" })) as { output?: string; error?: string };
  return { result: out.output ? JSON.parse(out.output).result : undefined, error: out.error, waitedMs: clock.now };
}

describe("ci-wait when statusContexts names Actions jobs", () => {
  it("ci-wait passes a head whose required checks all completed green", async () => {
    const { result, error, waitedMs } = await ciWait(green);

    expect(error).toBeUndefined();
    expect(result).toMatchObject({ verdict: "green", headSha: HEAD });
    expect(waitedMs).toBe(0);
  });

  it("still waits on a job that is running", async () => {
    const { error } = await ciWait(withRun("test", { status: "in_progress", conclusion: null }));

    expect(error).toMatch(/CI backlog.*waiting on test$/);
  });

  it("still waits on a job that has not reported", async () => {
    const { error } = await ciWait(green.filter((run) => run.name !== "test"));

    expect(error).toMatch(/CI backlog.*waiting on test$/);
  });

  it("does not take another app's run of the same name for the job", async () => {
    const { error } = await ciWait(withRun("test", { appId: 1 }));

    expect(error).toMatch(/CI backlog.*waiting on test$/);
  });

  it("still reads a failed status red beside a green job of the same name", async () => {
    const { result } = await ciWait(green, [status("test", "failure")]);

    expect(result).toMatchObject({ verdict: "red", failing: [{ name: "test", conclusion: "failure" }] });
  });
});
