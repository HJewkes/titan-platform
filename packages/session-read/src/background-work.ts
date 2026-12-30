import { asObject, blocks, str, type Json } from "./text.js";

/** Work a session left running. */
export interface BackgroundWork {
  agents: number;
  /** Background commands and monitors. */
  shells: number;
  /** Cron jobs still to fire, plus a pending self-scheduled wakeup. */
  loops: number;
}

interface RunningTask {
  kind: "agents" | "shells";
  /** Epoch milliseconds; Infinity when only an announcement ends it. */
  expiresAt: number;
}

const NOTIFICATION = /<task-notification>\s*<task-id>([^<]+)<\/task-id>([\s\S]*?)<\/task-notification>/g;

/** Tracks which background work the transcript records of one process started and did not end. */
export class BackgroundWorkTracker {
  private readonly tasks = new Map<string, RunningTask>();
  /** Job id to the epoch milliseconds it stops pending; Infinity for a recurring job. */
  private readonly crons = new Map<string, number>();
  private wakeupAt = 0;

  observe(record: Json): void {
    const result = asObject(record.toolUseResult);
    if (result) {
      this.observeTask(result, Date.parse(str(record, "timestamp") ?? ""));
      this.observeLoop(result);
    }
    for (const id of endedTaskIds(record)) this.tasks.delete(id);
  }

  running(now: number): BackgroundWork {
    const kinds = [...this.tasks.values()].filter((task) => task.expiresAt > now).map((task) => task.kind);
    return {
      agents: kinds.filter((kind) => kind === "agents").length,
      shells: kinds.filter((kind) => kind === "shells").length,
      loops: [...this.crons.values()].filter((until) => until > now).length + (this.wakeupAt > now ? 1 : 0),
    };
  }

  private observeTask(result: Json, at: number): void {
    const agent = result.isAsync === true ? str(result, "agentId") : null;
    if (agent) this.tasks.set(agent, { kind: "agents", expiresAt: Infinity });
    const shell = str(result, "backgroundTaskId");
    if (shell) this.tasks.set(shell, { kind: "shells", expiresAt: Infinity });
    const monitor = "timeoutMs" in result ? str(result, "taskId") : null;
    if (monitor) this.tasks.set(monitor, { kind: "shells", expiresAt: monitorExpiry(result, at) });
    // TaskStop's result. A stopped task gets no notification line.
    const stopped = str(result, "task_id");
    if (stopped && "task_type" in result) this.tasks.delete(stopped);
  }

  private observeLoop(result: Json): void {
    // ScheduleWakeup's result; a cancelled wakeup reports 0.
    if (typeof result.scheduledFor === "number") this.wakeupAt = result.scheduledFor;
    const id = str(result, "id");
    if (!id) return;
    if ("humanSchedule" in result) {
      if (result.recurring === true) this.crons.set(id, Infinity);
      // A one-shot job's firing writes no result, so its scheduled time ends it.
      else if (typeof result.nextFireAt === "number") this.crons.set(id, result.nextFireAt);
    }
    // CronDelete's result is the id alone.
    else if (Object.keys(result).length === 1) this.crons.delete(id);
  }
}

/** A monitor's expiry notice carries no status, just like its progress events, so only its deadline tells it has ended. */
function monitorExpiry(result: Json, startedAt: number): number {
  if (result.persistent === true || typeof result.timeoutMs !== "number" || Number.isNaN(startedAt)) return Infinity;
  return startedAt + result.timeoutMs;
}

/** Tasks announced as ended. A notification without a status is a monitor's event or expiry: see `monitorExpiry`. */
function endedTaskIds(record: Json): string[] {
  const text = injectedText(record);
  if (!text.startsWith("<task-notification>")) return [];
  return [...text.matchAll(NOTIFICATION)].filter(([, , body]) => body?.includes("<status>")).map(([, id]) => id ?? "");
}

/** A notification reaches the transcript queued, as a turn of its own, or attached to a running turn. */
function injectedText(record: Json): string {
  if (record.type === "queue-operation") return str(record, "content") ?? "";
  if (record.type === "attachment") return str(asObject(record.attachment), "prompt") ?? "";
  if (record.type !== "user") return "";
  const message = asObject(record.message);
  return str(message, "content") ?? str(blocks(message)[0] ?? null, "text") ?? "";
}
