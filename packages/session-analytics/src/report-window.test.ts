import { openDatabase } from "@titan-design/store-sqlite";
import { describe, expect, it } from "vitest";
import { inWindow, inWindowSql, sinceSql, type ReportWindow } from "./cost-report-queries.js";

const SINCE = "2026-01-02T00:00:00.000Z";
const UNTIL = "2026-01-03T00:00:00.000Z";
const TIMES = ["2026-01-01T00:00:00.000Z", SINCE, "2026-01-02T12:00:00.000Z", UNTIL];

const CASES: { name: string; window: ReportWindow; kept: string[] }[] = [
  { name: "both bounds keep since and drop until", window: { since: SINCE, until: UNTIL }, kept: TIMES.slice(1, 3) },
  { name: "an open since keeps everything before until", window: { since: null, until: UNTIL }, kept: TIMES.slice(0, 3) },
  { name: "an open until keeps everything from since", window: { since: SINCE, until: null }, kept: TIMES.slice(1) },
  { name: "an open window keeps every time", window: { since: null, until: null }, kept: TIMES },
];

function selectTimes(predicate: string, params: object): string[] {
  const db = openDatabase(":memory:");
  const values = TIMES.map((time) => `('${time}')`).join(", ");
  const rows = db.prepare<[object], { at: string }>(`WITH t(at) AS (VALUES ${values}) SELECT at FROM t WHERE ${predicate}`).all(params);
  db.close();
  return rows.map((row) => row.at);
}

describe("report window predicate", () => {
  it.each(CASES)("$name, in TypeScript", ({ window, kept }) => {
    expect(TIMES.filter((time) => inWindow(window, time))).toEqual(kept);
  });

  it.each(CASES)("$name, in SQL", ({ window, kept }) => {
    expect(selectTimes(inWindowSql("at"), window)).toEqual(kept);
  });

  it("bounds only the start in the since-only predicate", () => {
    expect(selectTimes(sinceSql("at"), { since: SINCE })).toEqual(TIMES.slice(1));
    expect(selectTimes(sinceSql("at"), { since: null })).toEqual(TIMES);
  });
});
