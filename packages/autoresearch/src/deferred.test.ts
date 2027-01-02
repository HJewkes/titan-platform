import { afterEach, describe, expect, it } from "vitest";
import { ideaId, type Target } from "./schemas.js";
import { FIXTURE_POLICY, FIXTURE_TARGET, fakeArPorts, fixtureRepo, proposal, removeFixture, scriptedPlanner, type FakeOptions, type FixtureRepo, type Policy } from "./test-support/fake-ports.js";
import { openTestHost, type TestHost } from "./test-support/host.js";
import { AUTORESEARCH_WORKFLOW } from "./workflow.js";

const POLICY: Policy = { ...FIXTURE_POLICY, mechanisms: { better: { metrics: { cc_total_delta_pct: -3 } } } };
const IDEA = ideaId(proposal("better"));
const REFUSAL = "agent-chat refused the spawn: machine guard: CPU is predicted to pass its limit";
const REASON = "retry-later:machine_predicted_cpu";

const hosts: TestHost[] = [];
const repos: FixtureRepo[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.close());
  repos.splice(0).forEach(removeFixture);
});

/** The first implementer spawn is refused for now; every later one is admitted. */
async function refusedOnce(stop: Target["phases"][number]["stop"], rounds: number, planner: FakeOptions["planner"] = scriptedPlanner(["better"])) {
  const repo = await fixtureRepo(POLICY);
  repos.push(repo);
  const target = { ...FIXTURE_TARGET, phases: FIXTURE_TARGET.phases.map((phase) => ({ ...phase, stop })) };
  const beforeImplement = async (_idea: unknown, call: number) => {
    if (call === 1) throw Object.assign(new Error(REFUSAL), { errorClass: REASON });
  };
  const ports = fakeArPorts(repo, POLICY, { planner, target, beforeImplement });
  const host = openTestHost(ports);
  hosts.push(host);
  const run = await host.runtime.wait(host.runtime.start(AUTORESEARCH_WORKFLOW, { pin: repo.pin, config: JSON.stringify({ lanes: 1, rounds, minPool: 0 }) }));
  const outputOf = (key: string): unknown => JSON.parse(run.stepResults[key]?.output ?? "null");
  return { run, ports, outputOf };
}

describe("an idea whose implementer spawn was refused for now", () => {
  it("records the refusal's code and text, goes back in the queue and is built the next round", async () => {
    const { run, ports, outputOf } = await refusedOnce({ ideasEvaluated: 16, roundsWithoutGain: 3 }, 2);

    expect(run.status).toBe("completed");
    expect(outputOf(`ar-stop:1/${IDEA}`)).toMatchObject({ verdict: "stopped", reason: REASON, error: REFUSAL });
    expect(outputOf("ar-queue:2")).toMatchObject({ queue: [{ id: IDEA, source: "requeue", round: 2 }] });
    expect(outputOf(`ar-stop:2/${IDEA}`)).toMatchObject({ verdict: "kept" });
    expect(ports.calls.registry[0]!.row.ideasByRung).toEqual({ L3: 1 });
  });

  it("is still built when the planner proposes it again unchanged and that copy is refused as a duplicate", async () => {
    const again = () => ({ add: [proposal("better", { bold: true })], exempt: { bold: "test", followup: "test" } });
    const { ports, outputOf } = await refusedOnce({ ideasEvaluated: 16, roundsWithoutGain: 3 }, 2, again);

    expect(outputOf("ar-queue:2")).toMatchObject({ queue: [{ id: IDEA, source: "requeue" }], rejected: [{ code: expect.stringContaining("duplicate") }] });
    expect(ports.calls.implement).toEqual([IDEA, IDEA]);
    expect(outputOf(`ar-stop:2/${IDEA}`)).toMatchObject({ verdict: "kept" });
  });

  it("is no evidence about its cell in the next round's digest", async () => {
    const { ports } = await refusedOnce({ ideasEvaluated: 16, roundsWithoutGain: 3 }, 2);

    expect(ports.calls.plans.find((plan) => plan.round === 2)!.digest).toMatchObject({ evidence: [], cells: [] });
  });

  it("does not count toward the ideas-evaluated stop", async () => {
    const { outputOf } = await refusedOnce({ ideasEvaluated: 1, roundsWithoutGain: 3 }, 3);

    expect(outputOf(`ar-stop:2/${IDEA}`)).toMatchObject({ verdict: "kept" });
    expect(outputOf("ar-end")).toEqual({ stopReason: "ideas-evaluated" });
  });

  it("does not count its round toward the rounds-without-gain stop when nothing else was tried", async () => {
    const { outputOf } = await refusedOnce({ ideasEvaluated: 16, roundsWithoutGain: 1 }, 2);

    expect(outputOf(`ar-stop:2/${IDEA}`)).toMatchObject({ verdict: "kept" });
    expect(outputOf("ar-end")).toEqual({ stopReason: "rounds-exhausted" });
  });
});
