import { fakeSha } from "@titan-design/github";
import type { WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import { defineWorkflow } from "../definition.js";
import type { FactoryHost } from "../host.js";
import { SHEPHERD_WORKFLOW } from "../shepherd/services.js";
import { FreezeResult } from "../shepherd/main-red.js";
import { OWNER_GATE_POLICY } from "../shepherd/policy.js";
import { POST_MERGE_STEPS } from "../shepherd/post-merge.js";
import { askFrozen, type FrozenGate } from "../shepherd/recorded-main-gates.js";
import type { ShepherdStoreRef } from "../shepherd/store.js";
import { step } from "../workflows/land.js";
import { REPO, gateId, gateOpened } from "./land.js";

/** The merge the recorded gate asks about. */
export const GATED_MERGE = fakeSha("recorded-gate-merge");

/** A run as an earlier build left it: PR 1's red froze the repo, and the run waits on `gate`, then cleans up. */
export const recordedGateWorkflow = (gate: FrozenGate) =>
  defineWorkflow({
    name: SHEPHERD_WORKFLOW,
    steps: POST_MERGE_STEPS,
    run: async (ctx: WorkflowContext) => {
      const red = { repo: REPO, pr: 1, mergeSha: GATED_MERGE, runId: ctx.runId };
      const { episode } = await step(ctx, "sh-freeze", red, FreezeResult);
      await askFrozen(ctx, gate, { ...red, episode }, `Main CI on ${REPO} at merge ${GATED_MERGE} (PR #1) is red. Stay frozen, or unfreeze?`);
      await step(ctx, "sh-cleanup", { repo: REPO, pr: 1, runId: ctx.runId }, z.looseObject({}));
    },
  });

/** Starts that run for a host opened with `recordedGateWorkflow(gate)`, and returns once the gate is open. */
export async function waitingOnRecordedGate({ host, store }: { host: FactoryHost; store: ShepherdStoreRef }, gate: FrozenGate): Promise<string> {
  const runId = host.runtime.start(SHEPHERD_WORKFLOW, { repo: REPO, pr: "1", policy: JSON.stringify(OWNER_GATE_POLICY) });
  store.get().register({ repo: REPO, pr: 1, runId, task: "demo/TP-1", implementer: "impl-a", policy: OWNER_GATE_POLICY });
  await gateOpened(host, gateId(runId, gate));
  return runId;
}
