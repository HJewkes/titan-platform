import { mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Launcher, LaunchPlan } from "@titan-design/agent-surface";
import type { PaneLaunch } from "@titan-design/session-layout";
import { errorCode } from "@titan-design/rpc-protocol/narrow";
import { dataDir } from "./on-mac.js";
import type { SessionsHost } from "./snapshot.js";
import { clean } from "./text.js";

/** Claude Code writes its pid file a moment after it starts; until then only the launch file shows the session was opened. */
const STARTING_MS = 60_000;
const KEEP_MS = 24 * 60 * 60_000;
const PLAN_FILE = "plan.json";

const launchesDir = (host: SessionsHost): string => join(dataDir(host), "launches");
const launchDir = (host: SessionsHost, id: string): string => join(launchesDir(host), id);

/** The one fixed command every pane runs; what to start is in the file it names. */
export const launcherFor = (host: SessionsHost): Launcher => ({
  argv: (id) => [...host.ports.launcher(), join(launchDir(host, id), PLAN_FILE)],
  relaunchPath: (id) => join(launchDir(host, id), "relaunch"),
});

const SAY_THEN_SHELL = 'printf "%s\\n" "$1"; exec "$2" -l';

function commandOf(launch: PaneLaunch, fork: boolean, { env }: SessionsHost): Pick<LaunchPlan, "bin" | "args" | "title"> {
  if (launch.kind === "resume") {
    const { id, name } = launch.session;
    return { bin: "claude", args: ["--resume", id, ...(fork ? ["--fork-session"] : [])], title: clean(name ?? id) };
  }
  const shell = env.SHELL?.startsWith("/") ? env.SHELL : "/bin/zsh";
  if (launch.was === undefined) return { bin: shell, args: ["-l"], title: "shell" };
  const was = clean(launch.was);
  return { bin: "/bin/sh", args: ["-c", SAY_THEN_SHELL, "sh", `This pane was connected elsewhere: ${was}`, shell], title: was };
}

/** Each saved value is its own argument, variable or directory here, so no shell ever reads one as code. */
export function launchPlan(launch: PaneLaunch, { fork }: { fork: boolean }, host: SessionsHost): LaunchPlan {
  const configDir = launch.kind === "resume" ? launch.session.configDir : null;
  const claims = launch.kind === "resume" && !fork;
  return {
    agentId: claims ? launch.session.id.toLowerCase() : `new-${randomUUID()}`,
    ...commandOf(launch, fork, host),
    cwd: launch.cwd ?? host.home,
    ...(configDir === null ? { env: {}, unsetEnv: ["CLAUDE_CONFIG_DIR"] } : { env: { CLAUDE_CONFIG_DIR: configDir } }),
    surface: "iterm-window",
  };
}

export function writeLaunch(host: SessionsHost, plan: LaunchPlan): void {
  const dir = launchDir(host, plan.agentId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, PLAN_FILE);
  writeFileSync(file, JSON.stringify(plan), { mode: 0o600 });
  const now = host.ports.now();
  utimesSync(file, now, now);
}

export const dropLaunch = (host: SessionsHost, { agentId }: LaunchPlan): void =>
  rmSync(launchDir(host, agentId), { recursive: true, force: true });

function launchAges(host: SessionsHost): { id: string; age: number }[] {
  let ids: string[];
  try {
    ids = readdirSync(launchesDir(host));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  const now = host.ports.now().getTime();
  return ids.flatMap((id) => {
    const written = statSync(join(launchDir(host, id), PLAN_FILE), { throwIfNoEntry: false });
    return written === undefined ? [] : [{ id, age: now - written.mtimeMs }];
  });
}

/** Lower-case ids of the sessions opened in the last minute, which may not show as running yet. */
export const startingSessions = (host: SessionsHost): Set<string> =>
  new Set(launchAges(host).filter(({ age }) => age < STARTING_MS).map(({ id }) => id));

/** A launch file is read once, when its pane opens. */
export function pruneLaunches(host: SessionsHost): void {
  for (const { id, age } of launchAges(host)) if (age > KEEP_MS) rmSync(launchDir(host, id), { recursive: true, force: true });
}
