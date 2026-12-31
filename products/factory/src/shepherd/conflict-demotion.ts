import type { WorkflowContext } from "@titan-design/workflow";
import { stepIdMatches } from "../definition.js";
import type { LandOutcome } from "../workflows/land.js";
import { GATE_DEMOTIONS, type GateDemotions } from "./auto-pass.js";
import { noticeHeldSeat } from "./gate-route.js";
import { conflictAtNewBase } from "./conflict-base.js";
import type { ConflictRun } from "./run-state.js";
import { awaitNewHead, conflictGate } from "./gates.js";
import { releaseUnlandable, unreserved } from "./merge-order-steps.js";

/** Fixer attempts at one conflict under D9: the implementer's, then one fresh agent's. */
const MAX_CONFLICT_WAKES = 2;

/** Wakes a fixer with `payload`; true when an agent took it and a new head is up. */
type Wake = (payload: unknown) => Promise<boolean>;

/**
 * One fixer attempt per conflict, the implementer's; a conflict that survives it goes to `demoteConflict`. A conflict at
 * a base that moved past the fixer's merge (TP-4098) is a new one. Undefined lands the next round.
 */
export async function fixConflict(run: ConflictRun, headSha: string, wake: Wake): Promise<LandOutcome | undefined> {
  if (await conflictAtNewBase(run, headSha)) run.conflictWakes = 0;
  if (run.conflictWakes >= 1) return demoteConflict(run, headSha, wake);
  run.conflictWakes += 1;
  if (await wake({ mergeableState: "dirty" })) return undefined;
  return conflictUnwoken(run, headSha);
}

/** A record that went on from the untaken wake to the stop, made before the seat was told (TP-3724), replays that way. */
function recordedStop(ctx: WorkflowContext): boolean {
  const next = ctx.historyNext();
  return next !== undefined && !stepIdMatches("sh-seat-notice", next) && !stepIdMatches("await-new-head", next);
}

/** A first conflict wake no agent took is the seat's fix round; the run stops only when no seat could be told. */
async function conflictUnwoken(run: ConflictRun, headSha: string): Promise<LandOutcome | undefined> {
  const stopped: LandOutcome = { kind: "stopped", reason: "not-mergeable", headSha, detail: "mergeable_state is dirty and no agent took the conflict wake" };
  if (recordedStop(run.ctx)) return stopped;
  const why = "the PR conflicts with its base and no agent took the conflict wake";
  const told = await noticeHeldSeat(run, JSON.stringify(["conflict-unwoken", headSha]), { headSha, why, gate: "conflict-unwoken" });
  return told?.sent === false ? stopped : awaitNewHead(run, headSha);
}

/**
 * D9 (TP-3734): the owner approved every conflict gate, which only waited for a resolved head, so a conflict that
 * survives one fixer wakes one fresh fixer and then tells the seat, and the run waits for a new head. Only a notice that
 * could not go out asks the owner. Undefined lands the next round. A wait with no fixer at work holds no reservation (TP-4497).
 */
async function demoteConflict(run: ConflictRun, headSha: string, wake: Wake, demotions: GateDemotions = GATE_DEMOTIONS): Promise<LandOutcome | undefined> {
  if (!demotions.conflict) return unreserved(run, () => conflictGate(run, headSha));
  let last = "the fresh fixer's head still conflicts with its base";
  if (run.conflictWakes < MAX_CONFLICT_WAKES) {
    run.conflictWakes += 1;
    if (await wake({ mergeableState: "dirty", freshFixer: true })) return undefined;
    last = "no fresh fixer took the second wake";
  }
  await releaseUnlandable(run);
  const why = `a merge conflict survived the implementer's attempt and ${last}`;
  const told = await noticeHeldSeat(run, JSON.stringify(["conflict", headSha]), { headSha, why, gate: "conflict" });
  return told?.sent === false ? conflictGate(run, headSha, ` (${told.detail})`) : awaitNewHead(run, headSha);
}
