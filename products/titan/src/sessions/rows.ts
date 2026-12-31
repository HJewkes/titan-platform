import type { MarksStore, SessionMarks } from "@titan-design/session-layout";
import { classifyLiveSession, type LiveClaudeSession, type LiveSessionClass } from "@titan-design/session-read/live";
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

function classify(session: LiveClaudeSession, now: Date): LiveSessionClass {
  const transcript = transcriptLines(session);
  const read = classifyLiveSession(session, { transcript: transcript ?? [], now: now.getTime() });
  // Without its transcript, a session at rest may equally have finished or failed.
  return transcript === null && read.state === "idle" ? { ...read, state: "unknown" } : read;
}

const inDisplayOrder = (a: SessionRow, b: SessionRow): number => byText(groupLabel(a), groupLabel(b)) || inManualOrder(a, b);

export async function sessionRows(live: readonly LiveClaudeSession[], store: MarksStore, host: SessionsHost): Promise<SessionRow[]> {
  const paneOf = await locatePanes(live, host);
  const now = host.ports.now();
  const rows = live.map((session) => {
    const { sessionId, configDir, pid, name, cwd, statusUpdatedAt, startedAt } = session;
    const since = statusUpdatedAt ?? startedAt;
    return { sessionId, configDir, pid, name, cwd, ...classify(session, now), repo: repoLabel(cwd), marks: store.get(session), since, pane: paneOf(session) };
  });
  return rows.sort(inDisplayOrder);
}
