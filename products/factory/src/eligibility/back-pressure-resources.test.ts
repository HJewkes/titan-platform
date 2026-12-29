import { describe, expect, it } from "vitest";
import { admitLane, DEFAULT_LIMITS, type LaneSignals, type ResourceSignals } from "./back-pressure.js";

const calm: LaneSignals = { openPrs: 0, mergedNotDeployed: 0, ownerQueue: 0, reviewers: { accounts: 2, exhausted: 0 }, deployStall: [], redMain: [], unread: {} };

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
    expect(admit({})).toEqual({ decision: "admit", holds: [], scoreAdjustment: 0, repoSlots: { repoOpenPrs: 0, repoOpenPrsLimit: 8, free: 8 }, skippedAccounts: [] });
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
    const admission = admit({ repoOpenPrs: { "octo/app": 5, "octo/lib": 7 } }, APP, { openPrs: 5, mergedNotDeployed: 4 });

    expect(admission).toMatchObject({ decision: "admit", holds: [], scoreAdjustment: -2.5, repoSlots: { free: 3 } });
  });

  it("the owner's queue holds nothing, read or unread", () => {
    expect(held({}, APP, { ownerQueue: 99 })).toEqual([]);
    expect(held({}, APP, { unread: { ownerQueue: "broker down" } })).toEqual([]);
  });

  it("reviewer limits and a red main the lane depends on still hold", () => {
    expect(held({}, APP, { reviewers: { accounts: 1, exhausted: 1 }, redMain: ["octo/app"] })).toEqual(["reviewer-limit", "dependency-stalled"]);
  });
});
