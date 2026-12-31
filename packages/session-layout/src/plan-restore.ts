import type { LiveClaudeSession } from "@titan-design/session-read/live";
import type { LayoutNode, SavedPane, SavedSession, SessionLayout } from "./schema.js";

/** What the caller found on disk for one saved pane. Anything left out counts as not there. */
export interface PaneFacts {
  cwdExists?: boolean;
  /** Under the account the session was saved with, not any account. */
  transcriptExists?: boolean;
  /** Not consulted for a session saved under the default account. */
  configDirExists?: boolean;
}

export interface RestoreFacts {
  /** Read these strictly: a live session missing from the list would be resumed a second time. */
  live: readonly Pick<LiveClaudeSession, "sessionId">[];
  /** Keyed by saved pane id. */
  panes: ReadonlyMap<string, PaneFacts>;
}

export type SkipReason =
  | "live"
  | "repeated-session"
  | "agent-chat"
  | "agents-unknown"
  | "missing-account"
  | "missing-transcript"
  | "missing-cwd"
  | "shell";

export interface SkippedPane {
  pane: string;
  reason: SkipReason;
  /** One sentence for the human. */
  detail: string;
  /** A command that brings the pane back another way. */
  command?: string;
}

export interface RestoreOptions {
  /** Plan plain shells and remote panes too. A shell has no identity, so each restore would open it again. Default true. */
  shells?: boolean;
  /** Nobody could say which sessions are agent-chat's, so resume none: a bare resume would run an agent's conversation twice. */
  agentsUnknown?: boolean;
}

interface PaneShape {
  profile: string;
  columns: number;
  rows: number;
}

export type PaneLaunch =
  | (PaneShape & { kind: "resume"; cwd: string; session: SavedSession })
  /** `was` is the title of a remote pane, which only a human can reconnect. */
  | (PaneShape & { kind: "shell"; cwd: string | null; was?: string });

export interface PlannedTab {
  selected: boolean;
  root: LayoutNode;
}

export interface PlannedWindow {
  bounds: SessionLayout["windows"][number]["bounds"];
  tabs: PlannedTab[];
}

export interface RestorePlan {
  /** Holds only panes in `launches`; a tab or window left with none is dropped. */
  windows: PlannedWindow[];
  /** Keyed by saved pane id. */
  launches: Map<string, PaneLaunch>;
  skipped: SkippedPane[];
}

type Verdict = { launch: PaneLaunch } | { skip: Omit<SkippedPane, "pane"> };

const skip = (reason: SkipReason, detail: string, command?: string): Verdict => ({
  skip: { reason, detail, ...(command === undefined ? {} : { command }) },
});

/** What already has a claim on a session, whichever pane of the save shows it. */
type Holder = "live" | "planned" | { agent: string };

type SessionPane = Extract<SavedPane, { session: SavedSession }>;

const withoutShells = (verdict: Verdict): Verdict => {
  if ("skip" in verdict || verdict.launch.kind !== "shell") return verdict;
  const { was } = verdict.launch;
  return skip("shell", was === undefined ? "plain shells were not asked for" : `the remote pane "${was}" would open as a plain shell, and those were not asked for`);
};

const shapeOf = ({ profile, columns, rows }: SavedPane): PaneShape => ({ profile, columns, rows });

function judgeSession(pane: SessionPane, facts: PaneFacts, taken: ReadonlyMap<string, Holder>, agentsUnknown: boolean): Verdict {
  const { session, cwd } = pane;
  const holder = taken.get(session.id.toLowerCase());
  if (holder === "live") return skip("live", `session ${session.id} is already running`);
  if (holder === "planned") return skip("repeated-session", `session ${session.id} is already planned for another pane`);
  if (holder !== undefined) {
    return skip("agent-chat", `${holder.agent} is an agent-chat agent, which only agent-chat can resume`, `agent-chat agent resume ${holder.agent}`);
  }
  if (agentsUnknown) return skip("agents-unknown", "agent roster unavailable");
  if (session.configDir !== null && !facts.configDirExists) return skip("missing-account", `account directory ${session.configDir} is gone`);
  if (!facts.transcriptExists) return skip("missing-transcript", `session ${session.id} has no transcript on disk`);
  if (cwd === null) return skip("missing-cwd", "the working directory was not known when this was saved");
  if (!facts.cwdExists) return skip("missing-cwd", `working directory ${cwd} is gone`);
  return { launch: { kind: "resume", ...shapeOf(pane), cwd, session } };
}

function judge(pane: SavedPane, facts: PaneFacts, taken: ReadonlyMap<string, Holder>, agentsUnknown: boolean): Verdict {
  if ("session" in pane) return judgeSession(pane, facts, taken, agentsUnknown);
  if (pane.cwd !== null && !facts.cwdExists) return skip("missing-cwd", `working directory ${pane.cwd} is gone`);
  return { launch: { kind: "shell", ...shapeOf(pane), cwd: pane.cwd, ...(pane.kind === "remote" ? { was: pane.title } : {}) } };
}

/** The tree without the panes that will not open; a split left with one child becomes that child. */
function prune(node: LayoutNode, opens: (pane: string) => boolean): LayoutNode | undefined {
  if ("pane" in node) return opens(node.pane) ? node : undefined;
  const children = node.children.flatMap((child) => prune(child, opens) ?? []);
  return children.length > 1 ? { split: node.split, children } : children[0];
}

/** Claims known before any pane is judged, so a rule about a session holds in every pane showing it. */
function claims(save: SessionLayout, live: RestoreFacts["live"]): Map<string, Holder> {
  const agents = Object.values(save.panes).flatMap((pane) =>
    pane.kind === "agent-chat" ? [[pane.session.id.toLowerCase(), { agent: pane.agent }] as const] : [],
  );
  return new Map<string, Holder>([...agents, ...live.map(({ sessionId }) => [sessionId.toLowerCase(), "live"] as const)]);
}

/** Which panes of a save to open, and why each of the others is left out. Opens nothing itself. */
export function planRestore(
  save: SessionLayout,
  facts: RestoreFacts,
  { shells = true, agentsUnknown = false }: RestoreOptions = {},
): RestorePlan {
  const taken = claims(save, facts.live);
  const launches: RestorePlan["launches"] = new Map();
  const skipped: SkippedPane[] = [];
  for (const [id, pane] of Object.entries(save.panes)) {
    const judged = judge(pane, facts.panes.get(id) ?? {}, taken, agentsUnknown);
    const verdict = shells ? judged : withoutShells(judged);
    if ("skip" in verdict) {
      skipped.push({ pane: id, ...verdict.skip });
      continue;
    }
    launches.set(id, verdict.launch);
    if (verdict.launch.kind === "resume") taken.set(verdict.launch.session.id.toLowerCase(), "planned");
  }
  const windows = save.windows.map(({ bounds, tabs }) => ({
    bounds,
    tabs: tabs.flatMap(({ selected, root }) => {
      const left = prune(root, (pane) => launches.has(pane));
      return left === undefined ? [] : [{ selected, root: left }];
    }),
  }));
  return { windows: windows.filter(({ tabs }) => tabs.length > 0), launches, skipped };
}
