import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { EXIT, runCli } from "../../cli.js";
import type { LaneSignals, ResourceSignals } from "../back-pressure.js";
import { calm, enabledRules, fakeRpc, readRows, selectedBet, shadowHome, shadowTickCli, task } from "./tick.test-helpers.js";

const NOW = "2026-11-18T12:00:00Z";

type Row = Record<string, unknown>;

const idle: ResourceSignals = {
  cpuSomeAvg60: 5,
  memory: { freePct: 60, pressureLevel: 1 },
  headless: 2,
  accounts: [{ account: "alpha", usedPct: 20 }],
  actionsQueue: [],
  repoOpenPrs: {},
};

/** One wake over four ranked tasks of the selected bet. */
async function tick(signals: Partial<LaneSignals>): Promise<Row[]> {
  const home = shadowHome();
  writeFileSync(join(home.dir, "dispatcher.json"), JSON.stringify(enabledRules(home, { rank: {} })));
  const tasks = [1, 2, 3, 4].map((n) => task(n));
  const bets = [selectedBet(1, 1, tasks.map((row) => `alpha/${String(row.id)}`))];
  const { code } = await shadowTickCli(home, fakeRpc({ tasks, bets }).fetch, signals);
  expect(code).toBe(EXIT.OK);
  return readRows(home.shadowDir)[0]!.rows.filter((row) => row.kind !== "wake");
}

const taken = (rows: readonly Row[]): unknown[] => rows.filter((row) => row.kind === "would-dispatch").map((row) => row.task);

const scores = (rows: readonly Row[]): number[] => rows.map((row) => z.object({ score: z.number() }).parse(row.why).score);

describe("shadow tick on the resources model", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
  afterEach(() => void vi.useRealTimers());

  it("a lane with 3 open and 2 merged-not-deployed PRs still dispatches, up to the repo cap of 8", async () => {
    const rows = await tick({ openPrs: 3, mergedNotDeployed: 2, resources: { ...idle, repoOpenPrs: { "octo/app": 3 } } });

    expect(taken(rows)).toEqual(["alpha/AL-1", "alpha/AL-2", "alpha/AL-3", "alpha/AL-4"]);
    expect(rows[0]).toMatchObject({ slot: 1, free: 5 });
  });

  it("the tasks past the repo cap are refused as repo-open-prs", async () => {
    const rows = await tick({ openPrs: 1, resources: { ...idle, repoOpenPrs: { "octo/app": 6, "octo/lib": 1 } } });

    expect(taken(rows)).toEqual(["alpha/AL-1", "alpha/AL-2"]);
    expect(rows[2]).toMatchObject({ kind: "refused", task: "alpha/AL-3", stage: "admission", codes: ["repo-open-prs"], numbers: { repoOpenPrs: 6, repoOpenPrsLimit: 8, free: 2 } });
  });

  it("a resource hold still dispatches nothing", async () => {
    const rows = await tick({ resources: { ...idle, headless: 8 } });

    expect(taken(rows)).toEqual([]);
    expect(rows[0]).toMatchObject({ codes: ["machine-headless"] });
  });

  it("a missing per-repo count leaves no slot, even with no signal named unread", async () => {
    expect(taken(await tick({ resources: { ...idle, repoOpenPrs: undefined } }))).toEqual([]);
  });

  it("each open PR in the lane takes 0.5 off every score and keeps the lane's order", async () => {
    const clear = await tick({ resources: idle });
    const busy = await tick({ openPrs: 4, resources: idle });

    expect(taken(busy)).toEqual(taken(clear));
    expect(scores(busy)).toEqual(scores(clear).map((score) => Number((score - 2).toFixed(2))));
    expect(busy[0]).toMatchObject({ why: { openPrs: -2 } });
  });

  it("without the model the lane keeps its 3 slots and its scores", async () => {
    const clear = await tick({});
    const busy = await tick({ openPrs: 1 });

    expect(taken(busy)).toEqual(["alpha/AL-1", "alpha/AL-2"]);
    expect(busy[2]).toMatchObject({ codes: ["lane-open-prs"], numbers: { open: 1, mergedNotDeployed: 0, limit: 3, free: 2 } });
    expect(scores(busy.slice(0, 2))).toEqual(scores(clear.slice(0, 2)));
    expect(busy[0]!.why).not.toHaveProperty("openPrs");
  });
});

describe("dispatch eligible --explain on the resources model", () => {
  it("shows what the lane's open PRs took off the score", async () => {
    let stdout = "";
    const io = { stdout: (text: string) => void (stdout += text), stderr: () => {}, env: { TITAN_FACTORY_DB: process.env.TITAN_FACTORY_DB } };
    const { fetch } = fakeRpc({ tasks: [task(1, { severity: "high", estimate: 1 })], bets: [selectedBet(1, 1, ["alpha/AL-1"])] });
    const laneSignals = async () => ({ ...calm, openPrs: 3, resources: idle });

    await runCli(["dispatch", "eligible", "--initiative", "alpha", "--week", "2026-W47", "--explain"], io, { workflows: [], routes: [], fetch, laneSignals });

    const [, score, value, age] = /^why AL-1 (\S+) = \(1\.0×(\S+) \+ 0 \+ (\S+)\) \/ \(1×1\.0\) - 1\.5 · D3$/m.exec(stdout) ?? [];
    expect(Number(score)).toBeCloseTo(Number(value) + Number(age) - 1.5, 5);
  });
});
