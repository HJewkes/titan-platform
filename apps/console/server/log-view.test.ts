import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ByRecRow } from "@titan-design/owner-queue";
import { readLog, type LogView } from "./log-view.js";
import { mergeTimes } from "./shipped.js";
import { dayWindow } from "./coord-day.js";
import type { ShepherdSource } from "./shepherd.js";

type WatchRow = Awaited<ReturnType<ShepherdSource["list"]>>[number];

const POLICY_FILE = "auto-by-rec-policy.json";
const ROWS_FILE = "auto-by-rec.jsonl";
/** Local wall-clock times, so the day edges hold in any timezone. */
const at = (local: string): string => new Date(`2031-03-${local}`).toISOString();
const NOW = Date.parse(at("05T20:00:00"));

const REVIEWED = [{ kind: "verdict", verdict: "MERGE" }, { kind: "step", stepId: "merge", status: "done" }];

const merged = (pr: number, since: string, runId = `run-${pr}`): WatchRow => ({
  repo: "orbit/relay", pr, branch: `b-${pr}`, runId, task: `orbit-relay/OR-${pr}`, phase: "done", headSha: null, phaseSince: at(since),
  nextAction: "none", pendingGate: null, held: null, stalled: null, outcome: { kind: "merged" },
});

/** Every run landed when its phase flipped, on a reviewer's verdict; a PR in `unread` has a timeline that fails. */
function fakeShepherd(rows: WatchRow[], unread: number[] = []): { source: Pick<ShepherdSource, "list" | "timeline">; timelines: number[] } {
  const timelines: number[] = [];
  return {
    timelines,
    source: {
      list: async () => rows,
      timeline: async (_repo, pr) => {
        timelines.push(pr);
        if (unread.includes(pr)) throw new Error("timeline down");
        const row = rows.find((each) => each.pr === pr)!;
        return { row, entries: [...REVIEWED, { kind: "step", stepId: "sh-landed", completedAt: row.phaseSince }] };
      },
    },
  };
}

const byRec = (id: string, resolvedAt: string, result: ByRecRow["result"] = "would-resolve"): ByRecRow => ({
  schema: "titan/auto-by-rec@1", subject: { source: "deposit", id }, recommendation: { answer: "keep", by: "builder", rationale: "it holds", confidence: null },
  openedAt: at("03T08:00:00"), resolvedAt: at(resolvedAt), facts: {}, mode: "shadow", result, resolver: { class: "automation", id: "auto-by-rec" },
});

let stateDir: string;
beforeEach(async () => {
  stateDir = await mkdtemp(path.join(tmpdir(), "console-log-"));
});
afterEach(() => rm(stateDir, { recursive: true, force: true }));

const writeRows = (...lines: (ByRecRow | string)[]): Promise<void> =>
  writeFile(path.join(stateDir, ROWS_FILE), lines.map((line) => `${typeof line === "string" ? line : JSON.stringify(line)}\n`).join(""));
const read = (shepherd: Pick<ShepherdSource, "list" | "timeline">, days?: number): Promise<LogView> => readLog(shepherd, { stateDir, now: () => NOW }, days);
const keysByDay = (view: LogView) => view.days.map(({ date, rows }) => [date, rows.map((row) => row.key)]);

