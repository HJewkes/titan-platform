import { promises as fs } from "node:fs";
import path from "node:path";
import { errorCode } from "@titan-design/rpc-protocol/narrow";
import { messageOf } from "./absent.js";
import { isClaudeProcess, SYSTEM_PROBES, type ProcessProbes } from "./claude-process.js";
import { asObject, str } from "./text.js";

/** One running `claude` process and the session it is on, as its pid file describes it. */
export interface LiveClaudeSession {
  sessionId: string;
  pid: number;
  cwd: string | null;
  /** The config dir whose `sessions/` held the pid file, as the caller passed it. */
  configDir: string;
  name: string | null;
  /** Claude Code's own word for where the name came from, unchecked. */
  nameSource: string | null;
  /** Claude Code's own word, undocumented and unchecked: do not read an unfamiliar value as idle. */
  status: string | null;
  /** Epoch milliseconds. */
  statusUpdatedAt: number | null;
  /** Claude Code's own words for what a `waiting` session waits on, unchecked. */
  waitingFor: string | null;
  /** When the process started, in epoch milliseconds; a resumed session gets a new one. */
  startedAt: number | null;
}

export interface ReadLiveClaudeSessionsOptions {
  /**
   * `throw` (the default) rejects with `UnreadablePidFileError`, for a caller that acts on a
   * session being dead. `skip` leaves the bad file out, for a listing.
   */
  onUnreadable?: "throw" | "skip";
  probes?: ProcessProbes;
}

/** A pid file, or a `sessions` directory, that exists but cannot say which session is live. */
export class UnreadablePidFileError extends Error {
  constructor(
    readonly file: string,
    readonly reason: string,
  ) {
    super(`${file} ${reason}`);
    this.name = "UnreadablePidFileError";
  }
}

function parsePidFile(file: string, configDir: string, raw: string): LiveClaudeSession {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new UnreadablePidFileError(file, "is not valid JSON");
  }
  const record = asObject(data);
  const pid = record?.pid;
  const sessionId = record?.sessionId;
  if (typeof pid !== "number" || typeof sessionId !== "string" || sessionId === "") {
    throw new UnreadablePidFileError(file, "has no numeric pid and non-empty string sessionId");
  }
  const { statusUpdatedAt, startedAt } = record ?? {};
  return {
    sessionId,
    pid,
    cwd: str(record, "cwd"),
    configDir,
    name: str(record, "name"),
    nameSource: str(record, "nameSource"),
    status: str(record, "status"),
    statusUpdatedAt: typeof statusUpdatedAt === "number" ? statusUpdatedAt : null,
    waitingFor: str(record, "waitingFor"),
    startedAt: typeof startedAt === "number" ? startedAt : null,
  };
}

/** A file gone between listing and reading belongs to a process that just exited: dead, not unreadable. */
async function readPidFile(file: string, configDir: string): Promise<LiveClaudeSession | null> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw new UnreadablePidFileError(file, `could not be read (${messageOf(error)})`);
  }
  return parsePidFile(file, configDir, raw);
}

/** Only ENOENT means "no sessions": a `sessions` that is not a directory is unreadable, not empty. */
async function pidFilePaths(configDir: string): Promise<string[]> {
  const dir = path.join(configDir, "sessions");
  try {
    const names = await fs.readdir(dir);
    return names.filter((name) => name.endsWith(".json")).sort().map((name) => path.join(dir, name));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw new UnreadablePidFileError(dir, `could not be listed (${messageOf(error)})`);
  }
}

async function unlessSkipped<T>(read: Promise<T>, fallback: T, skip: boolean): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (skip && error instanceof UnreadablePidFileError) return fallback;
    throw error;
  }
}

/**
 * The sessions running `claude` processes hold right now, from `<configDir>/sessions/<pid>.json`.
 *
 * Claude Code leaves that file behind when a process dies hard, so a file alone proves
 * nothing: its pid must be alive and, since pids are recycled, still look like Claude.
 */
export async function readLiveClaudeSessions(
  configDirs: readonly string[],
  { onUnreadable = "throw", probes = SYSTEM_PROBES }: ReadLiveClaudeSessionsOptions = {},
): Promise<LiveClaudeSession[]> {
  const skip = onUnreadable === "skip";
  const live: LiveClaudeSession[] = [];
  for (const configDir of configDirs) {
    for (const file of await unlessSkipped(pidFilePaths(configDir), [], skip)) {
      const session = await unlessSkipped(readPidFile(file, configDir), null, skip);
      if (session && isClaudeProcess(session.pid, probes)) live.push(session);
    }
  }
  return live;
}
