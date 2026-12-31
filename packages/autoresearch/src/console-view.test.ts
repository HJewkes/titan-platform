import { afterEach, describe, expect, it } from "vitest";
import { ArRunViewSchema } from "./reader-schemas.js";
import { ideaId, type Outcome } from "./schemas.js";
import { FIXTURE_POLICY, fakeArPorts, fixtureRepo, proposal, removeFixture, scriptedPlanner, type FixtureRepo } from "./test-support/fake-ports.js";
import { openTestHost, type TestHost } from "./test-support/host.js";
import { stopOutcomes } from "./test-support/runs.js";
import { AUTORESEARCH_WORKFLOW } from "./workflow.js";

const ladderFragment = ArRunViewSchema.shape.rounds.element.shape.ladders.element.pick({ implementer: true, l0: true, micro: true, outcome: true });

/** What a read model builds from one recorded `ar-stop` outcome. */
const fragmentOf = (recorded: Outcome) => ({
  implementer: recorded.implementer ?? null,
  l0: recorded.l0 ?? null,
  micro: recorded.micro ? { predictedDirectionMet: recorded.micro.predicted_direction_met } : null,
  outcome: recorded,
});

const hosts: TestHost[] = [];
const repos: FixtureRepo[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.close());
  repos.splice(0).forEach(removeFixture);
});

describe("the console's ladder view from a recorded outcome", () => {
  it("fills the noise, implementer, L0 and micro fields the console reads", async () => {
    const policy = { ...FIXTURE_POLICY, mechanisms: { better: { metrics: { cc_total_delta_pct: -3 } } } };
    const repo = await fixtureRepo(policy);
    repos.push(repo);
    const host = openTestHost(fakeArPorts(repo, policy, { planner: scriptedPlanner(["better"]) }));
    hosts.push(host);
    const run = await host.runtime.wait(host.runtime.start(AUTORESEARCH_WORKFLOW, { pin: repo.pin, config: JSON.stringify({ lanes: 1, rounds: 1, minPool: 0 }) }));
    const recorded = stopOutcomes(run).get(ideaId(proposal("better")))!;

    const view = ladderFragment.parse(fragmentOf(recorded));

    expect(view.outcome!.against).toEqual(recorded.against);
    expect(view.outcome!.against).toMatchObject({ pairs: 3, locked: false });
    expect(view.implementer).toEqual(recorded.implementer);
    expect(view.l0).toEqual(recorded.l0);
    expect(view.l0!.ok).toBe(true);
    expect(view.micro).toEqual({ predictedDirectionMet: true });
  });
});