describe("log.list", () => {
  it("a ship and a shadow decision merge into one list, one row per PR, newest first by day", async () => {
    await writeRows(byRec("dep-1", "05T10:00:00"), byRec("dep-2", "04T10:00:00"));
    const rows = [merged(7, "04T12:00:00", "run-7a"), merged(7, "05T12:00:00", "run-7b"), merged(8, "05T09:00:00"), merged(9, "04T09:00:00")];
    const landedPerRun = { ...fakeShepherd(rows).source, timeline: async () => ({ row: rows[0]!, entries: REVIEWED }) };

    const view = await read(landedPerRun);

    expect(keysByDay(view)).toEqual([
      ["2031-03-05", ["orbit/relay#7", `deposit:dep-1@${at("05T10:00:00")}`, "orbit/relay#8"]],
      ["2031-03-04", [`deposit:dep-2@${at("04T10:00:00")}`, "orbit/relay#9"]],
    ]);
    expect(view.days[0]?.rows[0]).toMatchObject({ kind: "ship", approval: "reviewer", href: "https://github.com/orbit/relay/pull/7" });
    expect(view.gaps).toEqual([]);
  });

  it("a would-resolve row is not counted as decided", async () => {
    await writeRows(byRec("dep-1", "05T10:00:00"));

    const view = await read(fakeShepherd([merged(7, "05T12:00:00")]).source);

    expect(view.counts).toEqual({ ships: 1, byApproval: { owner: 0, reviewer: 1, plan: 0, unrecorded: 0 }, wouldResolve: 1 });
    expect(view.digest).toBe("Decisions and ships: 1 shipped (0 by you, 1 by reviewer, 0 by plan approval); 1 would have gone by recommendation. Nothing was answered by recommendation.");
  });

  it("skipped rows are left out", async () => {
    await writeRows(byRec("kept", "05T10:00:00"), byRec("skipped", "05T11:00:00", "skipped"));

    const view = await read(fakeShepherd([]).source);

    expect(view.days.flatMap(({ rows }) => rows.map((row) => row.title))).toEqual(["kept"]);
    expect(view.gaps).toEqual([]);
  });

  it("no row file is reported as no rows yet, beside the ships", async () => {
    const view = await read(fakeShepherd([merged(7, "05T12:00:00")]).source);

    expect(view.header).toEqual({ mode: "shadow", afterHours: 24, exclude: [], policyChangedAt: null, rowFileExists: false });
    expect(view.counts.ships).toBe(1);
    expect(view.digest).toContain("no by-rec rows yet");
    expect(view.gaps).toEqual([]);
  });

  it("an empty row file exists and gives ships only", async () => {
    await writeRows();

    const view = await read(fakeShepherd([merged(7, "05T12:00:00")]).source);

    expect([view.header.rowFileExists, view.counts.ships, view.counts.wouldResolve, view.gaps]).toEqual([true, 1, 0, []]);
  });

  it("a bad row is counted in a gap and hides neither the ships nor the good rows", async () => {
    await writeRows(byRec("good", "05T10:00:00"), "{ torn", JSON.stringify({ ...byRec("live", "05T10:00:00"), mode: "live" }));

    const view = await read(fakeShepherd([merged(7, "05T12:00:00")]).source);

    expect(view.gaps).toEqual(["auto-by-rec.jsonl: 2 row(s) skipped, not titan/auto-by-rec@1"]);
    expect(view.counts).toMatchObject({ ships: 1, wouldResolve: 1 });
  });

  it("a row file that cannot be read is a gap beside the ships", async () => {
    await mkdir(path.join(stateDir, ROWS_FILE));

    const view = await read(fakeShepherd([merged(7, "05T12:00:00")]).source);

    expect(view.gaps).toEqual(["auto-by-rec.jsonl could not be read (EISDIR)"]);
    expect(view.counts.ships).toBe(1);
  });

  it("shows the policy file's mode, wait, exclusions and last write time", async () => {
    const file = path.join(stateDir, POLICY_FILE);
    const exclude = [{ field: "category", value: "naming" }];
    await writeFile(file, JSON.stringify({ schema: "titan/auto-by-rec-policy@1", mode: "off", afterHours: 48, exclude }));
    await utimes(file, new Date(at("02T09:00:00")), new Date(at("02T09:00:00")));

    const view = await read(fakeShepherd([]).source);

    expect(view.header).toEqual({ mode: "off", afterHours: 48, exclude, policyChangedAt: at("02T09:00:00"), rowFileExists: false });
  });

  it("a policy file saying live is a gap and reads as off", async () => {
    await writeFile(path.join(stateDir, POLICY_FILE), JSON.stringify({ schema: "titan/auto-by-rec-policy@1", mode: "live" }));

    const view = await read(fakeShepherd([]).source);

    expect(view.header.mode).toBe("off");
    expect(view.gaps).toEqual(["auto-by-rec-policy.json is not a readable titan/auto-by-rec-policy@1 file, so by-rec reads as off"]);
  });

  it("answers a gap, not an error, when Shepherd is down, and still shows the by-rec rows", async () => {
    await writeRows(byRec("dep-1", "05T10:00:00"));
    const down = { ...fakeShepherd([]).source, list: async () => Promise.reject(new Error("factory down")) };

    const view = await read(down);

    expect([view.gaps, view.counts.wouldResolve]).toEqual([["ships: factory down"], 1]);
  });

  it("keeps a ship whose timeline cannot be read, as unrecorded, with a gap", async () => {
    const view = await read(fakeShepherd([merged(7, "05T12:00:00"), merged(8, "05T12:00:00")], [8]).source);

    expect(view.counts.byApproval).toMatchObject({ reviewer: 1, unrecorded: 1 });
    expect(view.gaps).toEqual(["ships: 1 timeline(s) could not be read, so how those PRs were approved is not shown"]);
  });

  it("each run's timeline is read once, across overlapping and repeated reads and the shipped view's merge times", async () => {
    const rows = [merged(7, "05T12:00:00"), merged(8, "04T12:00:00")];
    const shepherd = fakeShepherd(rows);

    await Promise.all([read(shepherd.source), read(shepherd.source), mergeTimes(shepherd.source, rows, dayWindow(NOW, "07:00"))]);
    await read(shepherd.source);

    expect([...shepherd.timelines].sort()).toEqual([7, 8]);
  });

  it("covers three days unless told otherwise, each from its day start", async () => {
    await writeRows(byRec("row-in", "03T07:00:00"), byRec("row-out", "03T06:59:00"));
    const { source } = fakeShepherd([merged(1, "03T07:00:00"), merged(2, "03T06:59:00"), merged(3, "05T12:00:00")]);

    const [three, one] = [await read(source), await read(source, 1)];

    expect(three.days.map(({ date, rows }) => [date, rows.map((row) => row.title)])).toEqual([["2031-03-05", ["orbit/relay#3 OR-3"]], ["2031-03-03", ["row-in", "orbit/relay#1 OR-1"]]]);
    expect(one.counts).toMatchObject({ ships: 1, wouldResolve: 0 });
  });

  it("writes nothing to the state dir", async () => {
    await read(fakeShepherd([merged(7, "05T12:00:00")]).source);

    expect(await readdir(stateDir)).toEqual([]);
  });
});
