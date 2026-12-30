import { BackgroundWorkTracker, type BackgroundWork } from "./background-work.js";
import type { LiveClaudeSession } from "./live-claude-sessions.js";
import { asObject, str, type Json } from "./text.js";

/**
 * `done` is at rest after a finished turn, `error` at rest after a turn an API error ended, and
 * `idle` at rest with no turn seen. `unknown` is a status nobody has captured from a real session.
 */
export type LiveSessionState = "needs-you" | "working" | "done" | "error" | "idle" | "unknown";

export interface LiveSessionClass {
  state: LiveSessionState;
  background: BackgroundWork;
}

export interface ClassifyLiveSessionOptions {
  /**
   * The session's raw transcript JSONL lines. The pid file says `idle` after a finished turn, an API
   * error and no turn alike, so without these a session at rest reads `idle`.
   */
  transcript?: Iterable<string>;
  /** Epoch milliseconds, to tell a pending wakeup or monitor from a past one. */
  now?: number;
}

type RestState = Extract<LiveSessionState, "done" | "error" | "idle">;

const WAITS_ON_USER: ReadonlySet<string | null> = new Set(["permission prompt", "input needed"]);

/** Every value here has a fixture captured from a real session; add one before adding a value. */
function stateOf(session: Pick<LiveClaudeSession, "status" | "waitingFor">, atRest: RestState): LiveSessionState {
  switch (session.status) {
    case "busy":
      return "working";
    case "waiting":
      return WAITS_ON_USER.has(session.waitingFor) ? "needs-you" : "unknown";
    case "idle":
    case "shell":
      return atRest;
    default:
      return "unknown";
  }
}

/** Skips the parse for lines that cannot matter: transcripts run to many megabytes. */
function parseRelevant(raw: string): Json | null {
  if (!raw.includes('"assistant"') && !raw.includes('"toolUseResult"') && !raw.includes("<task-notification>")) return null;
  try {
    return asObject(JSON.parse(raw));
  } catch {
    // The live process may be halfway through writing its last line.
    return null;
  }
}

/** Background work dies with its process, so a resumed session does not inherit any. */
function isFromThisProcess(record: Json, startedAt: number | null): boolean {
  if (startedAt === null) return true;
  return !(Date.parse(str(record, "timestamp") ?? "") < startedAt);
}

/** Classifies one live session from its pid file and, when given, its transcript. */
export function classifyLiveSession(
  session: Pick<LiveClaudeSession, "status" | "waitingFor" | "startedAt">,
  { transcript = [], now = Date.now() }: ClassifyLiveSessionOptions = {},
): LiveSessionClass {
  const tracker = new BackgroundWorkTracker();
  let atRest: RestState = "idle";
  for (const raw of transcript) {
    const record = parseRelevant(raw);
    if (!record) continue;
    if (record.type === "assistant") atRest = record.isApiErrorMessage === true ? "error" : "done";
    if (isFromThisProcess(record, session.startedAt)) tracker.observe(record);
  }
  const background = tracker.running(now);
  // `shell` is Claude Code's own report of a running one; the transcript may be absent or behind.
  if (session.status === "shell") background.shells = Math.max(background.shells, 1);
  return { state: stateOf(session, atRest), background };
}
