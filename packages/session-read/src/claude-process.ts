import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { errorCode } from "@titan-design/rpc-protocol/narrow";

/** How the live-session reader looks at a pid; injectable so a test needs no real process. */
export interface ProcessProbes {
  isAlive: (pid: number) => boolean;
  /** The executable running at `pid`, or null when it cannot be read. */
  getCommand: (pid: number) => string | null;
}

/** Claude runs as its own binary or under node; anything else is a recycled pid. */
const CLAUDE_COMMAND = /claude|node/i;

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return errorCode(error) === "EPERM";
  }
}

/**
 * On Linux `ps` reports a thread name such as `MainThread` for claude and node
 * processes, so the executable comes from argv[0] in `/proc/<pid>/cmdline`.
 */
export function procCommand(pid: number, read: (file: string) => string = (file) => readFileSync(file, "utf8")): string | null {
  try {
    return read(`/proc/${pid}/cmdline`).split("\0")[0] || null;
  } catch {
    return null;
  }
}

function psCommand(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8", timeout: 500 }).trim() || null;
  } catch {
    return null;
  }
}

export const SYSTEM_PROBES: ProcessProbes = {
  isAlive,
  getCommand: (pid) => (process.platform === "linux" ? procCommand(pid) : psCommand(pid)),
};

/** An unreadable command counts as Claude: a caller about to touch a session must not take a live one for dead. */
export function isClaudeProcess(pid: number, probes: ProcessProbes): boolean {
  if (!probes.isAlive(pid)) return false;
  const command = probes.getCommand(pid);
  return command === null || CLAUDE_COMMAND.test(path.basename(command));
}
