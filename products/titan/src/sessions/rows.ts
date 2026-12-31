import type { MarksStore, SessionMarks } from "@titan-design/session-layout";
import { classifyLiveSession, type LiveClaudeSession, type LiveSessionClass, type LiveSessionState } from "@titan-design/session-read/live";
import { locatePanes, type Pane } from "./panes.js";
import { repoLabel } from "./repo-label.js";
import { byText, groupLabel, inManualOrder } from "./row-facts.js";
import type { SessionsHost } from "./snapshot.js";
import { transcriptLines } from "./transcripts.js";

export interface SessionRow extends LiveSessionClass {
  sessionId: string;
  configDir: string;
  pid: number;
  name: string | null;
  cwd: string | null;
  /** The git repo of `cwd`, which stands in for a group the user has not set. */
  repo: string | null;
  marks: SessionMarks;
  /** When the status last changed, else when the process started, in epoch milliseconds. */
  since: number | null;
  pane: Pane;
}

const AT_REST: ReadonlySet<LiveSessionState> = new Set(["done", "error", "idle"]);

/** Without its transcript, a session at rest may equally have finished or failed. */
export const stateWithoutTranscript = (state: LiveSessionState): LiveSessionState => (AT_REST.has(state) ? "unknown" : state);

function classify(session: LiveClaudeSession, now: Date): LiveSessionClass {
  const transcript = transcriptLines(session);
  const read = classifyLiveSession(session, { transcript: transcript ?? [], now: now.getTime() });
  return transcript === null ? { ...read, state: stateWithoutTranscript(read.state) } : read;
}

interface FoundFacts {
  reading: LiveSessionClass;
  marks: SessionMarks;
  pane: Pane;
}

export function sessionRow(session: LiveClaudeSession, { reading: { state, background }, marks, pane }: FoundFacts): SessionRow {
  const { sessionId, configDir, pid, name, cwd, statusUpdatedAt, startedAt } = session;
  return { sessionId, configDir, pid, name, cwd, state, background, repo: repoLabel(cwd), marks, since: statusUpdatedAt ?? startedAt, pane };
}

const inDisplayOrder = (a: SessionRow, b: SessionRow): number => byText(groupLabel(a), groupLabel(b)) || inManualOrder(a, b);

export async function sessionRows(live: readonly LiveClaudeSession[], store: MarksStore, host: SessionsHost): Promise<SessionRow[]> {
  const paneOf = await locatePanes(live, host);
  const now = host.ports.now();
  const rows = live.map((session) => sessionRow(session, { reading: classify(session, now), marks: store.get(session), pane: paneOf(session) }));
  return rows.sort(inDisplayOrder);
}
