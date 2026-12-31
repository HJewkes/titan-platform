// The panel page bundles this module for the browser, so it imports nothing from Node-side modules but types.
import { backgroundBadge, byText, groupLabel, inManualOrder, matchesFilter } from "../row-facts.js";
import type { SessionRow } from "../rows.js";
import { sessionIdSchema, type PanelClosed, type PanelSession, type PanelState } from "./contract.js";

/** Most urgent first. `unseen-done` finished after the user last looked at it. */
const URGENCY = ["needs-you", "error", "unseen-done", "unknown", "working", "done", "idle"] as const;

type PanelStatus = (typeof URGENCY)[number];

export interface PanelOptions {
  groupBy: "project" | "status";
  sort: "urgency" | "manual";
  filter: string;
}

export interface PanelEntry {
  /** Unique in one view: two processes can run the same session. */
  key: string;
  session: PanelSession;
  status: PanelStatus;
  badge: string;
  /** Listed sessions of the same group that were forked from this one. */
  forks: PanelEntry[];
}

interface PanelGroup {
  /** A project name or a status; null for sessions with no project. */
  label: string | null;
  entries: PanelEntry[];
}

interface ClosedEntry {
  session: PanelClosed;
  group: string | null;
  /** For the user to copy; null when the id is not one that is safe in a shell. */
  resumeCommand: string | null;
}

export interface PanelView {
  groups: PanelGroup[];
  closed: ClosedEntry[];
}

/** The wire form of a row. Its pane's UUID stays behind, because no request may name a pane. */
export function panelSession(row: SessionRow, seen: Pick<PanelSession, "restedAt" | "lookedAt" | "predecessors">): PanelSession {
  return { ...row, ...seen, pane: row.pane.state };
}

function statusOf({ state, restedAt, since, lookedAt }: PanelSession): PanelStatus {
  if (state !== "done") return state;
  const finishedAt = restedAt ?? since ?? Infinity;
  return (lookedAt ?? -Infinity) < finishedAt ? "unseen-done" : "done";
}

const urgencyOf = (session: PanelSession): number => URGENCY.indexOf(statusOf(session));

type Compare = (a: PanelSession, b: PanelSession) => number;

const inUrgencyOrder: Compare = (a, b) => urgencyOf(a) - urgencyOf(b) || inManualOrder(a, b);

type Parents = ReadonlyMap<PanelSession, PanelSession>;

function descendsFrom(session: PanelSession, ancestor: PanelSession, parents: Parents): boolean {
  for (let at: PanelSession | undefined = session; at !== undefined; at = parents.get(at)) if (at === ancestor) return true;
  return false;
}

/** Each fork's nearest listed predecessor. One that would close a cycle is passed over, so every session stays reachable. */
function parentsOf(sessions: readonly PanelSession[]): Parents {
  const parents = new Map<PanelSession, PanelSession>();
  for (const session of sessions) {
    const parent = session.predecessors
      .flatMap((id) => sessions.filter((other) => other.sessionId === id && other.configDir === session.configDir))
      .find((candidate) => !descendsFrom(candidate, session, parents));
    if (parent !== undefined) parents.set(session, parent);
  }
  return parents;
}

const mostUrgent = ({ session, forks }: PanelEntry): number => Math.min(urgencyOf(session), ...forks.map(mostUrgent));

/** A fork that needs the user lifts the whole tree it is drawn in. */
const byTreeUrgency = (a: PanelEntry, b: PanelEntry): number => mostUrgent(a) - mostUrgent(b) || inUrgencyOrder(a.session, b.session);

function forkTree(sessions: readonly PanelSession[], sort: PanelOptions["sort"]): PanelEntry[] {
  const parents = parentsOf(sessions);
  const inOrder = sort === "urgency" ? byTreeUrgency : (a: PanelEntry, b: PanelEntry) => inManualOrder(a.session, b.session);
  const entriesUnder = (parent: PanelSession | undefined): PanelEntry[] =>
    sessions.filter((session) => parents.get(session) === parent).map(entryOf).sort(inOrder);
  const entryOf = (session: PanelSession): PanelEntry => ({
    key: JSON.stringify([session.configDir, session.sessionId, session.pid]),
    session,
    status: statusOf(session),
    badge: backgroundBadge(session.background),
    forks: entriesUnder(session),
  });
  return entriesUnder(undefined);
}

function groupsOf(sessions: readonly PanelSession[], { groupBy, sort }: PanelOptions): PanelGroup[] {
  const members = new Map<string | null, PanelSession[]>();
  for (const session of sessions) {
    const label = groupBy === "status" ? statusOf(session) : groupLabel(session);
    members.set(label, [...(members.get(label) ?? []), session]);
  }
  const groups = [...members].map(([label, group]) => ({ label, entries: forkTree(group, sort), urgency: Math.min(...group.map(urgencyOf)) }));
  const byUrgency = groupBy === "status" || sort === "urgency";
  groups.sort((a, b) => (byUrgency ? a.urgency - b.urgency : 0) || byText(a.label, b.label));
  return groups.map(({ label, entries }) => ({ label, entries }));
}

const closedEntry = (session: PanelClosed): ClosedEntry => ({
  session,
  group: groupLabel(session),
  resumeCommand: sessionIdSchema.safeParse(session.sessionId).success ? `titan sessions resume ${session.sessionId}` : null,
});

/** What the panel draws. Filtering comes first, so a fork whose parent is filtered out moves up. */
export function panelView({ sessions, closed }: Pick<PanelState, "sessions" | "closed">, options: PanelOptions): PanelView {
  return {
    groups: groupsOf(sessions.filter((session) => matchesFilter(session, options.filter)), options),
    closed: closed.filter((session) => matchesFilter({ ...session, state: "closed" }, options.filter)).map(closedEntry),
  };
}
