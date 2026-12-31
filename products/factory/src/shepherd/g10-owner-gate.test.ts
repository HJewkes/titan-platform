import { fakeSha } from "@titan-design/github";
import { partialFake } from "@titan-design/test-kit";
import type { WorkflowContext } from "@titan-design/workflow";
import { describe, expect, it, vi } from "vitest";
import { askOwnerOnWidened } from "./g10-owner-gate.js";

const HEAD = fakeSha("widened-head");
const REVIEWED = fakeSha("widened-reviewed");
const HOLD = "g10-adversary: policy touch";
const REFUSED = { released: false, head: HEAD, refused: "authority-widened", holdReason: HOLD, reviewedHead: REVIEWED, finding: "The deploy path can keep a build it would have rolled back." };

/** A live run whose owner answers merge, and whose steps answer `released` at `liveHead`. */
function askedRun(liveHead = HEAD) {
  const assisted = vi.fn<WorkflowContext["assisted"]>(async (stepId) => ({ stepId, iteration: 0, agentId: null, signal: null, completedAt: "", data: { decision: "merge", headSha: HEAD } }));
  const dispatch = vi.fn(async (stepId: string) => ({ stepId, iteration: 0, agentId: null, signal: null, completedAt: "", data: { result: { offered: false, released: true, head: liveHead, gating: null } } }));
  const ctx = Object.assign(partialFake<WorkflowContext>({ runId: "run-1", historyNext: () => undefined, assisted }), { dispatch });
  const order = { reserved: true };
  return { assisted, dispatch, run: { ctx, target: { repo: "octo/demo" as const, pr: 1 }, reviews: new Map(), state: { waits: 0 }, orderSteps: 0, ...order } };
}

describe("the owner's gate on a widened verdict", () => {
  it("carries the adversary's finding and the reviewed head, and pins the answer to the owner", async () => {
    const { assisted, run } = askedRun();

    await askOwnerOnWidened(run, REFUSED);

    const [stepId, prompt, options] = assisted.mock.calls[0]!;
    expect(stepId).toBe("approve-merge");
    expect(prompt).toContain(REFUSED.finding);
    expect(prompt).toContain(`said MERGE at ${REVIEWED}`);
    expect(options?.rule?.resolvers).toEqual(["owner-terminal", "owner-remote"]);
  });

  it("gives up the run's merge-order reservation before it asks", async () => {
    const { assisted, dispatch, run } = askedRun();

    await askOwnerOnWidened(run, REFUSED);

    expect(dispatch.mock.calls[0]![0]).toBe("sh-order-unreserve:0");
    expect(dispatch.mock.invocationCallOrder[0]).toBeLessThan(assisted.mock.invocationCallOrder[0]!);
  });

  it("starts a new round after the release when the head moved while the gate waited", async () => {
    await expect(askOwnerOnWidened(askedRun(REVIEWED).run, REFUSED)).rejects.toThrow("left land for the next round");
  });

  it.each([
    ["the release went through", { released: true, head: HEAD }],
    ["another thing keeps the hold", { released: false, head: HEAD, refused: "checks-not-green" }],
    ["the refusal was recorded before refusals had reasons", { released: false, head: HEAD }],
    ["no release was asked", undefined],
  ])("asks nothing when %s", async (_case, result) => {
    const { assisted, dispatch, run } = askedRun();

    await askOwnerOnWidened(run, result);

    expect(assisted).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
