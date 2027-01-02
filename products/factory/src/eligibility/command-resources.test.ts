import { describe, expect, it } from "vitest";
import { EXIT, runCli } from "../cli.js";
import type { CliDeps } from "../cli-types.js";
import type { LaneSignals, ResourceSignals } from "./back-pressure.js";

const calm: LaneSignals = { openPrs: 0, mergedNotDeployed: 0, ownerQueue: 0, reviewers: { accounts: 1, exhausted: 0 }, deployStall: [], redMain: [], unread: {} };

const readings: ResourceSignals = {
  cpuSomeAvg60: 5.25,
  memory: { freePct: 60, pressureLevel: 1 },
  headless: 2,
  accounts: [{ account: "alpha-login", usedPct: 20 }, { account: "beta-login" }, { account: "gamma-login", usedPct: 30 }],
  actionsQueue: [
    { repo: "octo/app", queue: { queued: 2, oldestMinutes: 9 } },
    { repo: "octo/lib", queue: { queued: 4, oldestMinutes: 3 } },
  ],
  repoOpenPrs: { "octo/app": 3, "octo/lib": 6 },
};

const landingCounts = { openPrs: 0, mergedNotDeployed: 0, ownerQueue: 0, reviewerAccounts: 1, reviewersExhausted: 0, deployCauses: 0, redMainRepos: 0 };

const noReadings = {
  cpuSomeAvg60: null,
  freeMemoryPct: null,
  memoryPressureLevel: null,
  headless: null,
  accounts: null,
  accountsUnread: null,
  queuedRuns: null,
  queuedMinutes: null,
  reposQueueUnread: null,
  repoOpenPrs: null,
};

/** An active-work daemon with no tasks, so the report is the lane's admission alone. */
const emptyWorkspace = (async () => new Response(JSON.stringify({ ok: true, data: { tasks: [] } }))) as typeof globalThis.fetch;
const noPlan = (async (url, init) =>
  String(url).endsWith("/rpc/task.list") ? emptyWorkspace(url, init) : new Response(JSON.stringify({ ok: true, data: [] }))) as typeof globalThis.fetch;

async function eligible(resources: ResourceSignals | undefined, args: string[] = []): Promise<string> {
  const out = { stdout: "", stderr: "" };
  const io = { stdout: (t: string) => void (out.stdout += t), stderr: (t: string) => void (out.stderr += t), env: { TITAN_FACTORY_DB: process.env.TITAN_FACTORY_DB } };
  const deps: CliDeps = { workflows: [], routes: [], fetch: noPlan, laneSignals: async () => ({ ...calm, ...(resources && { resources }) }) };
  const code = await runCli(["dispatch", "eligible", "--initiative", "alpha", "--week", "2026-W47", ...args], io, deps);
  expect({ code, stderr: out.stderr }).toEqual({ code: EXIT.OK, stderr: "" });
  return out.stdout;
}

const admissionOf = async (resources: ResourceSignals | undefined) => JSON.parse(await eligible(resources, ["--json"])).admission;
const signalLine = (text: string): string => text.split("\n").find((line) => line.startsWith("signals "))!;

describe("dispatch eligible on the resources model", () => {
  it("gives every resource reading as a count for an admitted lane", async () => {
    const admission = await admissionOf(readings);

    expect(admission.decision).toBe("admit");
    expect(admission.signals).toEqual({
      ...landingCounts,
      cpuSomeAvg60: 5.25,
      freeMemoryPct: 60,
      memoryPressureLevel: 1,
      headless: 2,
      accounts: 3,
      accountsUnread: 1,
      queuedRuns: 4,
      queuedMinutes: 3,
      reposQueueUnread: 0,
      repoOpenPrs: 6,
    });
  });

  it("prints the readings on the text signals line without a repo or account name", async () => {
    const text = await eligible(readings);

    expect(signalLine(text)).toBe(
      "signals openPrs=0 mergedNotDeployed=0 ownerQueue=0 reviewerAccounts=1 reviewersExhausted=0 deployCauses=0 redMainRepos=0 cpuSomeAvg60=5.25 freeMemoryPct=60 memoryPressureLevel=1 headless=2 accounts=3 accountsUnread=1 queuedRuns=4 queuedMinutes=3 reposQueueUnread=0 repoOpenPrs=6 unread=none",
    );
    expect(text).not.toMatch(/octo\/|-login/);
  });

  it("gives null for each reading that was not read", async () => {
    expect((await admissionOf({})).signals).toEqual({ ...landingCounts, ...noReadings });
    expect(signalLine(await eligible({}))).toContain("cpuSomeAvg60=unread freeMemoryPct=unread");
  });

  it("gives no longest queue when no repo's queue was read, and zero open PRs when none is registered", async () => {
    const { signals } = await admissionOf({ actionsQueue: [{ repo: "octo/app" }], repoOpenPrs: {} });

    expect(signals).toMatchObject({ queuedRuns: null, queuedMinutes: null, reposQueueUnread: 1, repoOpenPrs: 0 });
  });

  it("counts the repos with no queue reading and takes the longest queue from the rest", async () => {
    const actionsQueue = [{ repo: "octo/docs" }, ...readings.actionsQueue!];

    expect((await admissionOf({ actionsQueue })).signals).toMatchObject({ queuedRuns: 4, queuedMinutes: 3, reposQueueUnread: 1 });
  });

  it("adds no resource reading under the landing model", async () => {
    expect((await admissionOf(undefined)).signals).toEqual(landingCounts);
  });
});
