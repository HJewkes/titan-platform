import type { ClosedSession, SessionMarks } from "@titan-design/session-layout";
import { repoLabel } from "./repo-label.js";
import { backgroundBadge, groupLabel } from "./row-facts.js";
import type { SessionRow } from "./rows.js";
import { clean, formatAge, table } from "./text.js";

const title = (name: string | null, starred: boolean): string => `${starred ? "★ " : ""}${name ?? "-"}`;
const tagList = (tags: readonly string[]): string => tags.map((tag) => `#${tag}`).join(" ");

export function renderRows(rows: readonly SessionRow[], now: Date): string {
  const cells = rows.map((row) => [
    row.state,
    backgroundBadge(row.background),
    title(row.name, row.marks.starred),
    groupLabel(row) ?? "",
    tagList(row.marks.tags),
    row.since === null ? "" : formatAge(now.getTime() - row.since),
    row.pane.state,
    row.sessionId,
  ]);
  return table(["STATUS", "BACKGROUND", "NAME", "GROUP", "TAGS", "AGE", "PANE", "SESSION"], cells);
}

export function renderClosed(closed: readonly ClosedSession[], marksOf: (session: ClosedSession) => SessionMarks, now: Date): string {
  const cells = closed.map((session) => {
    const marks = marksOf(session);
    const group = groupLabel({ marks, repo: repoLabel(session.cwd) }) ?? "";
    return [formatAge(now.getTime() - session.closedAt.getTime()), title(session.name, marks.starred), group, tagList(marks.tags), session.sessionId];
  });
  return table(["CLOSED", "NAME", "GROUP", "TAGS", "SESSION"], cells);
}

export function renderMarks(name: string | null, { group, order, starred, colour, note, tags }: SessionMarks): string {
  const lines = [
    `group: ${group ?? "-"}`,
    `order: ${order ?? "-"}`,
    `star: ${starred ? "yes" : "no"}`,
    `colour: ${colour ?? "-"}`,
    `note: ${note || "-"}`,
    `tags: ${tagList(tags) || "-"}`,
  ];
  return [name ?? "unnamed session", ...lines].map((line) => `${clean(line)}\n`).join("");
}
