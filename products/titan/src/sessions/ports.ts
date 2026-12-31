import { execFile } from "node:child_process";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { listAgents, type AgentRow } from "@titan-design/agent-dispatch";
import type { AppleScriptRunner } from "@titan-design/agent-surface";
import type { SessionLayout } from "@titan-design/session-layout";
import type { ProcessProbes } from "@titan-design/session-read/live";
import { realHostPorts, type ExecResult } from "../host/ports.js";

/** What `titan sessions` asks of the Mac beyond plain files; tests inject fakes. */
export interface SessionsPorts {
  /** Absent means `osascript`. */
  runAppleScript?: AppleScriptRunner;
  /** Absent means the real process table. */
  probes?: ProcessProbes;
  /** One `<pid> <tty>` line for each of these pids. Rejects when it cannot tell; a pid that no longer runs has no line. */
  listTtys: (pids: readonly number[]) => Promise<string>;
  /** One `<pid> <tty> <state> <command>` line for every process. */
  listProcesses: () => Promise<string>;
  /** One `<start> <command>` line for every process, the start in UTC as C-locale `ps -o lstart` prints it. */
  listStartTimes: () => Promise<string>;
  /** The working directory of each of these pids, as `lsof -Fn` prints it. */
  listCwds: (pids: readonly number[]) => Promise<string>;
  /** agent-chat's agents; none when it is not installed. Rejects when it is installed and cannot be asked. */
  listAgents: () => Promise<Pick<AgentRow, "name" | "sessionId">[]>;
  /** Null for a program that would not say. */
  readVersions: () => Promise<SessionLayout["versions"]>;
  /** Rejects only when launchctl cannot be started; a failure is an exit code. */
  launchctl: (args: string[]) => Promise<ExecResult>;
  sleep: (ms: number) => Promise<void>;
  /** Resolves when the user or the system asks this process to stop. */
  stopSignal: () => Promise<void>;
  hostName: () => string;
  /** The command that runs a launch plan, before the plan's path. */
  launcher: () => string[];
  now: () => Date;
}

const AGENTS_TIMEOUT_MS = 10_000;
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

const outputOf = async (command: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<string> =>
  (await execFileAsync(command, args, { env, timeout: PS_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 })).stdout;

/** lsof exits 1 when any pid has gone, and still prints the rest. */
async function listCwds(pids: readonly number[]): Promise<string> {
  try {
    return await outputOf("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-Fn"]);
  } catch (error) {
    if (error instanceof Error && "stdout" in error && typeof error.stdout === "string") return error.stdout;
    throw error;
  }
}

async function listAgentChatAgents(): Promise<Pick<AgentRow, "name" | "sessionId">[]> {
  const agentChat = await realHostPorts(process.env).which("agent-chat");
  return agentChat === null ? [] : listAgents(agentChat, AGENTS_TIMEOUT_MS);
}

async function readVersions(): Promise<SessionLayout["versions"]> {
  const versionOf = (command: string, args: readonly string[]): Promise<string | null> =>
    outputOf(command, args).then((text) => text.trim().split(" ")[0] || null, () => null);
  const [claude, iterm2] = await Promise.all([versionOf("claude", ["--version"]), versionOf("osascript", ["-e", 'tell application "iTerm2" to version'])]);
  return { claude, iterm2 };
}

/** Closing the terminal window sends SIGHUP. */
const stopSignal = (): Promise<void> =>
  new Promise((stop) => {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => stop());
  });

/** `titan-agent-launch` is the bin beside agent-surface's entry point. */
const launcher = (): string[] => [process.execPath, fileURLToPath(new URL("./bin.js", import.meta.resolve("@titan-design/agent-surface")))];

export const realSessionsPorts: SessionsPorts = {
  listTtys,
  listProcesses: () => outputOf("ps", ["-A", "-o", "pid=", "-o", "tty=", "-o", "stat=", "-o", "comm="]),
  listStartTimes: () => outputOf("ps", ["-A", "-o", "lstart=", "-o", "comm="], { ...process.env, LC_ALL: "C", TZ: "UTC" }),
  listCwds,
  listAgents: listAgentChatAgents,
  readVersions,
  launchctl: (args) => realHostPorts(process.env).exec("launchctl", args),
  sleep: async (ms) => void (await delay(ms)),
  stopSignal,
  hostName: hostname,
  launcher,
  now: () => new Date(),
};
