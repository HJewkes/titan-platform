import { isCarryFencedPath } from "@titan-design/authority";
import type { StepResult, WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import { stepIdMatches } from "../definition.js";
import { SEND_BACK } from "../gate-brief.js";
import { ownerAtHeadRowsIn, type OwnerAtHeadRow } from "../owner-at-head.js";
import { SET_ANSWER_ORIGIN, step } from "../workflows/land.js";
import { approvedSetFollow, spendOnOwnerAnswer, type SetCarry } from "./approved-set-carry.js";
import { APPROVAL_CARRY_STEP, followBases, type CarryTarget } from "./carry-merge.js";
import { fixCarryStep } from "./fix-carry.js";
import { ownMergeUpStep } from "./own-merge-up.js";
import { followingReleaseApproval } from "./release-gate-carry.js";
import { remergeStep } from "./remerge-carry.js";
import { skillPathsIn } from "./skill-paths.js";
import { visualMatches } from "./visual-gate.js";

/** Land's own merge question; a conflict, release or other gate that shares the step id asks something else. */
const LAND_GATE = /^Merge PR #\d+ in \S+ at head ([0-9a-f]{40})(?: into (\S+))?\? CI is green\. Policy ([\w-]+)\/([\w-]*)/;
/**
 * The tables land asks its merge question under. An answer counts as a merge approval only here, so an escalation about the
 * run, an approve that lifts a hold, or a question added later never merges a PR or follows to a head (TP-7057).
 */
const LAND_TABLES: ReadonlySet<string> = new Set(["authority", "factory-default", "shepherd-merge-guard", "shepherd-release", "shepherd-seat"]);

const MergeAnswer = z.looseObject({ decision: z.literal("merge"), headSha: z.string() });
/** The owner's later word on the PR: an earlier approval no longer follows to the fixer's next head. */
const SendBackAnswer = z.looseObject({ decision: z.literal(SEND_BACK) });

interface ApprovalCarry extends SetCarry {
  target: CarryTarget;
  /** True when the run's verdict at this head is a MERGE; an approval follows only a head whose review stands too. */
  reviewedMerge: (headSha: string) => boolean;
  /** A Version Packages run: no review stands, so only an owner's release answer follows, and only to a regenerated head. */
  release?: boolean;
}

/** The head a gate asks to merge; undefined for any approve-merge gate that is not land's own merge question. */
export function landGateHead(stepId: string, prompt: string): string | undefined {
  const match = LAND_GATE.exec(prompt);
  return stepIdMatches("approve-merge", stepId) && match && LAND_TABLES.has(match[3]!) ? match[1] : undefined;
}

/** The base a land gate names; a gate from before the base was named reads as none. */
export const landGateBase = (prompt: string): string | undefined => LAND_GATE.exec(prompt)?.[2];

/** Whether land marked `row` on the gate (owner-at-head.ts), or opened it under that merge-guard row before markers existed. */
function holdsOwnerAtHeadRow(prompt: string, row: OwnerAtHeadRow): boolean {
  const match = LAND_GATE.exec(prompt);
  return (match?.[3] === "shepherd-merge-guard" && match[4] === row) || (ownerAtHeadRowsIn(prompt)?.includes(row) ?? false);
}

/** The owner reviews a skill diff at its own head, so a skill-path gate is never answered by an earlier approval. */
const isSkillPathGate = (prompt: string): boolean => holdsOwnerAtHeadRow(prompt, "skill-path");

/** Only the owner accepts a weaker CI policy, so a D21 gate is answered only by an approval given on the same finding. */
const isCiPolicyWeakenedGate = (prompt: string): boolean => holdsOwnerAtHeadRow(prompt, "ci-policy-weakened");

/** How land's D21 card line opens (gate-brief.ts `d21Line`); the keys after it are the finding the owner read. */
const CI_POLICY_FINDING_LEAD = "Class D21 (CI policy weakened): ";

/**
 * The CI-policy finding of a gate whose marker names ci-policy-weakened and no other owner-at-head row: every D21 card line,
 * so a line posing as one can only make two findings differ. Undefined for any other gate, or a D21 gate with no card.
 */
function ciPolicyFindingIn(prompt: string): string | undefined {
  const rows = ownerAtHeadRowsIn(prompt);
  if (rows?.length !== 1 || rows[0] !== "ci-policy-weakened") return undefined;
  const lines = prompt.split("\n").slice(1).filter((line) => line.startsWith(CI_POLICY_FINDING_LEAD));
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** The land gate being asked: its head, the base it names, and its D21 row with the finding an approval must match. */
interface LandGate {
  head: string;
  base: string | undefined;
  ciPolicyWeakened: boolean;
  ciPolicy: string | undefined;
}

interface Followed {
  rule: string;
  /** The tree or diff facts the carry rests on, recorded with the answer. */
  proof: Record<string, unknown>;
  /** The paths the rule vouches for: the remerge or fix delta, or the PR's own paths for an own merge-up. */
  paths: readonly string[] | undefined;
}

/** The head an approval covers, the base its gate named, and whether the owner or the accepted set gave it. */
interface Approved {
  head: string;
  base: string | undefined;
  origin: "answer" | typeof SET_ANSWER_ORIGIN;
  /** The CI-policy finding of the D21 gate the owner answered; such an approval follows only to a gate with the same one. */
  ciPolicy?: string;
}

/** A proof whose paths hold a repo skill, or that names no paths at all, would carry an approval onto a diff the owner has not seen. */
const touchesSkill = (followed: Followed): boolean => followed.paths === undefined || skillPathsIn(followed.paths).length > 0;

/** The merge-up probe first; a head it refuses may still be Shepherd's own merge-up of the base (the fix probe's merge-up rule). */
async function followProof(ctx: WorkflowContext, target: CarryTarget, baseRef: string, fromHead: string, head: string): Promise<Followed | undefined> {
  const remerge = await remergeStep(ctx, { repo: target.repo, baseRef, fromHead, head });
  if (remerge.carries && remerge.rule) return { rule: remerge.rule, proof: { headTree: remerge.headTree, mergeTree: remerge.remergeTree, paths: remerge.paths }, paths: remerge.paths };
  const fix = await fixCarryStep(ctx, { repo: target.repo, baseRef, fromHead, head });
  // A recorded small-fix answer (pre TP-3070) replays as carries: true, so the consumer re-checks the rule.
  if (!fix.carries || fix.rule !== "merge-up") return undefined;
  return { rule: fix.rule, proof: { base: fix.base, headTree: fix.headTree, mergeTree: fix.mergeTree, changedLines: fix.changedLines, paths: fix.paths }, paths: fix.paths };
}

/** Shepherd's own disjoint merge-up and nothing wider, for a kind that never follows the remerge or fix probes. */
async function ownMergeUpProof(ctx: WorkflowContext, target: CarryTarget, baseRef: string, fromHead: string, head: string): Promise<(Followed & { mainPaths: readonly string[] }) | undefined> {
  const own = await ownMergeUpStep(ctx, { repo: target.repo, baseRef, fromHead, head });
  if (!own.carries || !own.rule) return undefined;
  // A result recorded before TP-2495 replays as carries: true across a fenced base side, so the consumer re-checks.
  if (own.mainPaths === undefined || own.mainPaths.some(isCarryFencedPath)) return undefined;
  return { rule: own.rule, proof: { base: own.base, headTree: own.headTree, mergeTree: own.mergeTree, prPaths: own.prPaths, mainPaths: own.mainPaths }, paths: own.prPaths, mainPaths: own.mainPaths };
}

/** VQ3 (b): the owner saw only the set's images, so a base side that may render differently asks again; no visual globs reads as visual. */
async function setOriginProof(ctx: WorkflowContext, carry: ApprovalCarry, baseRef: string | undefined, fromHead: string, head: string): Promise<Followed | undefined> {
  const visualPaths = carry.visualPaths?.();
  if (baseRef === undefined || visualPaths === undefined) return undefined;
  const own = await ownMergeUpProof(ctx, carry.target, baseRef, fromHead, head);
  return own && visualMatches(own.mainPaths, visualPaths).length === 0 ? own : undefined;
}

/**
 * 556(3): a D21 approval follows only Shepherd's own clean merge-up, the one proof that names what the base side changed,
 * and only when that holds no carry-fenced path (`ownMergeUpProof`) and no repo skill.
 */
async function ciPolicyProof(ctx: WorkflowContext, target: CarryTarget, baseRef: string | undefined, fromHead: string, head: string): Promise<Followed | undefined> {
  if (baseRef === undefined) return undefined;
  const own = await ownMergeUpProof(ctx, target, baseRef, fromHead, head);
  return own && skillPathsIn(own.mainPaths).length === 0 ? own : undefined;
}

/**
 * The proof for the approval's origin and the run's kind: a set-origin approval follows only the own-merge-up rule under any
 * kind that follows at all; an owner's, the remerge and merge-up rules for a carrying kind, else the own-merge-up rule, else none.
 */
async function followedProof(ctx: WorkflowContext, carry: ApprovalCarry, from: Approved, head: string): Promise<Followed | undefined> {
  const bases = await followBases(ctx, carry.target, `approve:${head}`);
  if (from.ciPolicy !== undefined) return ciPolicyProof(ctx, carry.target, bases.carrying ?? bases.ownMergeUp, from.head, head);
  if (from.origin === SET_ANSWER_ORIGIN) return setOriginProof(ctx, carry, bases.carrying ?? bases.ownMergeUp, from.head, head);
  if (bases.carrying !== undefined) return followProof(ctx, carry.target, bases.carrying, from.head, head);
  return bases.ownMergeUp === undefined ? undefined : ownMergeUpProof(ctx, carry.target, bases.ownMergeUp, from.head, head);
}

/**
 * The recorded answer, shaped as the gate's own: land reads only `data`, which names the head the follow was checked at. A
 * set-origin follow keeps its origin, so land still trusts only that head and a later update asks again (TP-3497).
 */
async function followedAnswer(ctx: WorkflowContext, carry: ApprovalCarry, from: Approved, head: string): Promise<StepResult | undefined> {
  const carried = await followedProof(ctx, carry, from, head);
  if (!carried || touchesSkill(carried)) return undefined;
  const stepId = `${APPROVAL_CARRY_STEP}:${head}`;
  const origin = from.origin === SET_ANSWER_ORIGIN ? { origin: SET_ANSWER_ORIGIN } : {};
  const followed = await step(ctx, stepId, { decision: "merge", headSha: head, fromHead: from.head, rule: carried.rule, proof: carried.proof, ...origin }, MergeAnswer);
  return { stepId, iteration: 0, agentId: null, signal: null, completedAt: "", data: { decision: followed.decision, headSha: followed.headSha, ...origin } };
}

/** What a gate's answer leaves to follow: a merge at its head, kept with its D21 finding; a send-back or a D21 gate's other answer clears it. */
function approvalAfter(current: Approved | undefined, answer: StepResult, gate: LandGate): Approved | undefined {
  const merged = MergeAnswer.safeParse(answer.data).data;
  if (merged?.headSha === gate.head) {
    const origin = merged.origin === SET_ANSWER_ORIGIN ? SET_ANSWER_ORIGIN : "answer";
    if (!gate.ciPolicyWeakened) return { head: gate.head, base: gate.base, origin };
    return gate.ciPolicy !== undefined && origin === "answer" ? { head: gate.head, base: gate.base, origin, ciPolicy: gate.ciPolicy } : undefined;
  }
  if (gate.ciPolicyWeakened) return undefined;
  return SendBackAnswer.safeParse(answer.data).success ? undefined : current;
}

/**
 * Wraps `assisted` so a merge answer at land's gate, the owner's or a review round's ship pick, follows to a later gate at a
 * head that is the approved head plus one merge of the base whose remerge-diff is empty or touches only declared generated
 * files, or a head whose whole tree equals the approved head merged with the base (any fixer commit in between re-asks, TP-3070). A security run follows only
 * Shepherd's own clean merge-up whose base side touches none of the PR's files and no carry-fenced path (`ownMergeUp`). A skill-path gate, or a proof whose paths hold a repo skill, asks again.
 * An owner's answer at a CI-policy-weakened gate follows only to a later such gate with the same finding and no other
 * owner-at-head row, over Shepherd's own clean merge-up (556(3)); any other D21 gate asks again. Any other head, a kind that
 * follows nothing, an escalation, a gate on another base or a head without a standing MERGE asks again. With no approval to
 * follow, a visual gate at a head that commits exactly the set the owner accepted at a red head is answered by that set.
 * That approval follows only Shepherd's own merge-up whose base side matches no visual glob (VQ3 b). A release run follows
 * by `followingReleaseApproval` alone (TP-5591).
 */
export function followingApprovals(ctx: WorkflowContext, assisted: WorkflowContext["assisted"], carry: ApprovalCarry): WorkflowContext["assisted"] {
  if (carry.release === true) return followingReleaseApproval(ctx, assisted, carry.target.repo);
  let approved: Approved | undefined;
  return async (stepId, prompt, options) => {
    const asked = landGateHead(stepId, prompt);
    if (asked === undefined) return assisted(stepId, prompt, options);
    const gate: LandGate = { head: asked, base: landGateBase(prompt), ciPolicyWeakened: isCiPolicyWeakenedGate(prompt), ciPolicy: ciPolicyFindingIn(prompt) };
    const standing = !isSkillPathGate(prompt) && (!gate.ciPolicyWeakened || gate.ciPolicy !== undefined) && carry.reviewedMerge(asked);
    const from = standing && approved !== undefined && approved.head !== asked && approved.base === gate.base && approved.ciPolicy === gate.ciPolicy ? approved : undefined;
    const followed = from === undefined ? undefined : await followedAnswer(ctx, carry, from, asked);
    const bySet = followed || !standing || gate.ciPolicyWeakened ? undefined : await approvedSetFollow(ctx, carry.target, carry, { stepId, prompt, head: asked, base: gate.base });
    const answer = followed ?? bySet ?? (await assisted(stepId, prompt, options));
    if (!followed && !bySet) spendOnOwnerAnswer(carry, stepId, prompt);
    approved = approvalAfter(approved, answer, gate);
    return answer;
  };
}
