import { readItermLayout, type AppleScriptRunner, type ItermLayout } from "@titan-design/agent-surface";
import type { LiveClaudeSession } from "@titan-design/session-read/live";
import type { SessionsHost } from "./snapshot.js";

/** `none` is an answer: no iTerm2 pane shows it. `unknown` means iTerm2 or `ps` could not be asked. */
export type Pane = { state: "open"; uuid: string } | { state: "none" } | { state: "unknown" };

interface ItermAccess {
  platform: NodeJS.Platform;
  runAppleScript?: AppleScriptRunner;
}

export const itermAccess = ({ platform, ports: { runAppleScript } }: SessionsHost): ItermAccess => ({
  platform,
  ...(runAppleScript ? { runAppleScript } : {}),
});

/** Pid to device path. A process with no terminal is left out. */
function parseTtys(listing: string): Map<number, string> {
  const rows = [...listing.matchAll(/^\s*(\d+)\s+(tty\S+)\s*$/gm)];
  return new Map(rows.map(([, pid, tty]) => [Number(pid), `/dev/${tty}`]));
}

const uuidsByTty = ({ windows }: ItermLayout): Map<string, string> =>
  new Map(windows.flatMap(({ tabs }) => tabs.flatMap(({ sessions }) => sessions.map(({ tty, uuid }) => [tty, uuid] as const))));

async function ttysOf(sessions: readonly LiveClaudeSession[], { ports }: SessionsHost): Promise<Map<number, string> | undefined> {
  try {
    return parseTtys(await ports.listTtys(sessions.map(({ pid }) => pid)));
  } catch {
    return undefined;
  }
}

/** Finds the pane each session runs in, by tty. */
export async function locatePanes(sessions: readonly LiveClaudeSession[], host: SessionsHost): Promise<(session: LiveClaudeSession) => Pane> {
  if (sessions.length === 0) return () => ({ state: "none" });
  const [layout, ttys] = await Promise.all([readItermLayout(itermAccess(host)), ttysOf(sessions, host)]);
  if (layout === undefined || ttys === undefined) return () => ({ state: "unknown" });
  const uuids = uuidsByTty(layout);
  return ({ pid }) => {
    const uuid = uuids.get(ttys.get(pid) ?? "no tty");
    return uuid === undefined ? { state: "none" } : { state: "open", uuid };
  };
}
