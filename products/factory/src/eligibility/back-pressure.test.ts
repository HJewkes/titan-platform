import { describe, expect, it } from "vitest";
import { admitLane, DEFAULT_LIMITS, filingFlow, holdsFor, type LaneSignals, type ResourceSignals } from "./back-pressure.js";

const calm: LaneSignals = { openPrs: 0, mergedNotDeployed: 0, ownerQueue: 0, reviewers: { accounts: 2, exhausted: 0 }, deployStall: [], redMain: [], unread: {} };

const codes = (signals: Partial<LaneSignals>) => admitLane({ ...calm, ...signals }, DEFAULT_LIMITS).holds.map((hold) => hold.code);

describe("lane admission", () => {
  it("admits a lane with every signal calm", () => {
    expect(admitLane(calm, DEFAULT_LIMITS)).toEqual({ decision: "admit", holds: [] });
  });

  it("holds the lane at 3 unmerged PRs but not at 2", () => {
    expect(codes({ openPrs: 2 })).toEqual([]);

    const held = admitLane({ ...calm, openPrs: 3 }, DEFAULT_LIMITS);

    expect(held.decision).toBe("hold");
    expect(held.holds).toEqual([expect.objectContaining({ code: "lane-open-prs", scope: "lane", numbers: { open: 3, mergedNotDeployed: 0, limit: 3 } })]);
  });

  it("counts a merged PR that is not yet deployed as open", () => {
    expect(codes({ openPrs: 1, mergedNotDeployed: 1 })).toEqual([]);
    expect(codes({ openPrs: 2, mergedNotDeployed: 1 })).toEqual(["merged-not-deployed"]);
  });

  it("frees the slot as soon as the merged PR is deployed", () => {
    const waiting = admitLane({ ...calm, openPrs: 2, mergedNotDeployed: 1 }, DEFAULT_LIMITS);
    const landed = admitLane({ ...calm, openPrs: 2, mergedNotDeployed: 0 }, DEFAULT_LIMITS);

    expect(waiting.decision).toBe("hold");
    expect(landed.decision).toBe("admit");
  });

  it("holds only gate-creating work above 10 gates waiting on the owner, and nothing at 10", () => {
    expect(codes({ ownerQueue: 8 })).toEqual([]);
    expect(codes({ ownerQueue: 10 })).toEqual([]);

    const held = admitLane({ ...calm, ownerQueue: 11 }, DEFAULT_LIMITS);

    expect(held.decision).toBe("admit");
    expect(held.holds).toEqual([expect.objectContaining({ code: "owner-queue", scope: "gate-creating", numbers: { items: 11, limit: 10 } })]);
    expect(holdsFor(held, [{ kind: "release", note: "cut the release" }]).map((hold) => hold.code)).toEqual(["owner-queue"]);
    expect(holdsFor(held, [])).toEqual([]);
  });

  it("holds the lane only once every reviewer account is at its limit", () => {
    expect(codes({ reviewers: { accounts: 2, exhausted: 1 } })).toEqual([]);
    expect(codes({ reviewers: { accounts: 2, exhausted: 2 } })).toEqual(["reviewer-limit"]);
  });

  it("holds an unmapped lane on any deploy alarm or red main, with the counts behind it", () => {
    expect(codes({ deployStall: ["2 refusals in a row"] })).toEqual(["dependency-stalled"]);

    const red = admitLane({ ...calm, redMain: ["octo/demo"] }, DEFAULT_LIMITS);

    expect(red.holds).toEqual([expect.objectContaining({ code: "dependency-stalled", numbers: { deployCauses: 0, redMainRepos: 1, unreadComponents: 0 } })]);
  });

  it("a signal nobody could read holds what it guards instead of reading as headroom", () => {
    const unread = admitLane({ unread: { deploy: "serve down", ownerQueue: "broker down" } }, DEFAULT_LIMITS);

    expect(unread.decision).toBe("hold");
    expect(unread.holds.map((hold) => [hold.code, hold.scope])).toEqual([
      ["signal-unreadable", "lane"],
      ["signal-unreadable", "gate-creating"],
    ]);
  });

  it("uses the owner's limits over the starting values", () => {
    expect(admitLane({ ...calm, openPrs: 3 }, { ...DEFAULT_LIMITS, laneOpenPrs: 4 }).decision).toBe("admit");
  });
});

