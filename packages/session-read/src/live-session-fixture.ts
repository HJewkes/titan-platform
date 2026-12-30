import type { LiveClaudeSession } from "./live-claude-sessions.js";

/**
 * Pid files and transcript lines captured from Claude Code 2.1.358 on Linux, one per state. Every id,
 * path, name, time and text is replaced; `status`, `waitingFor`, the record shapes and the harness's
 * own field names are as captured. Lines that carry no signal are left out.
 */
export interface CapturedSession {
  pidFile: Pick<LiveClaudeSession, "status" | "waitingFor" | "startedAt">;
  transcript: string[];
}

export const STARTED_AT = Date.parse("2026-01-01T10:00:00.000Z");
export const CAPTURED_NOW = Date.parse("2026-01-01T10:05:00.000Z");
const LINE_AT = "2026-01-01T10:01:00.000Z";

const line = (fields: Record<string, unknown>): string =>
  JSON.stringify({ sessionId: "00000000-0000-4000-8000-000000000001", timestamp: LINE_AT, cwd: "/example/project", ...fields });

const assistant = (content: Record<string, unknown>, fields: Record<string, unknown> = {}): string =>
  line({ type: "assistant", message: { role: "assistant", content: [content] }, ...fields });

const prompt = line({ type: "user", message: { role: "user", content: "Example prompt" }, turnOrigin: "sdk" });
export const finishedTurn = [prompt, assistant({ type: "text", text: "ok" })];
/** Written when Esc stops a turn, during a reply or during a tool call. */
export const interrupted = (suffix: "" | " for tool use" = ""): string =>
  line({
    type: "user",
    message: { role: "user", content: [{ type: "text", text: `[Request interrupted by user${suffix}]` }] },
    interruptedMessageId: "msg_example",
  });

const toolCall = (name: string, input: Record<string, unknown>): string =>
  assistant({ type: "tool_use", id: "toolu_example", name, input });

export const toolResult = (toolUseResult: Record<string, unknown>, timestamp = LINE_AT): string =>
  line({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_example", content: "Example result" }] },
    toolUseResult,
    timestamp,
  });

const pidFile = (status: string | null, waitingFor: string | null = null): CapturedSession["pidFile"] => ({
  status,
  waitingFor,
  startedAt: STARTED_AT,
});

export const TASK_RESULTS = {
  shell: { stdout: "", stderr: "", interrupted: false, backgroundTaskId: "bshell001", backgroundOutputPath: "/example/tasks/bshell001.output" },
  agent: { isAsync: true, status: "async_launched", agentId: "aagent001", description: "Example agent", prompt: "Example prompt" },
  monitor: { taskId: "bmonitor1", timeoutMs: 600_000, persistent: false },
  taskStop: { message: "Successfully stopped task: bshell001 (example)", task_id: "bshell001", task_type: "local_bash", command: "example" },
  cronCreate: { id: "c0000001", humanSchedule: "Every 30 minutes", recurring: true, durable: false, nextFireAt: CAPTURED_NOW + 60_000 },
  cronCreateOneShot: { id: "c0000002", humanSchedule: "Jan 1 at 10:06am", recurring: false, durable: false, nextFireAt: CAPTURED_NOW + 60_000 },
  cronDelete: { id: "c0000001" },
  wakeup: { scheduledFor: CAPTURED_NOW + 60_000, clampedDelaySeconds: 600, wasClamped: false, outsideLoop: true },
  wakeupStop: { scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false, stopped: true, cancelledWakeups: 1, outsideLoop: true },
};

const notificationText = (taskId: string): string =>
  `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_example</tool-use-id>\n` +
  `<output-file>/example/tasks/${taskId}.output</output-file>\n<status>completed</status>\n<summary>Example finished</summary>\n</task-notification>`;

/** Queued when a monitor times out. It carries no status, unlike every other end of a task. */
export const MONITOR_EXPIRY = line({
  type: "queue-operation",
  operation: "enqueue",
  content:
    "<task-notification>\n<task-id>bmonitor1</task-id>\n<summary>Example monitor</summary>\n" +
    "<event>[Monitor expired after 10m with no events delivered. Re-arm it if you still need the watch.]</event>\n</task-notification>",
  timestamp: "2026-01-01T10:11:00.000Z",
});
export const MONITOR_EXPIRED_AT = Date.parse("2026-01-01T10:11:00.000Z");

/** The three places a finished task is announced in a transcript. */
export const NOTIFICATIONS = {
  "queued message": (id: string) => line({ type: "queue-operation", operation: "enqueue", content: notificationText(id) }),
  "turn of its own": (id: string) =>
    line({ type: "user", message: { role: "user", content: notificationText(id) }, turnOrigin: "task_notification" }),
  "attachment to a running turn": (id: string) =>
    line({ type: "attachment", attachment: { type: "queued_command", prompt: notificationText(id) } }),
};

export const CAPTURED = {
  duringTurn: { pidFile: pidFile("busy"), transcript: [prompt] },
  permissionPrompt: {
    pidFile: pidFile("waiting", "permission prompt"),
    transcript: [prompt, toolCall("Bash", { command: "example" })],
  },
  question: {
    pidFile: pidFile("waiting", "input needed"),
    transcript: [prompt, toolCall("AskUserQuestion", { questions: [{ question: "Example?", options: [] }] })],
  },
  /** An interactive session. */
  backgroundShell: { pidFile: pidFile("shell"), transcript: [prompt, toolResult(TASK_RESULTS.shell), ...finishedTurn] },
  /** `claude -p` reports `idle`, not `shell`, with the same command still running. */
  headlessBackgroundShell: { pidFile: pidFile("idle"), transcript: [prompt, toolResult(TASK_RESULTS.shell), ...finishedTurn] },
  /** `claude -p` stays `busy` after its turn ends, until the background agent does. */
  headlessBackgroundAgent: { pidFile: pidFile("busy"), transcript: [prompt, toolResult(TASK_RESULTS.agent), ...finishedTurn] },
  apiError: {
    pidFile: pidFile("idle"),
    transcript: [
      prompt,
      assistant({ type: "text", text: "Example API error" }, { isApiErrorMessage: true, error: "model_not_found", apiErrorStatus: 404 }),
    ],
  },
  atRest: { pidFile: pidFile("idle"), transcript: finishedTurn },
  beforeFirstTurn: { pidFile: pidFile("idle"), transcript: [] },
} satisfies Record<string, CapturedSession>;
