import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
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

const laneTag = (row: Row): string | null => z.object({ tag: z.string().nullable() }).parse(row.lane).tag;

const tasksOf = (rows: readonly Row[], tag: string | null): unknown[] => rows.filter((row) => laneTag(row) === tag).map((row) => row.task);

describe("shadow lanes by repo and catch-all", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
  afterEach(() => void vi.useRealTimers());

  it("a repo lane takes tasks tagged repo:<r> and no others", async () => {
    const rows = await tickWith([{ initiative: "alpha", repo: "widgets" }]);

    expect(rows.map((row) => [row.kind, row.task, row.lane])).toEqual([["would-dispatch", "alpha/AL-1", { initiative: "alpha", tag: "repo:widgets", repo: "widgets" }]]);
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

    expect(rows.filter((row) => row.task === "alpha/AL-1").map((row) => [row.kind, row.lane, row.codes])).toEqual([["refused", { initiative: "alpha", tag: "repo:widgets", repo: "widgets" }, ["parked"]]]);
  });
});

describe("shadow backlog basis", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
  afterEach(() => void vi.useRealTimers());

  const bare = { bet: undefined, fold: undefined, owner_steps: undefined };

  async function backlogTick(tasks: Row[]): Promise<Row[]> {
    const home = shadowHome();
    writeFileSync(join(home.dir, "dispatcher.json"), JSON.stringify(enabledRules(home, { bets: { source: "backlog" } })));
    const { code } = await shadowTickCli(home, fakeRpc({ tasks, bets: [selectedBet(1, 1, ["alpha/AL-4"])] }).fetch);
    expect(code).toBe(EXIT.OK);
    return readRows(home.shadowDir)[0]!.rows.filter((row) => row.kind !== "wake");
  }

  it("backlog basis admits a task with done_when and no bet", async () => {
    const rows = await backlogTick([task(1, bare)]);

    expect(rows).toEqual([expect.objectContaining({ kind: "would-dispatch", task: "alpha/AL-1", bet: null, basis: "backlog" })]);
    expect(rows[0]).not.toHaveProperty("relaxed");
  });

  it("backlog basis still refuses a task with no done_when or a refusal tag, and a selected bet's task goes first", async () => {
    const rows = await backlogTick([task(1, bare), task(2, { ...bare, done_when: undefined }), task(3, { ...bare, tags: ["lane-a", "superseded-at:M7"] }), task(4, { bet: undefined })]);

    expect(rows.map((row) => [row.kind, row.task, row.kind === "refused" ? row.codes : row.bet])).toEqual([
      ["refused", "alpha/AL-2", ["no-done-when"]],
      ["refused", "alpha/AL-3", ["superseded"]],
      ["would-dispatch", "alpha/AL-4", "alpha/B1"],
      ["would-dispatch", "alpha/AL-1", null],
    ]);
  });

  it("an unreadable active-work under the backlog basis writes a backlog fail-closed lane row", async () => {
    const home = shadowHome();
    writeFileSync(join(home.dir, "dispatcher.json"), JSON.stringify(enabledRules(home, { bets: { source: "backlog" } })));
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;

    await shadowTickCli(home, down);

    expect(readRows(home.shadowDir)[0]!.rows[1]).toMatchObject({ kind: "refused", task: null, basis: "backlog", codes: ["signal-unreadable"] });
  });
});
