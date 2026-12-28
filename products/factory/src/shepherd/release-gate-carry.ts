import type { GitHubPort, RepoSlug } from "@titan-design/github";
import type { StepResult, WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import { stepIdMatches } from "../definition.js";
import { step } from "../workflows/land.js";
import { APPROVAL_CARRY_STEP } from "./carry-merge.js";
import { nonReleaseFiles } from "./release.js";
import { releaseAuthorStep } from "./release-author.js";
import { VERSION_PACKAGES_BRANCH, ownReleaseHead } from "./release-diff.js";
import { PUBLISH_WAIT_STEP } from "./release-publish-wait.js";

/** The shepherd-release rows that wait only on the owner's word: the preflight at that head found nothing blocking. */
const OWNER_ROWS: ReadonlySet<string> = new Set(["owner-gate", "no-release-grant"]);
const RELEASE_OWNER_GATE = /^Merge PR #\d+ in \S+ at head ([0-9a-f]{40})(?: into \S+)?\? CI is green\. Policy shepherd-release\/(?:owner-gate|no-release-grant):/;
const CARRY_RULE = "release-regenerated";

const MergeAnswer = z.looseObject({ decision: z.literal("merge"), headSha: z.string() });

export const isReleaseOwnerRow = (rowId: string | undefined): boolean => rowId !== undefined && OWNER_ROWS.has(rowId);

/**
 * True when the open PR at `head` is still changesets' own branch in `repo` and every file it changes is one
 * `pnpm version-packages` writes. Each main push re-runs that action, so the old-to-new head delta always holds main's
 * own changes; what the owner approved is the PR's diff, and that is what must still be release-only (TP-5591).
 * The files are read before the head is confirmed, so a list from any head but `head` fails the check. The release App
 * must also have pushed the branch to `head` (`ownReleaseHead`), since a branch push is open to more than changesets.
 */
export async function regeneratedRelease(port: GitHubPort, repo: RepoSlug, pr: number, head: string, releaseAppLogin: string | undefined): Promise<boolean> {
  try {
    const files = await port.listPrFiles(repo, pr);
    const live = await ownReleaseHead(port, { repo, pr, head }, releaseAppLogin);
    return live?.state === "open" && files.length > 0 && nonReleaseFiles(files).length === 0;
  } catch {
    return false;
  }
}

function followedAnswer(ctx: WorkflowContext, fromHead: string, head: string): Promise<StepResult> {
  const stepId = `${APPROVAL_CARRY_STEP}:${head}`;
  return step(ctx, stepId, { decision: "merge", headSha: head, fromHead, rule: CARRY_RULE }, MergeAnswer).then((followed) => ({
    stepId, iteration: 0, agentId: null, signal: null, completedAt: "", data: { decision: followed.decision, headSha: followed.headSha },
  }));
}

/**
 * Wraps a release run's `assisted` so the owner's merge answer at one owner-only release gate answers the next one at a
 * regenerated head. That gate opens only once the preflight at the new head passed: head on changesets' branch, every
 * file a release file, manifests changing versions only, every package trusted on npm. A preflight-blocked or
 * no-preflight gate, and any other gate, is asked as before. Any approve-merge gate asked fresh ends the carry, so an
 * answer never skips over a question the owner was asked and did not answer (TP-5596). A head the release App did not
 * push is asked fresh too (TP-5606). So is any head after a publish hold: that hold opens no gate, but the release gained a
 * package the owner's answer never saw on npm (TP-6962).
 */
export function followingReleaseApproval(ctx: WorkflowContext, assisted: WorkflowContext["assisted"], repo: RepoSlug): WorkflowContext["assisted"] {
  let approved: string | undefined;
  let holdsAtAnswer = 0;
  return async (stepId, prompt, options) => {
    const mergeGate = stepIdMatches("approve-merge", stepId);
    const asked = mergeGate ? RELEASE_OWNER_GATE.exec(prompt)?.[1] : undefined;
    if (asked === undefined) {
      if (mergeGate) approved = undefined;
      return assisted(stepId, prompt, options);
    }
    const holds = ctx.iteration(PUBLISH_WAIT_STEP);
    const from = holds === holdsAtAnswer && approved !== asked ? approved : undefined;
    if (from !== undefined && (await releaseAuthorStep(ctx, { repo, branch: VERSION_PACKAGES_BRANCH, head: asked }))) return followedAnswer(ctx, from, asked);
    const answer = await assisted(stepId, prompt, options);
    approved = MergeAnswer.safeParse(answer.data).data?.headSha === asked ? asked : undefined;
    holdsAtAnswer = holds;
    return answer;
  };
}
