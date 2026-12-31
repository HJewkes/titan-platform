import type { Logger } from "@titan-design/daemon";
import { readEdges } from "@titan-design/pm";
import { errorMessage } from "../narrow.js";
import { startSweep, type Sweep } from "../sweep.js";
import type { ExpiryTask, ExpiryTasks } from "./cleanup-ports.js";

const FOLLOW_UP_EXPIRY_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 28 * 86_400_000;

export const FOLLOW_UP_EXPIRY_NOTE = "Closed by the 11-12 follow-up expiry rule: a low-severity follow-up task expires 28 days after it was created.";

interface ExpiryOptions {
  now?: () => number;
  /** Prints what would close and writes nothing. */
  dryRun?: boolean;
}

/** An incident is a reproduced failure, which never ages out. */
function expired(task: ExpiryTask, nowMs: number): boolean {
  if (task.closed || task.status !== "open" || task.severity !== "low" || task.source === "incident") return false;
  if (!(task.tags ?? []).some((tag) => tag.startsWith("follow-up:"))) return false;
  return nowMs - Date.parse(task.created) > RETENTION_MS;
}

/** Ids are matched bare across initiatives, so a collision keeps a task rather than closing one that is still needed. */
function neededIds(tasks: readonly ExpiryTask[]): Set<string> {
  const edges = tasks.filter((task) => !task.closed).map((task) => readEdges(task));
  return new Set(edges.flatMap(({ parent, dep }) => (parent === null ? dep : [parent, ...dep])));
}

/** The keys (`slug/ID`) it closed, or on a dry run would close. */
export async function expireFollowUps(ports: ExpiryTasks, log: Logger, { now = Date.now, dryRun = false }: ExpiryOptions = {}): Promise<string[]> {
  const tasks = await ports.everyTask();
  const needed = neededIds(tasks);
  const nowMs = now();
  const due = tasks.filter((task) => expired(task, nowMs) && !needed.has(task.id));
  if (dryRun) {
    const ids = due.map(({ slug, id }) => `${slug}/${id}`);
    log.info({ ids, count: ids.length }, "follow-up expiry dry run");
    return ids;
  }
  return closeAll(ports, due, log);
}

/** The note goes first, so no task is closed without saying why; a failure leaves the rest to close. */
async function closeAll(ports: ExpiryTasks, due: readonly ExpiryTask[], log: Logger): Promise<string[]> {
  const closed: string[] = [];
  for (const { slug, id } of due) {
    try {
      await ports.appendNote(slug, id, FOLLOW_UP_EXPIRY_NOTE);
      await ports.done(slug, id);
      closed.push(`${slug}/${id}`);
    } catch (error) {
      log.warn({ task: `${slug}/${id}`, err: errorMessage(error) }, "could not expire a follow-up task; the next sweep tries again");
    }
  }
  if (closed.length > 0) log.info({ ids: closed, count: closed.length }, "expired low follow-up tasks");
  return closed;
}

export interface FollowUpExpiryOptions {
  /** Closes low follow-up tasks older than 28 days, once a day; absent means serve closes none. */
  followUpExpiry?: ExpiryTasks;
}

/** Sweeps once at start, since serve restarts more often than daily, then once a day. */
export function startFollowUpExpirySweep(ports: ExpiryTasks | undefined, log: Logger, now: () => number = Date.now): Sweep | undefined {
  if (ports === undefined) return undefined;
  const sweep = startSweep(async () => void (await expireFollowUps(ports, log, { now })), FOLLOW_UP_EXPIRY_MS, "follow-up expiry sweep", log);
  void sweep.tick();
  return sweep;
}
