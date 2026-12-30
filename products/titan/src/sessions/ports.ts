import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AppleScriptRunner } from "@titan-design/agent-surface";
import type { ProcessProbes } from "@titan-design/session-read/live";

/** What `titan sessions` asks of the Mac beyond plain files; tests inject fakes. */
export interface SessionsPorts {
  /** Absent means `osascript`. */
  runAppleScript?: AppleScriptRunner;
  /** Absent means the real process table. */
  probes?: ProcessProbes;
  /** One `<pid> <tty>` line for each of these pids. Rejects when it cannot tell; a pid that no longer runs has no line. */
  listTtys: (pids: readonly number[]) => Promise<string>;
  now: () => Date;
}

const PS_TIMEOUT_MS = 5_000;
const execFileAsync = promisify(execFile);

/** One `-o` per column: in `pid=,tty=` everything after the first `=` is that column's header. */
async function listTtys(pids: readonly number[]): Promise<string> {
  try {
    return (await execFileAsync("ps", ["-o", "pid=", "-o", "tty=", "-p", pids.join(",")], { timeout: PS_TIMEOUT_MS })).stdout;
  } catch (error) {
    // ps exits 1 without a complaint when a pid no longer runs, which is an answer.
    if (!(error instanceof Error && "code" in error && "stdout" in error && "stderr" in error)) throw error;
    if (error.code === 1 && error.stderr === "" && typeof error.stdout === "string") return error.stdout;
    throw error;
  }
}

export const realSessionsPorts: SessionsPorts = { listTtys, now: () => new Date() };
