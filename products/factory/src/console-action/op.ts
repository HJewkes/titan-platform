import type { PolicyTable } from "@titan-design/authority";
import type { OwnerOpKind } from "@titan-design/owner-queue";
import { opAuthority } from "../owner-ops/authority.js";
import { closePr, type ClosePrDeps } from "../owner-ops/close-pr.js";
import { setFactoryConfig, type ConfigSetDeps } from "../owner-ops/config-set.js";
import { deleteBranch, type DeleteBranchDeps } from "../owner-ops/delete-branch.js";
import { runHostCommand, type HostCommandDeps } from "../owner-ops/host-command.js";
import { runLogged, type OwnerOpsLedger } from "../owner-ops/ledger.js";
import { mergeAtHead, type MergeAtHeadDeps } from "../owner-ops/merge-at-head.js";
import { clearPause, type PauseClearDeps } from "../owner-ops/pause-clear.js";
import { editOutcome, selectBets, setFreeze, type PlanOpDeps } from "../owner-ops/plan-ops.js";
import { retireAgent, type RetireAgentDeps } from "../owner-ops/retire-agent.js";
import { refused, type Outcome } from "./outcome.js";
import type { OpRead } from "./record.js";

/** What an effect may read and write: the host, GitHub, Shepherd's store and freezes, the standing answers, the ledger, agent-chat, the console's branch policy, the deploy state, active-work's plan store, the factory config file and the user's systemd manager. */
type OpContext = MergeAtHeadDeps & ClosePrDeps & RetireAgentDeps & DeleteBranchDeps & PauseClearDeps & PlanOpDeps & ConfigSetDeps & HostCommandDeps;
export type OpEffect<C = OpContext> = (actionId: string, read: OpRead, context: C) => Promise<Outcome>;
type OpEffects<C = OpContext> = Readonly<Partial<Record<OwnerOpKind, OpEffect<C>>>>;

/** The ops the console may run, as data: each later slice adds its kind's effect here, and a kind with none is refused. */
export const OP_EFFECTS: OpEffects = Object.freeze({
  "merge-at-head": mergeAtHead,
  "retire-agent": retireAgent,
  "close-pr": closePr,
  "delete-branch": deleteBranch,
  "deploy-pause-clear": clearPause,
  "plan-bet-select": selectBets,
  "plan-outcome-edit": editOutcome,
  "plan-freeze-set": setFreeze,
  "factory-config-set": setFactoryConfig,
  "host-command": runHostCommand,
});

/**
 * A gate row names who must resolve it, and a console record is bytes any process on the account can write, so the record
 * never stands in for the owner (TP-4491). A gated op runs only where its effect acts on no subject itself and hands the
 * owner's answer to a gate that is enforced downstream: merge-at-head answers Shepherd's approve-merge gate, which `gate.ts`
 * resolves under hitl's resolver rule and, on an owner-at-head row, the owner's signed presence. Every other gated op,
 * `PLAN_OPS` aside, is refused until a presence proof bound to the op exists.
 */
const GATE_ENFORCED_DOWNSTREAM: ReadonlySet<OwnerOpKind> = new Set(["merge-at-head"]);

/** The planning ops already run on the tap under HV-OR (TP-5453): they write only active-work's plan store, on the record's word. */
const PLAN_OPS: ReadonlySet<OwnerOpKind> = new Set(["plan-bet-select", "plan-outcome-edit", "plan-freeze-set"]);

const runsOnGate = (kind: OwnerOpKind): boolean => GATE_ENFORCED_DOWNSTREAM.has(kind) || PLAN_OPS.has(kind);

export interface OpDeps<C = OpContext> {
  effects: OpEffects<C>;
  ledger: OwnerOpsLedger;
  now: () => number;
  table?: PolicyTable;
}

/** The authority table decides first, so an op it denies, or gates with no enforced resolver, never reaches an effect or the ledger. */
export async function actOnOp<C>(actionId: string, read: OpRead, { effects, ledger, now, table }: OpDeps<C>, context: C): Promise<Outcome> {
  const { op } = read;
  const decision = opAuthority(op, table);
  if (decision.verdict === "deny") return refused("class", `a ${op.kind} op: ${decision.reason}`);
  if (decision.verdict === "gate" && !runsOnGate(op.kind)) return refused("class", unresolvedGate(op.kind, decision.ruleId));
  const effect = effects[op.kind];
  if (effect === undefined) return refused("class", `a ${op.kind} op has no factory effect`);
  return runLogged(ledger, { actionId, op, now }, () => effect(actionId, read, context));
}

const unresolvedGate = (kind: OwnerOpKind, ruleId: string): string =>
  `a ${kind} op: ${ruleId} gates it for the owner, and the console tap carries no owner presence bound to this op`;
