import { z } from "zod";
import { stepIdMatches, type StepDeclaration } from "../definition.js";
import { SEND_BACK } from "../gate-brief.js";
import { approveMergeAsk, tableGateRule } from "../workflows/land-approval.js";
import { codeRoute, step, type LandOutcome } from "../workflows/land.js";
import type { PolicyRule } from "../gate-policy.js";
import type { FactoryHost, PendingGate } from "../host.js";
import { AUTHORITY_WIDENED, judgeUncovered, releaseG10Hold, type G10ReleaseResult, type G10WorkflowRun } from "./g10-release.js";
import { approveMergeRun, movedHead } from "./head-moved.js";
import { isAdversaryHold } from "./hold-slots.js";
import { LeaveLand } from "./leave-land.js";
import { isCleanMergeUpOf } from "./merge-up-carry.js";
import { releaseUnlandable, retakeOrder } from "./merge-order-steps.js";
import { sendBackOffer } from "./owner-send-back.js";
import type { ShepherdDeps } from "./phases.js";
import type { GateRun, OrderRun } from "./run-state.js";
import type { ShepherdServices } from "./services.js";
import { SUPERSEDED, askAtHead, cancelUnlessSettled, gateHead } from "./stale-gates.js";
import type { CarryResult } from "./tree-carry.js";

const OWNER_RELEASE_STEP = "sh-g10-owner-release";
export const OWNER_RELEASE_STEPS: readonly StepDeclaration[] = [{ id: OWNER_RELEASE_STEP, kind: "dispatch" }];

/** The release event's actor: the owner's own answer, never Shepherd's verdict on the review. */
const OWNER_GATE_ACTOR = "owner:approve-merge";

const OwnerReleaseInput = z.looseObject({ runId: z.string(), repo: z.string(), pr: z.number(), head: z.string(), holdReason: z.string() });
const OwnerReleaseResult = z.looseObject({ released: z.boolean(), head: z.string(), gating: z.string().nullable() });

/**
 * Lifts the hold the owner approved past, at the head their gate named, and only while it is still that hold. `head` is the
 * PR's head as read now: one that moved while the gate waited is judged by the re-hold rule from the approved head.
 */
export const g10OwnerReleaseRoute = (deps: Pick<ShepherdDeps, "port" | "store" | "now">) =>
  codeRoute(OWNER_RELEASE_STEP, deps.now, async (raw: unknown) => {
    const input = OwnerReleaseInput.parse(raw);
    const { headSha } = await deps.port.getPr(input.repo, input.pr);
    const store = deps.store.get();
    const released = store.releaseIfHeld(input.runId, input.holdReason, { actor: OWNER_GATE_ACTOR, headSha: input.head });
    return { released, head: headSha, gating: store.byRun(input.runId)?.holdReason ?? null };
  });

const WIDENED_LEAD = "Authority widened";
/** Its own table, never land's: an approve here lifts a hold, so no reader of merge answers may take it for one (`landGateHead`). */
const RULE: PolicyRule = { table: "shepherd-hold-release", rowId: "authority-widened", version: 1 };
export const WIDENED_GATE = `Policy ${RULE.table}/${RULE.rowId}: ${WIDENED_LEAD}: `;

function widenedReason(refused: G10ReleaseResult): string {
  const finding = refused.finding ?? "its review names no reason beyond the line; read the review on the PR";
  return `${WIDENED_LEAD}: only you can lift the g10-adversary hold. The adversary said MERGE at ${refused.reviewedHead ?? refused.head}; what it says widens: ${finding}`;
}

type OwnerGateRun = GateRun & OrderRun & G10WorkflowRun;

/** The hold is settled before the run retakes its place in the merge order, so a run waiting on the owner orders nobody (TP-7057). */
export async function settleG10Hold(run: OwnerGateRun, headSha: string, holdReason: string | null | undefined): Promise<void> {
  await askOwnerOnWidened(run, await releaseG10Hold(run, holdReason));
  await retakeOrder(run, headSha);
}

/**
 * Asks the owner about a MERGE whose adversary says it widens authority (D10), since nothing else ever lifts that hold. It
 * opens before land's merge decision, so the run neither updates the branch nor orders another PR while the owner reads, and
 * an approve lifts this hold only: a `g10-review` hold it uncovers is judged on its own MERGE, and every other gate the head needs is still asked.
 */
