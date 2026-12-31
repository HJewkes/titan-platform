import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { CONFIG_DIRS_ENV, PROFILE_ROOT_ENV } from "@titan-design/anthropic-account/node";
import { servicePath, stableNodePath } from "@titan-design/daemon/service";
import { renderLaunchAgentPlist } from "@titan-design/service-supervisor";
import { SessionsRefused } from "./find-session.js";
import { dataDir, warn, type SessionsIo } from "./on-mac.js";

const LABEL = "dev.hjewkes.titan-sessions-autosave";
const AGENT_CHAT = "agent-chat";
const UNLOAD_POLLS = 40;
const POLL_MS = 250;
/** launchd only appends to a job's log, so each run replaces the last run's output itself. `exec` keeps titan's exit code. */
const LOG_LAST_RUN = 'umask 077; exec "$@" >"$0" 2>&1';

const domain = (): string => `gui/${process.getuid?.() ?? 0}`;
const target = (): string => `${domain()}/${LABEL}`;
const plistFile = ({ home }: SessionsIo): string => join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
const logFile = (io: SessionsIo): string => join(dataDir(io), "autosave.log");

/** The path as found, not resolved: the PATH entry must be the directory that holds this name. */
const findOnPath = (name: string, { env }: SessionsIo): string | undefined =>
  (env.PATH ?? "").split(":").filter(isAbsolute).map((dir) => join(dir, name)).find((file) => existsSync(file));

/** launchd starts a job with almost no environment, so what decides which accounts and agents are seen is copied in. */
function jobEnvironment(nodePath: string, io: SessionsIo): Record<string, string> {
  const { path, missing } = servicePath((name) => findOnPath(name, io), nodePath, [AGENT_CHAT, "claude"]);
  if (missing.includes(AGENT_CHAT)) {
    warn(io, "agent-chat is not on PATH, so scheduled saves cannot tell its agents from plain sessions; if you use it, put it on PATH and install again");
  }
  const accounts = [CONFIG_DIRS_ENV, PROFILE_ROOT_ENV].flatMap((name): [string, string][] => (io.env[name] ? [[name, io.env[name]]] : []));
  return { PATH: path, ...Object.fromEntries(accounts) };
}

function renderAgent(minutes: number, io: SessionsIo): string {
  const nodePath = stableNodePath(process.execPath);
  return renderLaunchAgentPlist({
    label: LABEL,
    description: "Save the open iTerm2 layout",
    argv: ["/bin/sh", "-c", LOG_LAST_RUN, logFile(io), nodePath, io.titanBin, "sessions", "autosave"],
    environment: jobEnvironment(nodePath, io),
    stdoutPath: "/dev/null",
    stderrPath: "/dev/null",
    // Exit 1 means there was nothing to save, so only the interval may start the next run.
    restart: "never",
    launchdStartInterval: minutes * 60,
  });
}

const isLoaded = async ({ ports }: SessionsIo): Promise<boolean> => (await ports.launchctl(["print", target()])).code === 0;

/** Bootout returns before launchd lets go of the label, and a bootstrap in that moment fails. */
async function unload(io: SessionsIo): Promise<void> {
  const { code, stderr } = await io.ports.launchctl(["bootout", target()]);
  for (let poll = 0; poll < UNLOAD_POLLS; poll++) {
    if (!(await isLoaded(io))) return;
    await io.ports.sleep(POLL_MS);
  }
  throw new SessionsRefused(`launchd still holds ${LABEL} after launchctl bootout: ${stderr.trim() || `exit ${code}`}`);
}

export async function installAutosaveAgent(minutes: number, io: SessionsIo): Promise<void> {
  const file = plistFile(io);
  const wanted = renderAgent(minutes, io);
  const schedule = `every ${minutes === 1 ? "minute" : `${minutes} minutes`}`;
  const loaded = await isLoaded(io);
  if (loaded && existsSync(file) && readFileSync(file, "utf8") === wanted) return io.stdout(`Already installed: autosave runs ${schedule}.\n`);
  if (loaded) await unload(io);
  mkdirSync(dataDir(io), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, wanted);
  const { code, stderr } = await io.ports.launchctl(["bootstrap", domain(), file]);
  if (code !== 0) throw new SessionsRefused(`wrote ${file}, but launchctl bootstrap failed: ${stderr.trim() || `exit ${code}`}`);
  io.stdout(`Installed: autosave runs ${schedule}, starting now.\nAgent: ${file}\nOutput of the last run: ${logFile(io)}\n`);
}

export async function uninstallAutosaveAgent(io: SessionsIo): Promise<void> {
  const file = plistFile(io);
  const loaded = await isLoaded(io);
  if (!loaded && !existsSync(file)) return io.stdout("Autosave was not installed.\n");
  if (loaded) await unload(io);
  rmSync(file, { force: true });
  io.stdout(`Uninstalled: autosave no longer runs by itself. Removed ${file}\n`);
}