describe("lane admission on the resources model", () => {
  const idle: ResourceSignals = {
    cpuSomeAvg60: 5,
    memory: { freePct: 60, pressureLevel: 1 },
    headless: 2,
    accounts: [{ account: "alpha", usedPct: 20 }],
    actionsQueue: [
      { repo: "octo/app", queue: { queued: 0, oldestMinutes: 0 } },
      { repo: "octo/lib", queue: { queued: 0, oldestMinutes: 0 } },
    ],
    repoOpenPrs: {},
  };
  const APP = ["main:octo/app"] as const;
  const LIB = ["main:octo/lib"] as const;
  const admit = (resources: Partial<ResourceSignals>, components?: typeof APP | typeof LIB, signals: Partial<LaneSignals> = {}) =>
    admitLane({ ...calm, ...signals, resources: { ...idle, ...resources } }, DEFAULT_LIMITS, components);
  const held = (...args: Parameters<typeof admit>) => admit(...args).holds.map((hold) => hold.code);

  it("admits a lane while every resource has room", () => {
    expect(admit({})).toEqual({ decision: "admit", holds: [], scoreAdjustment: 0, skippedAccounts: [] });
  });

  it("CPU PSI some avg60 at 40 holds every lane as machine-cpu", () => {
    expect(held({ cpuSomeAvg60: 39.9 })).toEqual([]);
    for (const components of [undefined, APP, LIB]) expect(held({ cpuSomeAvg60: 40 }, components)).toEqual(["machine-cpu"]);
  });

  it("memory under 15% free holds as machine-memory", () => {
    expect(held({ memory: { freePct: 15, pressureLevel: 1 } })).toEqual([]);
    expect(held({ memory: { freePct: 14, pressureLevel: 1 } })).toEqual(["machine-memory"]);
    expect(held({ memory: { freePct: 60, pressureLevel: 2 } })).toEqual(["machine-memory"]);
  });

  it("holds at 8 live headless agents, which leaves the owner 2 of the 10", () => {
    expect(held({ headless: 7 })).toEqual([]);
    expect(held({ headless: 8 })).toEqual(["machine-headless"]);
  });

  it("a spawn account at 85% seven_day is skipped and all accounts there hold", () => {
    const one = admit({ accounts: [{ account: "alpha", usedPct: 85 }, { account: "beta", usedPct: 84 }] });

    expect(one).toMatchObject({ decision: "admit", skippedAccounts: ["alpha"] });
    expect(held({ accounts: [{ account: "alpha", usedPct: 85 }, { account: "beta", usedPct: 99 }] })).toEqual(["account-headroom"]);
  });

  it("an account nobody could read is skipped, never taken as headroom", () => {
    expect(admit({ accounts: [{ account: "alpha" }, { account: "beta", usedPct: 1 }] })).toMatchObject({ decision: "admit", skippedAccounts: ["alpha"] });
    expect(held({ accounts: [{ account: "alpha" }, { account: "beta", usedPct: 90 }] })).toEqual(["account-headroom"]);
  });

  it("11 queued Actions runs on one repo hold only that repo's lanes", () => {
    const queued = (count: number) => ({ actionsQueue: [{ repo: "Octo/App", queue: { queued: count, oldestMinutes: 1 } }, idle.actionsQueue![1]!] });

    expect(held(queued(10), APP)).toEqual([]);
    expect(held(queued(11), APP)).toEqual(["actions-queue"]);
    expect(held(queued(11), LIB)).toEqual([]);
    expect(held(queued(11))).toEqual(["actions-queue"]);
  });

  it("one run queued for more than 20 minutes holds its repo's lanes", () => {
    const waited = (oldestMinutes: number) => ({ actionsQueue: [{ repo: "octo/app", queue: { queued: 1, oldestMinutes } }] });

    expect(held(waited(20), APP)).toEqual([]);
    expect(held(waited(21), APP)).toEqual(["actions-queue"]);
  });

  it("a repo whose queue is unread or missing holds that repo's lanes only", () => {
    const actionsQueue = [{ repo: "octo/lib", queue: { queued: 0, oldestMinutes: 0 } }];

    expect(held({ actionsQueue: [{ repo: "octo/app" }, ...actionsQueue] }, APP)).toEqual(["signal-unreadable"]);
    expect(held({ actionsQueue }, APP)).toEqual(["signal-unreadable"]);
    expect(held({ actionsQueue }, LIB)).toEqual([]);
  });

  it("8 unmerged PRs in one repo hold only that repo's lanes", () => {
    expect(held({ repoOpenPrs: { "octo/app": 7 } }, APP)).toEqual([]);
    expect(held({ repoOpenPrs: { "octo/app": 8 } }, APP)).toEqual(["repo-open-prs"]);
    expect(held({ repoOpenPrs: { "octo/app": 8 } }, LIB)).toEqual([]);
  });

  it("under the resources model 5 open PRs in a lane do not hold but lower rank", () => {
    expect(admit({}, APP, { openPrs: 5, mergedNotDeployed: 4 })).toMatchObject({ decision: "admit", holds: [], scoreAdjustment: -2.5 });
  });

  it("the owner's queue holds nothing, read or unread", () => {
    expect(held({}, APP, { ownerQueue: 99 })).toEqual([]);
    expect(held({}, APP, { unread: { ownerQueue: "broker down" } })).toEqual([]);
  });

  it("reviewer limits and a red main the lane depends on still hold", () => {
    expect(held({}, APP, { reviewers: { accounts: 1, exhausted: 1 }, redMain: ["octo/app"] })).toEqual(["reviewer-limit", "dependency-stalled"]);
  });
});

describe("filing flow", () => {
  const now = Date.parse("2026-11-13T12:00:00Z");
  const task = (created: string, doneAt: string | null = null) => ({ created, doneAt });

  it("pauses filing when inflow beat outflow in both of the last two complete weeks", () => {
    const tasks = [task("2026-10-27"), task("2026-10-28"), task("2026-11-03"), task("2026-11-04"), task("2026-10-01", "2026-11-05"), task("2026-11-12")];

    expect(filingFlow(tasks, now, 2)).toEqual({
      paused: true,
      weeks: [
        { week: "2026-W44", inflow: 2, outflow: 0 },
        { week: "2026-W45", inflow: 2, outflow: 1 },
      ],
    });
  });

  it("stays open when one of the weeks drained as fast as it filled", () => {
    const tasks = [task("2026-10-27"), task("2026-11-03"), task("2026-10-01", "2026-11-04")];

    expect(filingFlow(tasks, now, 2).paused).toBe(false);
  });
});
