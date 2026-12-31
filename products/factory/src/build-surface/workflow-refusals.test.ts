import { afterEach, describe, expect, it, vi } from "vitest";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { DEMO_REPO, demoSpec, fakeBuild, shaOf, stubbedRoutes, type FakeBuild } from "../test-support/build-surface.js";
import { gateId, gateOpened } from "../test-support/land.js";
import { OWNER } from "../test-support/resolver.js";
import { BUILD_SURFACE_WORKFLOW } from "./manifest.js";
import { buildSurfaceAgentRoutes } from "./routes.js";
import { buildSurfaceWorkflow } from "./workflow.js";

const hosts: FactoryHost[] = [];
afterEach(() => hosts.splice(0).forEach((host) => host.close()));

const BRANCH = "build-surface/shell";
const oneSlice = (overrides: Record<string, unknown> = {}) => demoSpec({ preview: undefined, deploy: undefined, slices: [{ id: "shell", title: "Shell", brief: "b" }], ...overrides });
const reportAt = (head: string) => ({ agent: "bs-demo-repo-shell", agentId: "a", sessionId: "s", report: { head, targetsCovered: [], newPrimitivesRequested: [], deviations: [], ideas: [] }, usage: { costUsd: 0 } });
const gatedHead = (brief: string) => /at exactly head ([0-9a-f]{40})/.exec(brief)![1]!;
const fixStepsOf = (host: FactoryHost, runId: string) => Object.keys(host.runtime.status(runId)!.stepResults).filter((step) => step.startsWith("bs-fix"));

/** The real implement, fix and review routes over whatever implementer the test put on the ports. */
function realAgents(fake: FakeBuild) {
  const real = buildSurfaceAgentRoutes(fake.ports).filter((route) => route.match !== "bs-extract");
  const routes = stubbedRoutes(fake).filter((route) => !real.some(({ match }) => match === route.match)).concat(real);
  const host = openFactoryHost({ dbPath: ":memory:", workflows: [buildSurfaceWorkflow()], routes, gatePollMs: 5 });
  hosts.push(host);
  return { host, runId: host.runtime.start(BUILD_SURFACE_WORKFLOW, { repo: DEMO_REPO, spec: "docs/BUILD-SPEC.md" }) };
}

/** A reviewer that answers every ask with `answer`, over an implementer whose turns each push the next head. */
function reviewedBy(answer: (head: string) => object) {
  const fake = fakeBuild({ spec: oneSlice() });
  const briefs: string[] = [];
  let pushes = 0;
  const push = async () => (fake.branches.set(BRANCH, shaOf(++pushes)), reportAt(shaOf(pushes)));
  fake.ports.implementer = {
    start: async ({ role, brief }) => (role === "reviewer" ? (briefs.push(brief), { agent: "reviewer", agentId: "r", sessionId: "s2", report: answer(gatedHead(brief)), usage: { costUsd: 0 } }) : push()),
    resume: push,
  };
  return { ...realAgents(fake), briefs };
}

/** Also returns on a final-walk gate, so a review wrongly accepted fails an assertion: fix-proof does not count a timeout as a kill. */
async function failedOrWalking(host: FactoryHost, runId: string) {
  await vi.waitFor(() => expect(host.runtime.status(runId)!.status === "failed" || host.gates.get(gateId(runId, "final-walk"))?.status === "pending").toBe(true));
  return host.runtime.status(runId)!;
}

describe("what build-surface refuses before the repo's own validator", () => {
  it("sends a report whose head is not the branch's remote head back for a fix, naming both heads", async () => {
    const fake = fakeBuild({ spec: oneSlice({ reviewer: undefined }) });
    const fixes: string[] = [];
    fake.ports.implementer = {
      start: async () => (fake.branches.set(BRANCH, shaOf(2)), reportAt(shaOf(1))),
      resume: async (_name, message) => (fixes.push(message), reportAt(shaOf(2))),
    };
    const { host, runId } = realAgents(fake);
    await gateOpened(host, gateId(runId, "final-walk"));
    host.runtime.signal(runId, "final-walk", { decision: "accept", headSha: shaOf(9001) }, OWNER);

    const run = await host.runtime.wait(runId);

    expect(run.status).toBe("completed");
    expect(fixes).toHaveLength(1);
    expect(fixes[0]).toContain(`head ${shaOf(1)} is not the head of ${BRANCH} on the remote (${shaOf(2)})`);
    expect(fixStepsOf(host, runId)).toEqual(["bs-fix:shell:0r:0"]);
  });

  it("asks again for a review of another head, and stops the slice on the second one", async () => {
    const { host, runId, briefs } = reviewedBy(() => ({ head: shaOf(99), verdict: "PASS", rows: [{ rubric: 1, result: "pass" }] }));

    const run = await failedOrWalking(host, runId);

    const rejection = `reviewed head ${shaOf(99)}, not the gated head ${shaOf(1)}`;
    expect(run.error).toContain(`the review was rejected twice: ${rejection}`);
    expect(briefs).toHaveLength(2);
    expect(briefs[1]).toContain(rejection);
  });

  it("refuses a BLOCK with no fail row naming a file, and starts no fix round on it", async () => {
    const { host, runId, briefs } = reviewedBy((head) => ({ head, verdict: "BLOCK", rows: [{ rubric: 1, result: "fail" }, { rubric: 2, result: "pass", file: "src/shell/app.ts" }] }));

    const run = await failedOrWalking(host, runId);

    expect(run.error).toContain("the review was rejected twice: a BLOCK with no fail row naming a file");
    expect(briefs).toHaveLength(2);
    expect(fixStepsOf(host, runId)).toEqual([]);
  });
});
