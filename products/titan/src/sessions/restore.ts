import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  openItermLayout,
  SurfaceRefused,
  type ItermLayoutNode,
  type LaunchPlan,
  type OpenedItermLayout,
  type SavedItermLayout,
} from "@titan-design/agent-surface";
import {
  planRestore,
  type LayoutNode,
  type PaneFacts,
  type RestoreOptions,
  type RestorePlan,
  type SavedPane,
  type SessionLayout,
  type SkippedPane,
} from "@titan-design/session-layout";
import { SessionsRefused } from "./find-session.js";
import { dropLaunch, launcherFor, launchPlan, pruneLaunches, startingSessions, writeLaunch } from "./launch-files.js";
import { itermAccess } from "./panes.js";
import { liveSessions, type SessionsHost } from "./snapshot.js";
import { hasTranscript } from "./transcripts.js";

/** The account `claude` uses when `CLAUDE_CONFIG_DIR` is unset, spelled as the live sessions spell it. */
export const defaultConfigDir = ({ home }: SessionsHost): string => resolve(join(home, ".claude"));

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

function factsOf(pane: SavedPane, host: SessionsHost): PaneFacts {
  const cwdExists = pane.cwd !== null && isDirectory(pane.cwd);
  if (!("session" in pane)) return { cwdExists };
  const configDir = pane.session.configDir ?? defaultConfigDir(host);
  return {
    cwdExists,
    configDirExists: isDirectory(configDir),
    transcriptExists: hasTranscript({ configDir, sessionId: pane.session.id, cwd: pane.cwd }),
  };
}

export const restoreFacts = (save: SessionLayout, host: SessionsHost): Map<string, PaneFacts> =>
  new Map(Object.entries(save.panes).map(([id, pane]) => [id, factsOf(pane, host)]));

/** A save made with --skip-agent-check may list agents as plain sessions. */
function withAgents(save: SessionLayout, agents: ReadonlyMap<string, string>): SessionLayout {
  const relabel = (pane: SavedPane): SavedPane => {
    const agent = pane.kind === "claude" ? agents.get(pane.session.id.toLowerCase()) : undefined;
    return pane.kind === "claude" && agent !== undefined ? { ...pane, kind: "agent-chat", agent } : pane;
  };
  return { ...save, panes: Object.fromEntries(Object.entries(save.panes).map(([id, pane]) => [id, relabel(pane)])) };
}

/** Reads what is running and on disk, and writes nothing. Null `agents` means the roster is unavailable, so no session is resumed. */
export async function planFor(
  save: SessionLayout,
  agents: ReadonlyMap<string, string> | null,
  options: RestoreOptions,
  host: SessionsHost,
): Promise<RestorePlan> {
  // An account this shell does not list may still be running one of the saved sessions.
  const configDirs = Object.values(save.panes).flatMap((pane) => ("session" in pane ? (pane.session.configDir ?? []) : []));
  const starting = startingSessions(host);
  const live = await liveSessions(host, configDirs);
  const taken = [...live, ...[...starting].map((sessionId) => ({ sessionId }))];
  const plan = planRestore(
    withAgents(save, agents ?? new Map()),
    { live: taken, panes: restoreFacts(save, host) },
    { ...options, agentsUnknown: agents === null },
  );
  const running = new Set(live.map(({ sessionId }) => sessionId.toLowerCase()));
  const explained = (skipped: SkippedPane): SkippedPane => {
    const pane = save.panes[skipped.pane];
    if (skipped.reason !== "live" || pane === undefined || !("session" in pane) || running.has(pane.session.id.toLowerCase())) return skipped;
    return { ...skipped, detail: `session ${pane.session.id} was opened less than a minute ago` };
  };
  return { ...plan, skipped: plan.skipped.map(explained) };
}

function itermLayout({ windows, launches }: RestorePlan): SavedItermLayout {
  const node = (saved: LayoutNode): ItermLayoutNode => {
    if ("split" in saved) return { split: saved.split, children: saved.children.map(node) };
    const profileName = launches.get(saved.pane)?.profile;
    return { pane: saved.pane, ...(profileName ? { profileName } : {}) };
  };
  return { windows: windows.map(({ bounds, tabs }) => ({ bounds, tabs: tabs.map(({ selected, root }) => ({ selected, root: node(root) })) })) };
}

/** Opens the plan in new windows, once. An `unknown` pane keeps its launch file, because it may still be reading it. */
export async function openPlan(plan: RestorePlan, options: { fork: boolean }, host: SessionsHost): Promise<OpenedItermLayout> {
  pruneLaunches(host);
  const launches = new Map<string, LaunchPlan>([...plan.launches].map(([pane, launch]) => [pane, launchPlan(launch, options, host)]));
  for (const launch of launches.values()) writeLaunch(host, launch);
  const drop = (pane: string): void => {
    const launch = launches.get(pane);
    if (launch !== undefined) dropLaunch(host, launch);
  };
  try {
    const result = await openItermLayout(itermLayout(plan), launches, launcherFor(host), itermAccess(host));
    for (const { pane } of result.failed) drop(pane);
    return result;
  } catch (error) {
    if (!(error instanceof SurfaceRefused)) throw error;
    for (const pane of launches.keys()) drop(pane);
    throw new SessionsRefused("could not ask iTerm2 to open a window, so nothing was opened; is it running?");
  }
}
