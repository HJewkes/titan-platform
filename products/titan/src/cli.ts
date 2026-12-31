import { homedir } from "node:os";
import { resolve } from "node:path";
import { Command, CommanderError } from "commander";
import { registerConfig, type ReportPorts } from "./config/report.js";
import { registerHealth } from "./health/cli-health.js";
import { registerHeartbeat } from "./heartbeat/cli-heartbeat.js";
import { registerHost } from "./host/cli-host.js";
import { realHostPorts, type HostPorts } from "./host/ports.js";
import type { UnitWriter } from "./host/services/install.js";
import { registerSessions } from "./sessions/cli-sessions.js";
import { realSessionsPorts, type SessionsPorts } from "./sessions/ports.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
  /** The titan bin's absolute path; `bin.ts` passes its own. */
  titanBin?: string;
  /** Process and file access for `titan host`; tests inject fakes. */
  hostPorts?: HostPorts;
  writeUnit?: UnitWriter;
  /** File access and the HTTP client for `titan config report`; tests inject fakes. */
  reportPorts?: ReportPorts;
  fetch?: typeof fetch;
  /** iTerm2, process table and clock access for `titan sessions`; tests inject fakes. */
  sessionsPorts?: SessionsPorts;
}

const defaultIo: CliIo = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) };

const EXIT_USAGE = 64;
const EXIT_SOFTWARE = 70;

/** Builds the titan program and runs it once. Returns the exit code. */
export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  let exitCode = 0;
  const program = new Command().name("titan").description("The titan host CLI").exitOverride();
  program.configureOutput({ writeOut: io.stdout, writeErr: io.stderr });
  const env = io.env ?? process.env;
  const shared = {
    stdout: io.stdout,
    env,
    home: io.home ?? homedir(),
    platform: io.platform ?? process.platform,
    setExitCode: (code: number) => (exitCode = code),
  };
  const titanBin = io.titanBin ?? resolve(process.argv[1] ?? "titan");
  registerHealth(program, { ...shared, stderr: io.stderr, titanBin });
  registerHost(program, { ...shared, stderr: io.stderr, titanBin, ports: io.hostPorts ?? realHostPorts(env), writeUnit: io.writeUnit });
  registerHeartbeat(program, { ...shared, stderr: io.stderr, titanBin });
  registerConfig(program, { ...shared, stderr: io.stderr, reportPorts: io.reportPorts, fetch: io.fetch });
  registerSessions(program, { ...shared, stderr: io.stderr, titanBin, ports: io.sessionsPorts ?? realSessionsPorts });
  try {
    await program.parseAsync(argv, { from: "user" });
  } catch (err) {
    if (err instanceof CommanderError) return err.code === "commander.helpDisplayed" ? 0 : EXIT_USAGE;
    io.stderr(`titan: ${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT_SOFTWARE;
  }
  return exitCode;
}
