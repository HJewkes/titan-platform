import { BackgroundWorkTracker, type BackgroundWork } from "./background-work.js";
import type { LiveClaudeSession } from "./live-claude-sessions.js";
import { asObject, blocks, str, type Json } from "./text.js";

/**
 * `done` is at rest after a finished turn, `error` at rest after a turn an API error ended, and
 * `idle` at rest after an interrupted turn or with no turn seen from this process.
 * `unknown` is a status nobody has captured from a real session.
 */
export type LiveSessionState = "needs-you" | "working" | "done" | "error" | "idle" | "unknown";

export interface LiveSessionClass {
  state: LiveSessionState;
  background: BackgroundWork;
}

export interface LiveSessionReading extends LiveSessionClass {
  /**
   * Epoch milliseconds of the transcript record that put the session at rest, or null when it is not
   * at rest or no turn was seen. Unlike `statusUpdatedAt`, it does not move when background work ends.
   */
  restedAt: number | null;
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

const INTERRUPT = "[Request interrupted by user";

/** Skips the parse for lines that cannot matter: transcripts run to many megabytes. */
function parseRelevant(raw: string): Json | null {
  const markers = ['"assistant"', '"toolUseResult"', "<task-notification>", INTERRUPT];
  if (!markers.some((marker) => raw.includes(marker))) return null;
  try {
    return asObject(JSON.parse(raw));
  } catch {
    // The live process may be halfway through writing its last line.
    return null;
  }
}

/** Only the record's own text counts: a tool result may quote the marker. */
function isInterrupt(record: Json): boolean {
  if (record.type !== "user") return false;
  return str(blocks(asObject(record.message))[0] ?? null, "text")?.startsWith(INTERRUPT) === true;
}

/** The at-rest state a record sets, or null when it sets none. */
function restStateAfter(record: Json): RestState | null {
  if (isInterrupt(record)) return "idle";
  if (record.type !== "assistant") return null;
  return record.isApiErrorMessage === true ? "error" : "done";
}

/** A resumed session inherits neither the background work nor the last result of the process before it. */
function isFromThisProcess(record: Json, startedAt: number | null): boolean {
  if (startedAt === null) return true;
  return !(Date.parse(str(record, "timestamp") ?? "") < startedAt);
}

/**
 * Classifies one live process's session from transcript lines handed over as they are appended, so a
 * poller parses each line once. The caller owns the read offset and must hold back a partial last
 * line: a line that does not parse is dropped for good.
 *
 * One classifier serves one `startedAt`. When the pid file shows another, make a new one and feed it
 * the transcript from the top; it skips what the old process wrote.
 */
export class LiveSessionClassifier {
  private readonly tracker = new BackgroundWorkTracker();
  private atRest: RestState = "idle";
  private restedAt: number | null = null;

  constructor(readonly startedAt: number | null) {}

  /** Takes only lines not handed over before, in transcript order. */
  observe(lines: Iterable<string>): void {
    for (const raw of lines) {
      const record = parseRelevant(raw);
      if (!record || !isFromThisProcess(record, this.startedAt)) continue;
      this.observeRest(record);
      this.tracker.observe(record);
    }
  }

  /** Classifies from the lines so far and the pid file as it reads now. */
  read(session: Pick<LiveClaudeSession, "status" | "waitingFor">, now: number = Date.now()): LiveSessionReading {
    const background = this.tracker.running(now);
    // `shell` is Claude Code's own report of a running one; the transcript may be absent or behind.
    if (session.status === "shell") background.shells = Math.max(background.shells, 1);
    const state = stateOf(session, this.atRest);
    return { state, background, restedAt: state === this.atRest ? this.restedAt : null };
  }

  private observeRest(record: Json): void {
    const next = restStateAfter(record);
    if (next === null) return;
    this.atRest = next;
    const at = Date.parse(str(record, "timestamp") ?? "");
    this.restedAt = Number.isNaN(at) ? null : at;
  }
}

/** Classifies one live session from its pid file and, when given, its whole transcript. */
export function classifyLiveSession(
  session: Pick<LiveClaudeSession, "status" | "waitingFor" | "startedAt">,
  { transcript = [], now }: ClassifyLiveSessionOptions = {},
): LiveSessionClass {
  const classifier = new LiveSessionClassifier(session.startedAt);
  classifier.observe(transcript);
  const { state, background } = classifier.read(session, now);
  return { state, background };
}
