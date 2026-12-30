import type { MarksStore, SessionMarks } from "@titan-design/session-layout";
import { classifyLiveSession, type LiveClaudeSession, type LiveSessionClass } from "@titan-design/session-read/live";
import { locatePanes, type Pane } from "./panes.js";
import { repoLabel } from "./repo-label.js";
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

export const groupLabel = ({ marks, repo }: Pick<SessionRow, "marks" | "repo">): string | null => marks.group ?? repo;

const byText = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b);

/** Infinity minus itself is NaN, so two rows without an order compare as equal first. */
const byOrder = (a: number | null, b: number | null): number => (a === b ? 0 : (a ?? Infinity) - (b ?? Infinity));

const inDisplayOrder = (a: SessionRow, b: SessionRow): number =>
  byText(groupLabel(a), groupLabel(b)) ||
  byOrder(a.marks.order, b.marks.order) ||
  Number(b.marks.starred) - Number(a.marks.starred) ||
  byText(a.name, b.name) ||
  a.pid - b.pid;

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

/** Every word must match. `#tag` matches one whole tag; any other word is looked for in the row's text. */
export function matchesFilter(row: SessionRow, filter: string): boolean {
  const { note, tags } = row.marks;
  const text = [row.name, groupLabel(row), row.cwd, row.state, note, ...tags].join("\n").toLowerCase();
  const exactTags = new Set(tags.map((tag) => `#${tag.toLowerCase()}`));
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => (word.startsWith("#") ? exactTags.has(word) : text.includes(word)));
}
