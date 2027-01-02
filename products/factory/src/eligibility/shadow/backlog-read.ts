import type { Task } from "@titan-design/pm";
import { createRpcClient, liveSource, type LiveSourceOptions } from "@titan-design/rpc-client";
import { judge, planView, readPlanRecords, type EligibilityCommands, type EligibilityQuery, type PlanReadSource } from "../active-work.js";
import type { Eligibility, RankedPolicy } from "../rules.js";

/*
 * The backlog basis (owner-unblock plan 2.2): a lane's open tasks judged with no bet required. The week's selected bets
 * are still read, since a task a selected bet lists ranks above one in no bet, but a missing bet refuses nothing.
 */

interface BacklogContext {
  activeRoot: string;
  policyFor: (tasks: readonly Task[]) => Promise<RankedPolicy>;
}

export async function readBacklogEligibility(source: LiveSourceOptions, query: EligibilityQuery, context: BacklogContext): Promise<{ result: Eligibility; planRead: PlanReadSource }> {
  const client = createRpcClient<EligibilityCommands>(liveSource(source));
  const listArgs = { slug: query.initiative, status: "open" as const, ...(query.tag !== undefined && { tag: query.tag }) };
  const [{ tasks: rows }, { records, planRead }] = await Promise.all([client.call("task.list", listArgs), readPlanRecords(client, query, context.activeRoot)]);
  const plan = await planView(client, query, records, "backlog");
  return { result: await judge(rows, plan, context.policyFor), planRead };
}
