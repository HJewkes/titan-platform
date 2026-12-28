import { describe, expect, it, vi } from "vitest";
import { MERGE_EVIDENCE_STEP } from "./merge-facts.js";
import type { PlanApproval } from "./plan-approval.js";
import { AUTO, HEAD, PR, REPO, byConsole, gatedAt, merged, modified, plannedRun, type Row } from "./plan-approval.scene.test-helpers.js";
import type { EffectivePolicy } from "./policy-schema.js";
import { visualFeedbackWeek } from "./visual-feedback-week.js";
import { isoWeek } from "./visual-week.js";

/**
 * TP-5411 S8c over a real shepherd-pr run: under `shepherd.visualGate: async` a reviewed, green visual PR merges with no
 * owner, unless the owner approved its task with visual sign-off, which keeps the visual-path gate for every PR of it.
 * TP-5478 runs the same path for a design-system seat, then reads the merged run back into its week's feedback sheet.
 */
const VISUAL_FILE = "src/ui/button.tsx";

const taskApproval = (visualSignoff: boolean): PlanApproval => ({
  gate: "task",
  scope: { doneWhen: "The button renders in both themes.", reason: "new-direction", visualSignoff },
  round: "validate-demo-tp-1-r1",
});

const asyncVisualRow = (visualSignoff: boolean): Row => ({
  files: modified(VISUAL_FILE),
  policy: { ...AUTO, visualPaths: ["src/ui/**"] },
  reviewerLines: "",
  approve: byConsole(taskApproval(visualSignoff)),
  visualGate: "async",
});

const noSeed = (): void => undefined;

/** A design-system seat: visual globs plus a baseline check, which the scene's green CI never ran. */
const DESIGN_POLICY: EffectivePolicy = { ...AUTO, visualPaths: ["src/ui/**"], visualBaselines: { check: "visual", paths: ["baselines/**"] } };

const designRun = (visualGate?: Row["visualGate"]) =>
  plannedRun({ files: modified(VISUAL_FILE), policy: DESIGN_POLICY, reviewerLines: "", approve: noSeed, ...(visualGate && { visualGate }) }, noSeed);

const runOf = ({ host, runId }: ReturnType<typeof plannedRun>) => {
  const run = host.runtime.status(runId);
  if (!run) throw new Error(`no run ${runId}`);
  return run;
};

const evidenceOf = (run: ReturnType<typeof plannedRun>): unknown => runOf(run).stepResults[`${MERGE_EVIDENCE_STEP}:${HEAD}:0`]?.data;

describe("a visual PR under shepherd.visualGate async", () => {
  it("a visual PR of a visual-signoff task raises approve-merge on visual-path under async", async () => {
    await gatedAt(plannedRun(asyncVisualRow(true), noSeed), "visual-path");
  });

  it("a visual PR of a task approved without visual sign-off merges under async", async () => {
    await merged(plannedRun(asyncVisualRow(false), noSeed));
  });

  it("a titan-design visual-path PR under visualGate async with MERGE at head and green CI merges with no approve-merge gate and records visualChanged", async () => {
    const run = designRun("async");

    await merged(run);

    expect(evidenceOf(run)).toMatchObject({ result: { record: { visualChanged: [VISUAL_FILE], visualGate: "async", decision: { outcome: "allow" } } } });
  });

  it("absent visualGate still gates visual-path to the owner", async () => {
    await gatedAt(designRun(), "visual-path");
  });

  it("visual-week lists an async-merged visual PR in its week's sheet", async () => {
    const run = designRun("async");
    await merged(run);
    const mergeStep = await vi.waitFor(() => {
      const step = runOf(run).stepResults["merge:0:0"];
      expect(step).toBeDefined();
      return step!;
    });
    const { completedAt } = mergeStep;

    const sheet = await visualFeedbackWeek(
      { repo: REPO, week: isoWeek(new Date(completedAt)) },
      { shepherd: { visualGate: "async" }, runs: () => [runOf(run)], now: new Date(Date.parse(completedAt) + 8 * 86_400_000) },
    );

    expect(sheet).toMatchObject({ mode: "async", round: { prGroups: [{ pr: `${REPO}#${PR}`, headSha: HEAD, files: [{ path: VISUAL_FILE }] }] } });
  });
});
