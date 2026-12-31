import { basename } from "node:path";
import type { ItermLayout } from "@titan-design/agent-surface";
import type { PaneOccupant } from "@titan-design/session-layout";
import type { LiveClaudeSession } from "@titan-design/session-read/live";
import { SessionsRefused } from "./find-session.js";
import type { SessionsPorts } from "./ports.js";

interface TerminalProcess {
  pid: number;
  tty: string;
  foreground: boolean;
  command: string;
}

const REMOTE_COMMANDS = new Set(["ssh", "autossh", "mosh", "mosh-client", "et", "tmux"]);
const SHELL_COMMANDS = new Set(["zsh", "bash", "fish", "sh", "dash", "ksh", "tcsh", "nu"]);

function parseProcesses(listing: string): TerminalProcess[] {
  const rows = [...listing.matchAll(/^\s*(\d+)\s+(tty\S+|pts\/\S+)\s+(\S+)\s+(.+?)\s*$/gm)];
  return rows.map(([, pid, tty, state = "", command = ""]) => ({
    pid: Number(pid),
    tty: `/dev/${tty}`,
    foreground: state.includes("+"),
    // A login shell's name starts with a dash.
    command: basename(command).replace(/^-/, ""),
  }));
}

/** Pid to directory, from lsof's one-field-per-line output. */
function parseCwds(listing: string): Map<number, string> {
  const cwds = new Map<number, string>();
  let pid = NaN;
  for (const line of listing.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    if (line.startsWith("n/")) cwds.set(pid, line.slice(1));
  }
  return cwds;
}

async function shellCwds(shells: readonly TerminalProcess[], ports: SessionsPorts): Promise<Map<number, string>> {
  if (shells.length === 0) return new Map();
  // A shell's directory is a convenience, so a save goes ahead without it.
  return parseCwds(await ports.listCwds(shells.map(({ pid }) => pid)).catch(() => ""));
}

async function listProcesses(ports: SessionsPorts): Promise<TerminalProcess[]> {
  try {
    return parseProcesses(await ports.listProcesses());
  } catch {
    throw new SessionsRefused("could not list what runs in each pane, so nothing was saved");
  }
}

export interface FoundOccupants {
  /** Keyed by iTerm2 session uuid. */
  occupants: Map<string, PaneOccupant>;
  /** Running sessions that no pane shows, such as one inside tmux. */
  unplaced: LiveClaudeSession[];
}

/** What runs in each pane, matched by tty. */
export async function findOccupants(
  layout: ItermLayout,
  live: readonly LiveClaudeSession[],
  agents: ReadonlyMap<string, string>,
  ports: SessionsPorts,
): Promise<FoundOccupants> {
  const processes = await listProcesses(ports);
  const ttyOf = new Map(processes.map(({ pid, tty }) => [pid, tty]));
  const shells = new Map(processes.filter(({ command }) => SHELL_COMMANDS.has(command)).map((shell) => [shell.tty, shell]));
  const cwds = await shellCwds([...shells.values()], ports);
  const placed = new Set<LiveClaudeSession>();
  const occupantOf = (tty: string): PaneOccupant => {
    const session = live.find(({ pid }) => ttyOf.get(pid) === tty);
    if (session !== undefined) {
      placed.add(session);
      const agent = agents.get(session.sessionId.toLowerCase());
      return agent === undefined ? { kind: "claude", session } : { kind: "agent-chat", session, agent };
    }
    const remote = processes.some((process) => process.tty === tty && process.foreground && REMOTE_COMMANDS.has(process.command));
    return remote ? { kind: "remote" } : { kind: "shell", cwd: cwds.get(shells.get(tty)?.pid ?? NaN) ?? null };
  };
  const panes = layout.windows.flatMap(({ tabs }) => tabs.flatMap(({ sessions }) => sessions));
  const occupants = new Map(panes.map(({ uuid, tty }) => [uuid, occupantOf(tty)]));
  return { occupants, unplaced: live.filter((session) => !placed.has(session)) };
}
