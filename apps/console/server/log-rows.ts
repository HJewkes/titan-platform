/**
 * The rows of `log.list` (TP-7334): every merged PR once, and every question a by-rec sweep would have resolved, in one
 * list, newest first. Pure, so the merge is tested without Shepherd or the files.
 */
import { z } from "zod";
import { byRecRowSchema, type ByRecRow } from "@titan-design/owner-queue";
import { APPROVALS, type ApprovalRead } from "./log-approval.js";
import type { PrRef } from "./shipped.js";

const rowBase = { key: z.string(), day: z.string(), title: z.string(), at: z.string() };

const shipRow = z.object({
  ...rowBase,
  kind: z.literal("ship"),
  /** The PR's GitHub page, which also offers its revert. */
  href: z.string(),
  approval: z.enum(APPROVALS),
  rule: z.string().optional(),
});

/** By-rec only logged what it would have done: nothing was answered, so there is nothing to reverse. */
const shadowRow = z.object({
  ...rowBase,
  kind: z.literal("would-resolve"),
  source: byRecRowSchema.shape.subject.shape.source,
  recommendation: byRecRowSchema.shape.recommendation,
  reason: z.string().optional(),
  openedAt: z.string(),
});

export const logRow = z.discriminatedUnion("kind", [shipRow, shadowRow]);
export type LogRow = z.infer<typeof logRow>;

export const logCounts = z.object({
  ships: z.number().int(),
  byApproval: z.record(z.enum(APPROVALS), z.number().int()),
  wouldResolve: z.number().int(),
});
type LogCounts = z.infer<typeof logCounts>;

export interface ShipInput extends ApprovalRead {
  ref: PrRef;
  mergedAt: number;
}

interface LogInput {
  ships: readonly ShipInput[];
  byRecRows: readonly ByRecRow[];
  dayOf: (ms: number) => string;
}

function shipOf({ ref, mergedAt, approval, rule }: ShipInput, dayOf: LogInput["dayOf"]): LogRow {
  const pr = `${ref.repo}#${ref.number}`;
  return { kind: "ship", key: pr.toLowerCase(), day: dayOf(mergedAt), title: `${pr} ${ref.task}`, at: new Date(mergedAt).toISOString(), href: ref.url, approval, ...(rule !== undefined && { rule }) };
}

function shadowOf({ subject, recommendation, openedAt, resolvedAt, reason }: ByRecRow, dayOf: LogInput["dayOf"]): LogRow {
  const at = Date.parse(resolvedAt);
  return {
    kind: "would-resolve", key: `${subject.source}:${subject.id}@${resolvedAt}`, day: dayOf(at), title: subject.summary ?? subject.id, at: new Date(at).toISOString(),
    source: subject.source, recommendation, openedAt, ...(reason !== undefined && { reason }),
  };
}

const newestFirst = (a: LogRow, b: LogRow): number => Date.parse(b.at) - Date.parse(a.at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** One row per PR, its newest merge, whichever run made it; `skipped` by-rec rows are left out. */
export function mergeLog({ ships, byRecRows, dayOf }: LogInput): LogRow[] {
  const oldestFirst = [...ships].sort((a, b) => a.mergedAt - b.mergedAt).map((ship) => shipOf(ship, dayOf));
  const onePerPr = new Map(oldestFirst.map((row) => [row.key, row]));
  const shadows = byRecRows.filter((row) => row.result === "would-resolve").map((row) => shadowOf(row, dayOf));
  return [...onePerPr.values(), ...shadows].sort(newestFirst);
}

export function countLog(rows: readonly LogRow[]): LogCounts {
  const byApproval: LogCounts["byApproval"] = { owner: 0, reviewer: 0, plan: 0, unrecorded: 0 };
  let wouldResolve = 0;
  for (const row of rows) {
    if (row.kind === "ship") byApproval[row.approval] += 1;
    else wouldResolve += 1;
  }
  return { ships: rows.length - wouldResolve, byApproval, wouldResolve };
}

/** The counts in one sentence. It never calls a would-resolve row decided, and says when no sweep has written a row file. */
export function digestLine({ ships, byApproval, wouldResolve }: LogCounts, rowFileExists: boolean): string {
  const unrecorded = byApproval.unrecorded > 0 ? `, ${byApproval.unrecorded} not recorded` : "";
  const shipped = `${ships} shipped (${byApproval.owner} by you, ${byApproval.reviewer} by reviewer, ${byApproval.plan} by plan approval${unrecorded})`;
  const byRec = rowFileExists ? `${wouldResolve} would have gone by recommendation` : "no by-rec rows yet";
  return `Decisions and ships: ${shipped}; ${byRec}. Nothing was answered by recommendation.`;
}
