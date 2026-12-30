import { asObject, blocks, str, type Json } from "./text.js";

/** Work a session left running. */
export interface BackgroundWork {
  agents: number;
  /** Background commands and monitors. */
  shells: number;
  /** Recurring cron jobs, plus a pending self-scheduled wakeup. */
  loops: number;
}

type TaskKind = "agents" | "shells";

const NOTIFICATION = /<task-notification>\s*<task-id>([^<]+)<\/task-id>([\s\S]*?)<\/task-notification>/g;

/** Tracks which background work the transcript records of one process started and did not end. */
export class BackgroundWorkTracker {
  private readonly tasks = new Map<string, TaskKind>();
  private readonly crons = new Set<string>();
  private wakeupAt = 0;

  observe(record: Json): void {
    const result = asObject(record.toolUseResult);
    if (result) {
      this.observeTask(result);
      this.observeLoop(result);
    }
    for (const id of endedTaskIds(record)) this.tasks.delete(id);
  }

  running(now: number): BackgroundWork {
    const kinds = [...this.tasks.values()];
    return {
      agents: kinds.filter((kind) => kind === "agents").length,
      shells: kinds.filter((kind) => kind === "shells").length,
      loops: this.crons.size + (this.wakeupAt > now ? 1 : 0),
    };
  }

  private observeTask(result: Json): void {
    const agent = result.isAsync === true ? str(result, "agentId") : null;
    if (agent) this.tasks.set(agent, "agents");
    const monitor = "timeoutMs" in result ? str(result, "taskId") : null;
    const shell = str(result, "backgroundTaskId") ?? monitor;
    if (shell) this.tasks.set(shell, "shells");
    // TaskStop's result. A stopped task gets no notification line.
    const stopped = str(result, "task_id");
    if (stopped && "task_type" in result) this.tasks.delete(stopped);
  }

  private observeLoop(result: Json): void {
    // ScheduleWakeup's result; a cancelled wakeup reports 0.
    if (typeof result.scheduledFor === "number") this.wakeupAt = result.scheduledFor;
    const id = str(result, "id");
    if (!id) return;
    if (result.recurring === true && "humanSchedule" in result) this.crons.add(id);
    // CronDelete's result is the id alone.
    else if (Object.keys(result).length === 1) this.crons.delete(id);
  }
}

/** A monitor event is a notification without a status: its task is still running. */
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
