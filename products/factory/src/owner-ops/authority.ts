import { DEFAULT_TABLE, evaluate, type ActionClass, type Decision, type PolicyTable } from "@titan-design/authority";
import type { OwnerOp, OwnerOpKind } from "@titan-design/owner-queue";

/**
 * The authority action each op is, as data. A host command sits under `destructive-local`, which denies owner-remote,
 * until the owner picks its row (TP-5265).
 */
const OP_ACTIONS: Readonly<Record<OwnerOpKind, ActionClass>> = Object.freeze({
  "resolve-gate": "merge",
  "release-hold": "human-verb",
  "merge-at-head": "merge",
  "close-pr": "pr-close",
  "delete-branch": "destructive-remote",
  "factory-config-set": "fleet-config",
  "deploy-pause-clear": "deploy-resume",
  "retire-agent": "agent-retire",
  "plan-bet-select": "human-verb",
  "plan-outcome-edit": "human-verb",
  "plan-freeze-set": "human-verb",
  "start-session": "spawn",
  "host-command": "destructive-local",
});

/** The console's tap as the table sees it: always owner-remote, never tainted, whatever the depositing agent was. */
export function opAuthority(op: OwnerOp, table: PolicyTable = DEFAULT_TABLE): Decision {
  return evaluate(table, { action: OP_ACTIONS[op.kind], actor: { class: "owner-remote", id: "titan-console" }, tainted: false, subject: { op: op.kind } });
}