export async function askOwnerOnWidened(run: OwnerGateRun, refused: G10ReleaseResult | undefined): Promise<void> {
  if (refused?.refused !== AUTHORITY_WIDENED || refused.holdReason === undefined) return;
  await releaseUnlandable(run);
  const headSha = refused.head;
  const decision = await ownerDecision(run, headSha, widenedReason(refused));
  if (decision !== "merge") throw new LeaveLand(decision);
  const done = await step(run.ctx, `${OWNER_RELEASE_STEP}:${headSha}`, { runId: run.ctx.runId, ...run.target, head: headSha, holdReason: refused.holdReason }, OwnerReleaseResult);
  if (done.head !== headSha) throw new LeaveLand();
  await judgeUncovered(run, done.gating);
}

/** The owner's answer, or how the round ends without an approve; undefined lands the next round after a sweep took the gate back. */
async function ownerDecision(run: OwnerGateRun, headSha: string, reason: string): Promise<"merge" | LandOutcome | undefined> {
  const sendBack = await sendBackOffer()(run.ctx);
  const { prompt, schema, brief } = approveMergeAsk(RULE, {}, { ...run.target, headSha, round: 0, reason }, sendBack);
  const rule = tableGateRule({ table: "authority", rowId: "MRG-AU", version: 1 });
  const answered = await askAtHead(run.ctx, "approve-merge", prompt, { schema, brief, ...(rule && { rule }) });
  if (answered === undefined) return undefined;
  const answer = schema.parse(answered.data) as { decision: string; note?: unknown };
  if (answer.decision === "merge") return "merge";
  if (answer.decision === SEND_BACK) return { kind: "stopped", reason: "sent-back", headSha, detail: String(answer.note) };
  return { kind: "stopped", reason: "abandoned", headSha, detail: "a human declined the merge" };
}

interface WidenedGateEnd {
  runId: string;
  gateId: string;
  why: string;
}

/**
 * Takes back a widened gate the owner no longer has to answer: a seat lifted the hold, or the PR moved to a head the verdict
 * does not reach. A clean merge-up of the asked head keeps the same gate, since the verdict and the PR's own diff stand.
 */
export async function supersedeWidenedGates(host: FactoryHost, services: ShepherdServices): Promise<WidenedGateEnd[]> {
  const ended: WidenedGateEnd[] = [];
  for (const { runId, gate, stepId } of host.pendingGates()) {
    if (!stepIdMatches("approve-merge", stepId) || !isWidenedGate(host, { runId, gate, stepId })) continue;
    const why = await endedBecause(services, runId, gateHead(gate.prompt));
    if (why !== undefined && host.gates.get(gate.id)?.status === "pending" && cancelUnlessSettled(host.gates, gate.id, `${SUPERSEDED}${why}`)) ended.push({ runId, gateId: gate.id, why });
  }
  return ended;
}

const isWidenedGate = (host: FactoryHost, pending: PendingGate): boolean => pending.gate.prompt.includes(WIDENED_GATE) && approveMergeRun(host, pending) !== undefined;

async function endedBecause(services: ShepherdServices, runId: string, asked: string | undefined): Promise<string | undefined> {
  const registration = services.store.get().byRun(runId);
  if (!registration || asked === undefined) return undefined;
  if (!registration.held || !isAdversaryHold(registration.holdReason)) return "the g10-adversary hold was lifted";
  const head = await movedHead(services, runId, asked);
  if (head === undefined || (await isMergeUpOf(services, runId, asked, head))) return undefined;
  return `the pull request moved from head ${asked} to ${head}`;
}

/** A proof is recorded, so the re-hold rule reads the same line once the owner's approve releases at `asked`. */
async function isMergeUpOf(services: ShepherdServices, runId: string, asked: string, head: string): Promise<boolean> {
  const store = services.store.get();
  const registration = store.byRun(runId);
  if (!services.carry || !registration || registration.pr === null) return false;
  const { repo, pr } = registration;
  const baseRef = await services.port.getPr(repo, pr).then((read) => read.baseRef, () => undefined);
  if (baseRef === undefined) return true;
  const line = store.vouchedLine(runId, asked, baseRef);
  if (line.has(head)) return true;
  const result = await services.carry({ repo, baseRef, fromHead: asked, head }).catch((): CarryResult => ({ equal: false }));
  if (!isCleanMergeUpOf(result, line) || result.base === undefined) return false;
  store.vouch(runId, { fromHead: asked, head, baseRef, base: result.base });
  return true;
}
