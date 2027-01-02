import { spawnSync } from "node:child_process";
import { minimalEnv } from "@titan-design/agent-dispatch";
import { z } from "zod";

/** How long a command has to exit after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 2_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * A synchronous spawn can send only one signal, so this small parent process sends the second. It leads the command in
 * its own process group so the kill reaches the command's children, and exits itself once the grace is over, so a
 * process that left the group while holding the output pipe cannot keep the check waiting.
 */
const SUPERVISOR = `
const { spawn } = require("node:child_process");
const { writeSync } = require("node:fs");
const [timeoutMs, graceMs, bin, ...args] = process.argv.slice(1);
const child = spawn(bin, args, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
const kill = (signal) => { try { process.kill(-child.pid, signal); } catch {} };
const finish = (result) => { writeSync(3, JSON.stringify(result)); process.exit(0); };
let settle = (status, signal) => finish({ status, signal });
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.on("error", (error) => finish({ error: error.message }));
child.on("close", (status, signal) => settle(status, signal));
setTimeout(() => {
  settle = () => { kill("SIGKILL"); finish({ timedOut: true }); };
  kill("SIGTERM");
  setTimeout(settle, Number(graceMs));
}, Number(timeoutMs));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { kill("SIGKILL"); process.exit(1); });
`;

const ReportSchema = z.object({
  status: z.number().nullish(),
  signal: z.string().nullish(),
  timedOut: z.boolean().optional(),
  error: z.string().optional(),
});

interface CommandExit {
  status: number;
  stdout: string;
  stderr: string;
}

/** Runs an argv with no shell and a minimal environment; throws when it cannot start, times out or dies by a signal. */
export function supervise(bin: string, args: readonly string[], cwd: string, timeoutMs: number): CommandExit {
  const { output, error } = spawnSync(process.execPath, ["-e", SUPERVISOR, String(timeoutMs), String(KILL_GRACE_MS), bin, ...args], {
    cwd,
    env: minimalEnv(),
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  if (error) throw new Error(`${bin} could not be run: ${error.message}`);
  const [, stdout, stderr, report] = output;
  if (!report) throw new Error(`${bin} was stopped before it reported an exit: ${stderr ?? ""}`);
  const exit = ReportSchema.parse(JSON.parse(report));
  if (exit.timedOut) throw new Error(`${bin} timed out after ${timeoutMs}ms`);
  if (exit.error !== undefined) throw new Error(`${bin} could not be started: ${exit.error}`);
  if (typeof exit.status !== "number") throw new Error(`${bin} was killed by ${exit.signal ?? "a signal"}`);
  return { status: exit.status, stdout: stdout ?? "", stderr: stderr ?? "" };
}
