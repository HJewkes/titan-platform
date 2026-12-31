import { readItermLayout } from "@titan-design/agent-surface";
import { buildSave, type MarksStore, type SessionLayout, type SessionMarks } from "@titan-design/session-layout";
import type { LiveClaudeSession } from "@titan-design/session-read/live";
import { agentsBySession } from "./agents.js";
import { SessionsRefused } from "./find-session.js";
import { findOccupants } from "./occupants.js";
import { warn, withStore, type SessionsIo } from "./on-mac.js";
import { itermAccess } from "./panes.js";
import { defaultConfigDir } from "./restore.js";
import { syncStore } from "./snapshot.js";

interface CaptureOptions {
  skipAgentCheck: boolean;
  /** What the human can do when the agent roster is unavailable. */
  rosterHint: string;
}

/** Keyed by session id. A session nobody marked has no entry. */
function marksOf(store: MarksStore, live: readonly LiveClaudeSession[]): Map<string, SessionMarks> {
  const isLive = (configDir: string, id: string): boolean => live.some((session) => session.sessionId === id && session.configDir === configDir);
  return new Map(store.list().flatMap(({ configDir, sessionId, marks }) => (isLive(configDir, sessionId) ? [[sessionId, marks]] : [])));
}

export const sessionCount = ({ panes }: SessionLayout): number => Object.values(panes).filter((pane) => "session" in pane).length;

/** The save for what is open now, not yet written. Refuses when any part of the answer is missing. */
export async function captureLayout(name: string, { skipAgentCheck, rosterHint }: CaptureOptions, io: SessionsIo): Promise<SessionLayout> {
  const { live, marks } = await withStore(io, async (store) => {
    const running = await syncStore(store, io);
    return { live: running, marks: marksOf(store, running) };
  });
  const layout = await readItermLayout(itermAccess(io));
  if (layout === undefined) throw new SessionsRefused("could not ask iTerm2 what is open, so nothing was saved");
  const agents = await agentsBySession(io, skipAgentCheck);
  const { occupants, unplaced } = await findOccupants(layout, live, agents ?? new Map(), io.ports);
  if (agents === null && unplaced.length < live.length) {
    throw new SessionsRefused(`agent roster unavailable, so an agent could be saved as a plain session; nothing was saved; ${rosterHint}`);
  }
  if (occupants.size === 0) throw new SessionsRefused("iTerm2 has no open pane, so nothing was saved");
  for (const session of unplaced) warn(io, `not saved, because no iTerm2 pane shows it: ${session.name ?? "unnamed session"} (${session.sessionId})`);
  const [versions, savedAt, host] = [await io.ports.readVersions(), io.ports.now(), io.ports.hostName()];
  return buildSave({ name, savedAt, host, versions, layout, occupants, marks, defaultConfigDir: defaultConfigDir(io) });
}
