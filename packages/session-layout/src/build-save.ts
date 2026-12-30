import type { ItermLayout, ItermSessionLayout, ItermTabLayout, ItermWindowLayout } from "@titan-design/agent-surface";
import type { LiveClaudeSession } from "@titan-design/session-read/live";
import { SESSION_LAYOUT_SCHEMA, sessionLayoutSchema, type SavedPane, type SavedSession, type SessionLayout, type SessionMarks } from "./schema.js";
import { approximateSplits, type SizedPane } from "./split-tree.js";

type SessionIdentity = Pick<LiveClaudeSession, "sessionId" | "cwd" | "configDir" | "name">;

/** What the caller found running in one iTerm2 session. */
export type PaneOccupant =
  | { kind: "claude"; session: SessionIdentity }
  | { kind: "agent-chat"; session: SessionIdentity; agent: string }
  | { kind: "remote" }
  | { kind: "shell"; cwd: string | null };

/** Keyed by iTerm2 session uuid. A pane with no entry is saved as a shell whose cwd is unknown. */
export type PaneOccupants = ReadonlyMap<string, PaneOccupant>;

/** Keyed by Claude session id. */
export type MarksBySession = ReadonlyMap<string, SessionMarks>;

export interface SaveInput {
  name: string;
  savedAt: Date;
  host: string;
  versions: SessionLayout["versions"];
  layout: ItermLayout;
  occupants: PaneOccupants;
  marks: MarksBySession;
  /** The config dir `claude` uses when none is set, spelled as the live sessions spell it. */
  defaultConfigDir: string;
}

const savedSession = ({ sessionId, configDir, name }: SessionIdentity, defaultConfigDir: string): SavedSession => ({
  id: sessionId,
  configDir: configDir === defaultConfigDir ? null : configDir,
  name,
});

function savedPane(pane: ItermSessionLayout, occupant: PaneOccupant | undefined, defaultConfigDir: string): SavedPane {
  const base = { profile: pane.profileName, columns: pane.columns, rows: pane.rows };
  switch (occupant?.kind) {
    case "claude":
      return { kind: "claude", cwd: occupant.session.cwd, ...base, session: savedSession(occupant.session, defaultConfigDir) };
    case "agent-chat": {
      const session = savedSession(occupant.session, defaultConfigDir);
      return { kind: "agent-chat", cwd: occupant.session.cwd, ...base, session, agent: occupant.agent };
    }
    case "remote":
      return { kind: "remote", cwd: null, ...base, title: pane.name };
    default:
      return { kind: "shell", cwd: occupant?.cwd ?? null, ...base };
  }
}

function savedTab(tab: ItermTabLayout, bounds: ItermWindowLayout["bounds"], idOf: (uuid: string) => string): SessionLayout["windows"][number]["tabs"] {
  const sized: SizedPane[] = tab.sessions.map(({ uuid, columns, rows }) => ({ id: idOf(uuid), columns, rows }));
  const root = approximateSplits(sized, bounds);
  return root === undefined ? [] : [{ selected: tab.selected, fidelity: "approximate", root }];
}

/** The save file for what is open now. Throws a `ZodError` when the input cannot make a valid one. */
export function buildSave(input: SaveInput): SessionLayout {
  const { layout, occupants, marks, defaultConfigDir } = input;
  const open = layout.windows.flatMap((window) => window.tabs.flatMap((tab) => tab.sessions));
  const ids = new Map(open.map(({ uuid }, at) => [uuid, `p${at + 1}`]));
  const idOf = (uuid: string): string => ids.get(uuid) ?? uuid;
  const panes = Object.fromEntries(open.map((pane) => [idOf(pane.uuid), savedPane(pane, occupants.get(pane.uuid), defaultConfigDir)]));
  const paneMarks = Object.entries(panes).flatMap(([id, pane]) => {
    const found = "session" in pane ? marks.get(pane.session.id) : undefined;
    return found === undefined ? [] : [[id, found] as const];
  });
  return sessionLayoutSchema.parse({
    schema: SESSION_LAYOUT_SCHEMA,
    name: input.name,
    savedAt: input.savedAt.toISOString(),
    host: input.host,
    versions: input.versions,
    windows: layout.windows.map(({ bounds, tabs }) => ({ bounds, tabs: tabs.flatMap((tab) => savedTab(tab, bounds, idOf)) })),
    panes,
    marks: Object.fromEntries(paneMarks),
  });
}
