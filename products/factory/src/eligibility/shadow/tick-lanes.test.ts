import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT } from "../../cli.js";
import { enabledRules, fakeRpc, readRows, selectedBet, shadowHome, shadowTickCli, task } from "./tick.test-helpers.js";

const NOW = "2026-11-18T12:00:00Z";

type Row = Record<string, unknown>;

const keys = ["alpha/AL-1", "alpha/AL-2", "alpha/AL-3", "alpha/AL-4"];

/** Four tasks of one initiative, all in the selected bet: two repos, one repo plus the lane tag, and one with neither. */
const workspace = (first: Row = {}) =>
  fakeRpc({
    tasks: [task(1, { tags: ["repo:widgets"], ...first }), task(2, { tags: ["repo:gadgets"] }), task(3, { tags: ["repo:gadgets", "lane-a"] }), task(4, { tags: [] })],
    bets: [selectedBet(1, 1, keys)],
  });

async function tickWith(lanes: Row[], first: Row = {}): Promise<Row[]> {
  const home = shadowHome();
  writeFileSync(join(home.dir, "dispatcher.json"), JSON.stringify(enabledRules(home, { lanes })));
  const { code } = await shadowTickCli(home, workspace(first).fetch);
  expect(code).toBe(EXIT.OK);
  return readRows(home.shadowDir)[0]!.rows.filter((row) => row.kind !== "wake");
}

const tasksOf = (rows: readonly Row[], tag: string | null): unknown[] => rows.filter((row) => (row.lane as { tag: string | null }).tag === tag).map((row) => row.task);

describe("shadow lanes by repo and catch-all", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
  afterEach(() => void vi.useRealTimers());

  it("a repo lane takes tasks tagged repo:<r> and no others", async () => {
    const rows = await tickWith([{ initiative: "alpha", repo: "widgets" }]);

    expect(rows.map((row) => [row.kind, row.task, row.lane])).toEqual([["would-dispatch", "alpha/AL-1", { initiative: "alpha", tag: "repo:widgets" }]]);
  });

  it("a repo lane with a tag takes only the tasks carrying both", async () => {
    const rows = await tickWith([{ initiative: "alpha", repo: "gadgets", tag: "lane-a" }]);

    expect(rows.map((row) => row.task)).toEqual(["alpha/AL-3"]);
  });

  it("the catch-all lane takes tasks no other lane claims", async () => {
    const rows = await tickWith([{ initiative: "alpha", repo: "widgets" }, { initiative: "alpha", tag: "lane-a" }, { initiative: "alpha", catchAll: true }]);

    expect(tasksOf(rows, "repo:widgets")).toEqual(["alpha/AL-1"]);
    expect(tasksOf(rows, "lane-a")).toEqual(["alpha/AL-3"]);
    expect(tasksOf(rows, null)).toEqual(["alpha/AL-2", "alpha/AL-4"]);
  });

  it("a task another lane claims is refused in that lane alone, never again in the catch-all", async () => {
    const rows = await tickWith([{ initiative: "alpha", repo: "widgets" }, { initiative: "alpha", catchAll: true }], { tags: ["repo:widgets", "parked"] });

    expect(rows.filter((row) => row.task === "alpha/AL-1").map((row) => [row.kind, row.lane, row.codes])).toEqual([["refused", { initiative: "alpha", tag: "repo:widgets" }, ["parked"]]]);
  });
});
