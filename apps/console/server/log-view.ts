/**
 * `log.list` (TP-7334): the PRs Shepherd merged and the questions a by-rec sweep would have resolved, newest first by day,
 * under the by-rec policy's header. It only reads, and an unreadable source is a gap line beside the rest.
 */
import { z } from "zod";
import { byRecPolicySchema } from "@titan-design/owner-queue";
import { readByRecPolicy, readByRecRows } from "./by-rec-log.js";
import { DEFAULT_DAY_START, dayWindow, type DayWindow } from "./coord-day.js";
import { countLog, digestLine, logCounts, logRow, mergeLog, type LogRow, type ShipInput } from "./log-rows.js";
import { readCommand } from "./owner-guard.js";
import type { ShepherdSource } from "./shepherd.js";
import { mergedFacts, mergedRunsInWindow, mergeTimesOf, type FinishedRow } from "./shipped.js";

export interface LogSource {
  /** The console state dir, which holds the by-rec policy file and the row file. */
  stateDir: string;
  dayStart?: string;
  now?: () => number;
}

const DEFAULT_LOG_DAYS = 3;
const MAX_LOG_DAYS = 30;

const logView = z.object({
  header: z.object({
    ...byRecPolicySchema.pick({ mode: true, afterHours: true, exclude: true }).shape,
    /** When the policy file was last written; null when there is none and the defaults hold. */
    policyChangedAt: z.string().nullable(),
    /** False until a sweep has written its first row. */
    rowFileExists: z.boolean(),
  }),
  days: z.array(z.object({ date: z.string(), rows: z.array(logRow) })),
  counts: logCounts,
  digest: z.string(),
  gaps: z.array(z.string()),
  readAt: z.string(),
});
export type LogView = z.output<typeof logView>;

type Shepherd = Pick<ShepherdSource, "list" | "timeline">;

async function readShips(shepherd: Shepherd, window: DayWindow): Promise<{ ships: ShipInput[]; gaps: string[] }> {
  let finished: FinishedRow[];
  try {
    finished = await shepherd.list("finished");
  } catch (error) {
    return { ships: [], gaps: [`ships: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const facts = await mergedFacts(shepherd, finished, window);
  const merged = mergedRunsInWindow(finished, window, mergeTimesOf(facts));
  const ships = merged.map(({ row, ref }): ShipInput => {
    const known = facts.get(row.runId);
    return { ref, mergedAt: known?.landedAt ?? Date.parse(row.phaseSince), ...(known?.approval ?? { approval: "unrecorded" }) };
  });
  const unread = merged.filter(({ row }) => !facts.has(row.runId)).length;
  return { ships, gaps: unread === 0 ? [] : [`ships: ${unread} timeline(s) could not be read, so how those PRs were approved is not shown`] };
}

/** Steps back a day start at a time, so a clock change inside the window moves no edge. */
function windowOf(now: number, dayStart: string, days: number): DayWindow {
  const today = dayWindow(now, dayStart);
  let { from } = today;
  for (let back = 1; back < days; back++) from = dayWindow(from - 1, dayStart).from;
  return { ...today, from };
}

export function groupByDay(rows: readonly LogRow[]): LogView["days"] {
  const days = new Map<string, LogRow[]>();
  for (const row of rows) days.set(row.day, [...(days.get(row.day) ?? []), row]);
  return [...days].map(([date, dayRows]) => ({ date, rows: dayRows }));
}

export async function readLog(shepherd: Shepherd, source: LogSource, days: number = DEFAULT_LOG_DAYS): Promise<LogView> {
  const now = (source.now ?? Date.now)();
  const dayStart = source.dayStart ?? DEFAULT_DAY_START;
  const window = windowOf(now, dayStart, days);
  const [{ policy, changedAt, gaps: policyGaps }, shipped, byRec] = await Promise.all([readByRecPolicy(source.stateDir), readShips(shepherd, window), readByRecRows(source.stateDir)]);
  const inWindow = byRec.rows.filter(({ resolvedAt }) => Date.parse(resolvedAt) >= window.from && Date.parse(resolvedAt) < window.to);
  const rows = mergeLog({ ships: shipped.ships, byRecRows: inWindow, dayOf: (ms) => dayWindow(ms, dayStart).date });
  const counts = countLog(rows);
  return {
    header: { mode: policy.mode, afterHours: policy.afterHours, exclude: policy.exclude, policyChangedAt: changedAt, rowFileExists: byRec.fileExists },
    days: groupByDay(rows),
    counts,
    digest: digestLine(counts, byRec.fileExists),
    gaps: [...policyGaps, ...shipped.gaps, ...byRec.gaps],
    readAt: new Date(now).toISOString(),
  };
}

export function logCommands(shepherd: ShepherdSource, source: LogSource) {
  return {
    "log.list": readCommand({
      name: "log.list",
      description:
        "Merged PRs with how each was approved, and the questions auto-by-rec would have resolved in shadow, newest first by day; with counts, a one-line digest, and the by-rec policy's mode, wait, exclusions and last change",
      args: z.object({ days: z.number().int().min(1).max(MAX_LOG_DAYS).optional().describe(`days back, today included; ${DEFAULT_LOG_DAYS} when left out`) }),
      result: logView,
      run: ({ days }) => readLog(shepherd, source, days),
    }),
  };
}
