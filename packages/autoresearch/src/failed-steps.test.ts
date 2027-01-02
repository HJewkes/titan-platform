import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkflowRun } from "@titan-design/workflow";
import { afterEach, describe, expect, it } from "vitest";
import type { ArPorts } from "./ports.js";
import { arRunView } from "./read-model.js";
import { ideaId } from "./schemas.js";
import { FIXTURE_POLICY, fakeArPorts, fixtureRepo, proposal, removeFixture, scriptedPlanner, type FakeArPorts, type FixtureRepo, type Policy } from "./test-support/fake-ports.js";
import { openTestHost, type TestHost } from "./test-support/host.js";
import { latch, stopOutcomes } from "./test-support/runs.js";
import { AUTORESEARCH_WORKFLOW } from "./workflow.js";

const CC = "cc_total_delta_pct";
const POLICY: Policy = { ...FIXTURE_POLICY, mechanisms: { better: { metrics: { [CC]: -3 } }, "better-2": { metrics: { [CC]: -3 } } } };
const IDEA = ideaId(proposal("better"));
const ERROR = "[step-fixture] the port threw";
const boom = () => Promise.reject(new Error(ERROR));

const hosts: TestHost[] = [];
const repos: FixtureRepo[] = [];
const dirs: string[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.close());
  repos.splice(0).forEach(removeFixture);
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

type Break = (ports: FakeArPorts) => Partial<ArPorts>;

function openHost(ports: FakeArPorts, dbPath: string): TestHost {
  const host = openTestHost(ports, dbPath);
  hosts.push(host);
  return host;
}

const start = (host: TestHost, repo: FixtureRepo, rounds: number) =>
  host.runtime.start(AUTORESEARCH_WORKFLOW, { pin: repo.pin, config: JSON.stringify({ lanes: 1, rounds, minPool: 0 }) });

async function brokenWorld(broken: Break, mechanisms: string[], beforePlan?: (round: number) => Promise<void>) {
  const repo = await fixtureRepo(POLICY);
  repos.push(repo);
  const ports = fakeArPorts(repo, POLICY, { planner: scriptedPlanner(mechanisms), beforePlan });
  return { repo, ports: Object.assign(ports, broken(ports)) };
}

async function runToEnd(broken: Break, mechanisms = ["better"]): Promise<WorkflowRun> {
  const { repo, ports } = await brokenWorld(broken, mechanisms);
  const host = openHost(ports, ":memory:");
  return host.runtime.wait(start(host, repo, 1));
}

/** Round 1 fails its step, the host dies while round 2 plans, and a second host drives the run from its record. */
async function restartedInRound2(broken: Break): Promise<WorkflowRun> {
  const held = latch();
  let killed = false;
  const { repo, ports } = await brokenWorld(broken, ["better"], async (round) => {
    if (killed || round !== 2) return;
    killed = true;
    held.open();
    await new Promise(() => undefined);
  });
  const dir = mkdtempSync(join(tmpdir(), "ar-failed-step-"));
  dirs.push(dir);
  const first = openHost(ports, join(dir, "runs.db"));
  const runId = start(first, repo, 2);
  await held.opened;
  first.close();
  const second = openHost(ports, join(dir, "runs.db"));
  await second.adopt();
  return second.runtime.wait(runId);
}

const SCOPE = `1/${IDEA}`;
/** An eval that fails for the idea's ladder but not for the run's baseline. */
const failingIdeaEval: Break = (ports) => {
  const evalCase = ports.evalCase.bind(ports);
  return { evalCase: (input, signal) => (input.key.includes(IDEA) ? boom() : evalCase(input, signal)) };
};

describe("a ladder step that fails live", () => {
  it.each<[string, string, Break]>([
    ["ar-alloc", `ar-alloc:${SCOPE}`, () => ({ allocTree: boom })],
    ["ar-load-wait", `ar-load-wait:${SCOPE}`, () => ({ loadWait: boom })],
    ["ar-implement", `ar-implement:${SCOPE}`, () => ({ implement: boom })],
    ["ar-l0", `ar-l0:${SCOPE}`, () => ({ staticCheck: boom })],
    ["ar-l1", `ar-l1:${SCOPE}`, () => ({ micro: boom })],
    ["ar-eval", `ar-eval:${SCOPE}:r1`, failingIdeaEval],
  ])("records a failed %s with its error, and a restarted host replays past it", async (_, stepId, broken) => {
    const run = await restartedInRound2(broken);

    expect(run).toMatchObject({ status: "completed", error: null });
    expect(run.stepResults[`${stepId}:0`]).toMatchObject({ failure: { error: ERROR, retryable: false } });
    expect(stopOutcomes(run).get(IDEA)).toMatchObject({ verdict: "stopped", reason: `error:${stepId}`, error: ERROR });
  });

  it("records an answer that fails its schema, and a restarted host replays past it", async () => {
    const run = await restartedInRound2(() => ({ micro: () => Promise.resolve(JSON.parse('{"rung":7}')) }));

    expect(run).toMatchObject({ status: "completed", error: null });
    expect(run.stepResults[`ar-l1:${SCOPE}:0`]?.failure?.error).toContain("output schema");
  });

  it("shows in the read model as an idea that stopped, with no answer for the failed step", async () => {
    const run = await runToEnd(failingIdeaEval);

    const ladder = arRunView(run)!.rounds[0]!.ladders[0]!;

    expect(ladder).toMatchObject({ evals: [], outcome: { verdict: "stopped", reason: `error:ar-eval:${SCOPE}:r1` } });
  });
});

describe("a step whose failure ends the run", () => {
  it.each<[string, string, Break, string[]]>([
    ["ar-pin", "ar-pin", () => ({ pin: boom }), ["better"]],
    ["ar-inbox", "ar-inbox:1", () => ({ ownerIdeas: boom }), ["better"]],
    ["ar-plan", "ar-plan:1", () => ({ plan: boom }), ["better"]],
    ["ar-ratchet", "ar-ratchet:1", () => ({ ratchet: boom }), ["better"]],
    ["ar-integrate", "ar-integrate:1/", () => ({ integrate: boom }), ["better", "better-2"]],
    ["ar-archive", "ar-archive:1", () => ({ archive: boom }), ["better"]],
    ["ar-registry", "ar-registry:p1", () => ({ registry: boom }), ["better"]],
  ])("is recorded on %s with its error", async (_, stepId, broken, mechanisms) => {
    const run = await runToEnd(broken, mechanisms);

    expect(run.status).toBe("failed");
    const failed = Object.values(run.stepResults).filter((result) => result.failure);
    expect(failed).toEqual([expect.objectContaining({ stepId: expect.stringContaining(stepId), failure: { error: ERROR, retryable: false } })]);
  });
});
