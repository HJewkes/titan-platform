import { TaskSchema, type Task } from "@titan-design/pm";
import { createRpcClient, liveSource, type LiveSourceOptions } from "@titan-design/rpc-client";
import { z } from "zod";
import { freezeActive, readPlanRecords, type EligibilityCommands, type EligibilityQuery, type PlanReadSource } from "../active-work.js";
import { evaluateEligibility, type Eligibility, type PlanView, type RankedPolicy, type RefusedTask } from "../rules.js";

/*
 * The backlog basis (owner-unblock plan 2.2): a lane's open tasks judged with no bet required. The week's selected bets
 * are still read, since a task a selected bet lists ranks above one in no bet, but a missing bet refuses nothing.
 */

interface BacklogContext {
  activeRoot: string;
  policyFor: (tasks: readonly Task[]) => Promise<RankedPolicy>;
}

const rowId = (row: unknown): string => z.object({ id: z.string() }).safeParse(row).data?.id ?? "(no id)";

/** A row that does not parse as a task is refused as unreadable, never dropped. */
function parseTasks(rows: readonly unknown[]): { tasks: Task[]; unreadable: RefusedTask[] } {
  const parsed = rows.map((row) => ({ row, task: TaskSchema.safeParse(row).data }));
  return {
    tasks: parsed.flatMap(({ task }) => task ?? []),
    unreadable: parsed.filter(({ task }) => task === undefined).map(({ row }) => ({ id: rowId(row), refusals: [{ code: "unreadable", detail: "does not parse as a pm task" }] })),
  };
}

export async function readBacklogEligibility(source: LiveSourceOptions, query: EligibilityQuery, context: BacklogContext): Promise<{ result: Eligibility; planRead: PlanReadSource }> {
  const client = createRpcClient<EligibilityCommands>(liveSource(source));
  const listArgs = { slug: query.initiative, status: "open" as const, ...(query.tag !== undefined && { tag: query.tag }) };
  const [{ tasks: rows }, { records, planRead }] = await Promise.all([client.call("task.list", listArgs), readPlanRecords(client, query, context.activeRoot)]);
  const active = await Promise.all(records.freezes.map((freeze) => freezeActive(client, freeze, query.today)));
  const bets = [...records.bets].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const plan: PlanView = { ...records, initiative: query.initiative, bets, freezes: records.freezes.filter((_, at) => active[at]), basis: "backlog" };
  const { tasks, unreadable } = parseTasks(rows);
  const result = evaluateEligibility(tasks, plan, await context.policyFor(tasks));
  return { result: { eligible: result.eligible, refused: [...result.refused, ...unreadable] }, planRead };
}
