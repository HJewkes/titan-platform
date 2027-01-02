/**
 * How a merged PR was approved, read from its Shepherd timeline (TP-7334).
 *
 * An owner tap resolves an approve-merge gate as `owner-terminal:<id>` or `owner-remote:<id>`. A merge Shepherd makes on a
 * reviewer's verdict opens no gate and records no rule, so it reads from the MERGE verdict and Shepherd's own merge step.
 * Anything else is `unrecorded`, never the owner's, so the log does not claim a tap that did not happen.
 */
import { z } from "zod";

export const APPROVALS = ["owner", "reviewer", "plan", "unrecorded"] as const;
type Approval = (typeof APPROVALS)[number];

export interface ApprovalRead {
  approval: Approval;
  /** The rule a release recorded, when it recorded one. */
  rule?: string;
}

const entryOf = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("decision"), rule: z.string() }),
  z.object({ kind: z.literal("gate"), stepId: z.string(), status: z.string(), resolvedBy: z.string().nullable() }),
  z.object({ kind: z.literal("verdict"), verdict: z.string() }),
  z.object({ kind: z.literal("step"), stepId: z.string(), status: z.string() }),
]);
type Entry = z.infer<typeof entryOf>;

const PLAN_RULE = /plan/i;
const OWNER_RESOLVER = /^owner-(terminal|remote):/;

/** Land asks or merges again under `<step>:1`, `<step>:2` and on. */
const isStep = (stepId: string, name: string): boolean => stepId === name || stepId.startsWith(`${name}:`);

const isOwnerTap = (entry: Entry): boolean =>
  entry.kind === "gate" && isStep(entry.stepId, "approve-merge") && entry.status === "resolved" && OWNER_RESOLVER.test(entry.resolvedBy ?? "");
const isVerdict = (entry: Entry): boolean => entry.kind === "verdict" && entry.verdict !== "none";
const isMerge = (entry: Entry): boolean => entry.kind === "step" && isStep(entry.stepId, "merge") && entry.status === "done";

export function approvalOf(timeline: readonly unknown[]): ApprovalRead {
  const entries = timeline.flatMap((entry) => entryOf.safeParse(entry).data ?? []);
  const rule = entries.flatMap((entry) => (entry.kind === "decision" ? [entry.rule] : [])).at(-1);
  if (rule !== undefined && PLAN_RULE.test(rule)) return { approval: "plan", rule };
  // A verdict after the tap judged a newer head, so the merge rests on that verdict and not on the tap.
  const lastVerdict = entries.map(isVerdict).lastIndexOf(true);
  if (entries.map(isOwnerTap).lastIndexOf(true) > lastVerdict) return { approval: "owner" };
  const verdict = entries[lastVerdict];
  const byReviewer = verdict?.kind === "verdict" && verdict.verdict === "MERGE" && entries.some(isMerge);
  return byReviewer ? { approval: "reviewer", ...(rule !== undefined && { rule }) } : { approval: "unrecorded" };
}
