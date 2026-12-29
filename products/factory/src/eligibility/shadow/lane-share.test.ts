import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { LaneScope, ResourceSignals } from "../back-pressure.js";
import { calm, enabledRules, fakeRpc, readRows, shadowHome, shadowTickCli, task } from "./tick.test-helpers.js";

const NOW = "2026-11-18T12:00:00Z";

type Row = Record<string, unknown>;

/** Leaves the machine `free` of its 8 dispatchable headless slots. */
const machineWith = (free: number): ResourceSignals => ({
  cpuSomeAvg60: 5,
  memory: { freePct: 60, pressureLevel: 1 },
  headless: 8 - free,
  accounts: [{ account: "alpha", usedPct: 20 }],
  actionsQueue: [],
  repoOpenPrs: {},
});

const inLane = (n: number, tag: string, fields: Row = {}): Row => task(n, { tags: [tag], created: "2026-11-09", ...fields });

/** Three tasks in each of two lanes. */
const sixTasks = (b: Row = {}, a: Row = {}): Row[] => [1, 2, 3].map((n) => inLane(n, "lane-a", a)).concat([4, 5, 6].map((n) => inLane(n, "lane-b", b)));

interface Wake {
  tasks?: Row[];
  free: number;
  /** Open PRs of lane-a; lane-b has none. */
  aOpen?: number;
  weightB?: number;
  rules?: Row;
  landing?: true;
}

async function wake({ tasks = sixTasks(), free, aOpen = 0, weightB, rules = { rank: {} }, landing }: Wake): Promise<Row[]> {
  const home = shadowHome();
  const lanes = [{ initiative: "alpha", tag: "lane-a" }, { initiative: "alpha", tag: "lane-b", ...(weightB && { weight: weightB }) }];
  writeFileSync(join(home.dir, "dispatcher.json"), JSON.stringify(enabledRules(home, { lanes, bets: { source: "backlog" }, ...rules })));
  const laneSignals = async (scope: LaneScope) => ({ ...calm, openPrs: scope.inLane("alpha/AL-1") ? aOpen : 0, ...(!landing && { resources: machineWith(free) }) });
  await shadowTickCli(home, fakeRpc({ tasks, bets: [] }).fetch, {}, [], { laneSignals });
  return readRows(home.shadowDir)[0]!.rows.filter((row) => row.kind !== "wake");
}

const taken = (rows: readonly Row[]): unknown[] => rows.filter((row) => row.kind === "would-dispatch").map((row) => z.string().parse(row.task).slice("alpha/".length));

describe("the machine's slots shared over the wake's lanes", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
  afterEach(() => void vi.useRealTimers());

  it("two lanes never name more picks than the machine has free slots, and the rest are refused as machine-slots", async () => {
    const rows = await wake({ free: 4 });

    expect(taken(rows)).toEqual(["AL-1", "AL-2", "AL-4", "AL-5"]);
    expect(rows.find((row) => row.task === "alpha/AL-3")).toMatchObject({ kind: "refused", stage: "admission", rank: 3, codes: ["machine-slots"], numbers: { laneSlots: 2, machineFree: 4 } });
  });

  it("a lane's open PRs give its slots to the lane with fewer", async () => {
    // lane-a's picks outrank lane-b's even after the open-PR penalty, so only the in-flight count can move a slot.
    const tasks = sixTasks({}, { severity: "critical", estimate: 1 });

    expect(taken(await wake({ free: 3, tasks }))).toEqual(["AL-1", "AL-2", "AL-4"]);
    expect(taken(await wake({ free: 3, tasks, aOpen: 2 }))).toEqual(["AL-1", "AL-4", "AL-5"]);
  });

  it("an even deficit goes to the lane whose first pick ranks higher", async () => {
    expect(taken(await wake({ free: 1 }))).toEqual(["AL-1"]);
    expect(taken(await wake({ free: 1, tasks: sixTasks({ severity: "critical" }) }))).toEqual(["AL-4"]);
  });

  it("a heavier lane takes the larger share", async () => {
    expect(taken(await wake({ free: 3, weightB: 3 }))).toEqual(["AL-1", "AL-4", "AL-5"]);
  });

  it("slots to spare refuse nothing, and a lane with no pick takes none", async () => {
    expect(taken(await wake({ free: 6 }))).toHaveLength(6);
    expect(taken(await wake({ free: 3, tasks: sixTasks().slice(0, 3) }))).toEqual(["AL-1", "AL-2", "AL-3"]);
  });

  it("the landing model and a rule file without a rank block keep each lane's own slots", async () => {
    expect(taken(await wake({ free: 1, landing: true }))).toHaveLength(6);
    expect(taken(await wake({ free: 1, rules: {} }))).toHaveLength(6);
  });
});
