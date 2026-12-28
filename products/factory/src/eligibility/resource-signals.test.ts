import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admitLane, DEFAULT_LIMITS, type LaneSignals, type SignalName } from "./back-pressure.js";
import { readActionsQueues, readMachineSignals, resourcePorts, type ResourcePorts } from "./resource-signals.js";
import { calmPorts, githubAnswering } from "./resource-signals.test-helpers.js";

const NOW = Date.parse("2026-10-07T12:00:00Z");
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const landing: LaneSignals = { openPrs: 0, mergedNotDeployed: 0, ownerQueue: 0, reviewers: { accounts: 1, exhausted: 0 }, deployStall: [], redMain: [], unread: {} };

async function readWith(ports: Partial<ResourcePorts>) {
  const unread: Partial<Record<SignalName, string>> = {};
  const resources = await readMachineSignals({ ...calmPorts, ...ports }, async (name, read) => {
    try {
      return await read();
    } catch (error) {
      unread[name] = String(error);
      return undefined;
    }
  });
  const { holds } = admitLane({ ...landing, resources, unread }, DEFAULT_LIMITS);
  return { resources, unread: Object.keys(unread), codes: holds.map((hold) => hold.code) };
}

const fail = (): never => {
  throw new Error("no reading");
};

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(() => void vi.useRealTimers());

describe("machine readings", () => {
  it("reads CPU some avg60, memory, headless agents and accounts", async () => {
    expect(await readWith({})).toEqual({
      resources: { cpuSomeAvg60: 5.25, memory: { freePct: 60, pressureLevel: 1 }, headless: 0, accounts: [{ account: "alpha", usedPct: 20 }] },
      unread: [],
      codes: [],
    });
  });

  it.each<[SignalName, Partial<ResourcePorts>]>([
    ["machineCpu", { readFile: fail }],
    ["machineCpu", { readFile: () => "full avg10=0.00 avg60=0.00 avg300=0.00 total=0" }],
    ["machineMemory", { machine: () => ({ freeMemoryPct: 60 }) }],
    ["machineMemory", { machine: () => ({ pressureLevel: 1 }) }],
    ["headless", { roster: async () => fail() }],
    ["accounts", { accounts: () => [] }],
  ])("an unreadable machine reading holds (fail closed): %s", async (name, ports) => {
    const { unread, codes } = await readWith(ports);

    expect(unread).toEqual([name]);
    expect(codes).toEqual(["signal-unreadable"]);
  });

  it("no configured agent-chat leaves the headless count unread", async () => {
    expect((await readWith({ roster: resourcePorts({}, undefined).roster })).unread).toEqual(["headless"]);
  });

  it("counts headless agents that are starting, live or detached, and no exited or pane one", async () => {
    const agent = (surface: string, state: string) => ({ surface, state });
    const roster = [agent("headless", "live"), agent("headless", "spawning"), agent("headless", "detached"), agent("headless", "exited"), agent("pane", "live")];

    expect((await readWith({ roster: async () => roster })).resources.headless).toBe(3);
  });

  it("an account logged out, without a weekly window or with an old reading has no usage to trust", async () => {
    const account = { account: "alpha", windows: { seven_day: { used_pct: 1 } }, age_seconds: 60, auth_fail: false };
    const untrusted = [{ ...account, auth_fail: true }, { ...account, windows: {} }, { ...account, age_seconds: 901 }, { ...account, age_seconds: null }];

    const { resources, codes } = await readWith({ accounts: () => untrusted });

    expect(resources.accounts).toEqual(untrusted.map(() => ({ account: "alpha" })));
    expect(codes).toEqual(["account-headroom"]);
  });
});

describe("the Actions queue read", () => {
  const queues = (github: ResourcePorts["github"], repos: string[], queueTimeoutMs = 5_000) => readActionsQueues({ github, queueTimeoutMs }, repos);

  it("counts queued runs with one GET per repo, and dates a re-run from its restart", async () => {
    const seen: { method: string; url: string }[] = [];
    const runs = [{ created_at: ago(3), run_started_at: null }, { created_at: ago(900), run_started_at: ago(7) }];

    const read = await queues(githubAnswering(() => ({ status: 200, body: { total_count: 12, workflow_runs: runs } }), seen), ["octo/app"]);

    expect(read).toEqual([{ repo: "octo/app", queue: { queued: 12, oldestMinutes: 7 } }]);
    expect(seen).toEqual([{ method: "GET", url: "https://api.github.com/repos/octo/app/actions/runs?status=queued&per_page=100" }]);
  });

  it("a repo that is refused or answers nonsense is unread, and the others keep their reading", async () => {
    const github = githubAnswering((url) => {
      if (url.includes("octo/gone")) return { status: 404, body: { message: "Not Found" } };
      return { status: 200, body: url.includes("octo/odd") ? { runs: 3 } : { total_count: 0, workflow_runs: [] } };
    });

    expect(await queues(github, ["octo/gone", "octo/odd", "octo/lib"])).toEqual([{ repo: "octo/gone" }, { repo: "octo/odd" }, { repo: "octo/lib", queue: { queued: 0, oldestMinutes: 0 } }]);
  });

  it("a read that does not answer by the deadline is unread", async () => {
    const github = githubAnswering(() => new Promise(() => undefined));

    expect(await queues(github, ["octo/app"], 20)).toEqual([{ repo: "octo/app" }]);
  });
});
