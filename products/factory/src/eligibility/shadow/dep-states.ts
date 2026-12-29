import { readEdges, type Task } from "@titan-design/pm";
import { createRpcClient, liveSource, type LiveSourceOptions } from "@titan-design/rpc-client";
import { z } from "zod";
import { archivedTasks } from "../../shepherd/task-archive.js";
import type { DepState } from "../intake.js";

type DepCommands = { "task.list": { args: { all_initiatives: true; id: string; status: "all" | "closed" }; result: { tasks: unknown[] } } };

/** Only what places a row, so a task that fails the full schema still counts as filed. */
const DepRows = z.array(z.object({ id: z.string(), slug: z.string() }));

/**
 * What active-work shows each dep of these tasks to be, looked up by id across every initiative. An id it lists nowhere
 * is closed only when its archived file exists, since listings omit the archive; any other has no entry, which refuses
 * its task. `task.list --unblocked` is not used: a daemon older than that filter ignores it and lists every task.
 */
export async function readDepStates(source: LiveSourceOptions, activeRoot: string, tasks: readonly Task[]): Promise<ReadonlyMap<string, DepState>> {
  const ids = new Set(tasks.flatMap((task) => readEdges(task).dep));
  const states = new Map<string, DepState>();
  if (ids.size === 0) return states;
  const client = createRpcClient<DepCommands>(liveSource(source));
  const list = async (status: "all" | "closed") => DepRows.parse((await client.call("task.list", { all_initiatives: true, id: [...ids].join(","), status })).tasks);
  const [filed, closed] = await Promise.all([list("all"), list("closed")]);
  const closedKeys = new Set(closed.map(({ slug, id }) => `${slug}/${id}`));
  for (const { slug, id } of filed) states.set(id, closedKeys.has(`${slug}/${id}`) && states.get(id) !== "open" ? "closed" : "open");
  if ([...ids].every((id) => states.has(id))) return states;
  // Read after the listing, so a dep archived in between is still found.
  for (const { id } of (await archivedTasks(activeRoot)) ?? []) if (ids.has(id) && !states.has(id)) states.set(id, "closed");
  return states;
}
