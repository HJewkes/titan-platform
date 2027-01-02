// The Decisions and ships log's twin answers: synthetic ships and would-resolve rows, merged by the read's own pure functions.
import type { ByRecRow } from "@titan-design/owner-queue";
import { countLog, digestLine, mergeLog, type LogRow, type ShipInput } from "../log-rows.js";
import { groupByDay, type LogView } from "../log-view.js";
import { answer, type TwinCall } from "./answers.js";
import { TWIN_NOW } from "./clock.js";

const HOUR = 3_600_000;
const iso = (hoursAgo: number): string => new Date(TWIN_NOW - hoursAgo * HOUR).toISOString();
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function ship(number: number, hoursAgo: number, approval: ShipInput["approval"], rule?: string): ShipInput {
  const ref = { repo: "orbit/relay", number, task: `OR-${number}`, initiative: "orbit-relay", url: `https://github.com/orbit/relay/pull/${number}` };
  return { ref, mergedAt: TWIN_NOW - hoursAgo * HOUR, approval, ...(rule !== undefined && { rule }) };
}

function wouldResolve(subject: ByRecRow["subject"], hoursAgo: number, rationale: string | null): ByRecRow {
  return {
    schema: "titan/auto-by-rec@1", subject, recommendation: { answer: "keep", by: "relay-builder", rationale, confidence: 0.9 }, openedAt: iso(hoursAgo + 24), resolvedAt: iso(hoursAgo),
    facts: {}, mode: "shadow", result: "would-resolve", resolver: { class: "automation", id: "auto-by-rec" },
  };
}

const SHIPS = [ship(41, 1, "unrecorded"), ship(38, 3, "reviewer"), ship(36, 6, "owner"), ship(33, 27, "plan", "plan-approval")];
const BY_REC_ROWS = [
  wouldResolve({ source: "deposit", id: "dep-ceiling", summary: "Keep the retry ceiling at 30 s?" }, 2, "No send has needed more than 12 s this week."),
  wouldResolve({ source: "round", id: "kiln-schedule-r2", summary: "Which night does the kiln run?" }, 26, null),
];
const HEADER: LogView["header"] = {
  mode: "shadow", afterHours: 24, exclude: [{ field: "category", value: "naming", note: "names stay the owner's" }], policyChangedAt: iso(50), rowFileExists: true,
};

function view(rows: LogRow[]): LogView {
  const counts = countLog(rows);
  return { header: HEADER, days: groupByDay(rows), counts, digest: digestLine(counts, true), gaps: [], readAt: new Date(TWIN_NOW).toISOString() };
}

const ALL = mergeLog({ ships: SHIPS, byRecRows: BY_REC_ROWS, dayOf });

export const LOG_ANSWERS: readonly TwinCall[] = [answer("log.list", {}, view(ALL)), answer("log.list", { days: 1 }, view(ALL.filter((row) => row.day === dayOf(TWIN_NOW))))];
