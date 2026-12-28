import { readFileSync } from "node:fs";
import { listAgents, type AgentRow } from "@titan-design/agent-dispatch";
import { readAccounts } from "@titan-design/anthropic-account/node";
import { GitHubRequestError, POOL_PRIORITY, githubApiPool, isPoolUnavailable, sharedOctokit, type GitHubClient, type GithubApiPool, type PoolAnswer } from "@titan-design/github";
import { z } from "zod";
import type { ReadFile } from "../shepherd/machine-linux.js";
import { readMachine } from "../shepherd/spawn-gate.js";
import type { MachineReadings } from "../shepherd/spawn-limits.js";
import type { AccountHeadroom, RepoQueue, ResourceSignals, SignalName } from "./back-pressure.js";

/*
 * The live readers behind the resources model (owner unblock plan 2.3). Each throws when its source does not answer, so
 * the caller names the signal unread and the lane holds; the spawn gate's own readers fail open instead, on purpose.
 */

type AccountUsage = ReturnType<typeof readAccounts>[number];

export interface ResourcePorts {
  readFile: ReadFile;
  machine: () => Pick<MachineReadings, "freeMemoryPct" | "pressureLevel">;
  roster: () => Promise<readonly Pick<AgentRow, "surface" | "state">[]>;
  accounts: () => readonly Pick<AccountUsage, "account" | "windows" | "age_seconds" | "auth_fail">[];
  github: () => GitHubClient;
  /** How long all the Actions reads together may take, a closed pool's wait included. */
  queueTimeoutMs: number;
}

const ROSTER_TIMEOUT_MS = 30_000;
const QUEUE_TIMEOUT_MS = 30_000;

export function resourcePorts(env: NodeJS.ProcessEnv, agentChatBin: string | undefined): ResourcePorts {
  return {
    readFile: (path) => readFileSync(path, "utf8"),
    machine: () => readMachine(),
    roster: async () => {
      if (agentChatBin === undefined) throw new Error("shepherd.agentChatBin is not configured");
      return listAgents(agentChatBin, ROSTER_TIMEOUT_MS);
    },
    accounts: () => readAccounts({ env }),
    github: sharedOctokit,
    queueTimeoutMs: QUEUE_TIMEOUT_MS,
  };
}

/** `some avg60` of the kernel's CPU pressure; a host without PSI has no reading. */
function cpuSomeAvg60(readFile: ReadFile): number {
  const match = /^some avg10=[\d.]+ avg60=(\d+(?:\.\d+)?) /m.exec(readFile("/proc/pressure/cpu"));
  const avg60 = match === null ? Number.NaN : Number(match[1]);
  if (!(avg60 >= 0 && avg60 <= 100)) throw new Error("/proc/pressure/cpu has no some avg60 reading");
  return avg60;
}

function memoryOf({ freeMemoryPct, pressureLevel }: ReturnType<ResourcePorts["machine"]>): NonNullable<ResourceSignals["memory"]> {
  if (freeMemoryPct === undefined || pressureLevel === undefined) throw new Error("the machine gave no free memory or no pressure level");
  return { freePct: freeMemoryPct, pressureLevel };
}

/** The states agent-chat's machine guard counts against its headless cap; a detached agent's process may still run. */
const LIVE_STATES: ReadonlySet<string> = new Set(["spawning", "live", "detached"]);

/** Usage only rises within a window, so an older reading may hide spend; the account package lends readings up to this age too. */
const MAX_READING_AGE_S = 15 * 60;

function headroomOf({ account, windows, age_seconds: age, auth_fail: authFailed }: ReturnType<ResourcePorts["accounts"]>[number]): AccountHeadroom {
  const usedPct = windows.seven_day?.used_pct;
  const usable = usedPct !== undefined && !authFailed && age !== null && age <= MAX_READING_AGE_S;
  return { account, ...(usable && { usedPct }) };
}

function spawnAccounts(ports: ResourcePorts): AccountHeadroom[] {
  const accounts = ports.accounts().map(headroomOf);
  if (accounts.length === 0) throw new Error("no spawn account was found");
  return accounts;
}

type Attempt = <T>(name: SignalName, read: () => T | Promise<T>) => Promise<T | undefined>;

/** The machine-wide readings; `attempt` records why one is absent. */
export async function readMachineSignals(ports: ResourcePorts, attempt: Attempt): Promise<ResourceSignals> {
  const cpu = await attempt("machineCpu", () => cpuSomeAvg60(ports.readFile));
  const memory = await attempt("machineMemory", () => memoryOf(ports.machine()));
  const roster = await attempt("headless", ports.roster);
  const accounts = await attempt("accounts", () => spawnAccounts(ports));
  return {
    ...(cpu !== undefined && { cpuSomeAvg60: cpu }),
    ...(memory && { memory }),
    ...(roster && { headless: roster.filter((agent) => agent.surface === "headless" && LIVE_STATES.has(agent.state)).length }),
    ...(accounts && { accounts }),
  };
}

interface QueueAnswer extends PoolAnswer {
  body?: unknown;
}

type QueuePool = GithubApiPool<string, QueueAnswer>;

function failure(error: unknown): QueueAnswer {
  if (!(error instanceof GitHubRequestError)) throw error;
  if (!error.answered) return { headers: {}, message: error.message, networkError: true };
  const headers = Object.fromEntries(Object.entries(error.headers).map(([key, value]) => [key.toLowerCase(), value]));
  return { status: error.status, headers, message: error.message };
}

/** One GET per repo, through the login the factory's other reads use. */
async function sendQueueRead(client: GitHubClient, slug: string): Promise<QueueAnswer> {
  const [owner = "", repo = ""] = slug.split("/");
  try {
    const response = await client.request("GET /repos/{owner}/{repo}/actions/runs", { owner, repo, status: "queued", per_page: 100 });
    return { status: response.status, headers: {}, body: response.data };
  } catch (error) {
    return failure(error);
  }
}

/**
 * Pool state stays in memory: this read runs in a CLI verb that writes nothing to the factory's database, and the pool
 * may settle after that verb has closed it. Its timers are unref'd so a closed pool never keeps the verb alive.
 */
function queuePool(client: GitHubClient): QueuePool {
  return githubApiPool<string, QueueAnswer>({
    identity: "user",
    send: (repo) => sendQueueRead(client, repo),
    clock: { now: Date.now, sleep: (ms) => new Promise<void>((wake) => void setTimeout(wake, ms).unref()) },
    probe: async () => {
      const response = await client.request("GET /rate_limit");
      return { status: response.status, body: response.data };
    },
  });
}

/** A re-run keeps its first `created_at`, so `run_started_at` dates how long it has been queued. */
const QueuedRuns = z.object({
  total_count: z.number().int().nonnegative(),
  workflow_runs: z.array(z.object({ created_at: z.iso.datetime(), run_started_at: z.iso.datetime().nullish() })),
});

function queueOf(body: unknown): RepoQueue["queue"] {
  const parsed = QueuedRuns.safeParse(body);
  if (!parsed.success) return undefined;
  const ages = parsed.data.workflow_runs.map((run) => Date.now() - Date.parse(run.run_started_at ?? run.created_at));
  return { queued: parsed.data.total_count, oldestMinutes: Math.floor(Math.max(0, ...ages) / 60_000) };
}

async function readQueue(pool: QueuePool, repo: string): Promise<RepoQueue> {
  try {
    const answer = await pool.run(POOL_PRIORITY.backstop, "core-read", repo);
    const queue = isPoolUnavailable(answer) || answer.status !== 200 ? undefined : queueOf(answer.body);
    return { repo, ...(queue && { queue }) };
  } catch {
    return { repo };
  }
}

/** Each repo's queued runs; a repo whose read fails, or has not answered by the deadline, comes back with no `queue`. */
export async function readActionsQueues(ports: Pick<ResourcePorts, "github" | "queueTimeoutMs">, repos: readonly string[]): Promise<RepoQueue[]> {
  const pool = queuePool(ports.github());
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => void (timer = setTimeout(resolve, ports.queueTimeoutMs)));
  try {
    return await Promise.all(repos.map((repo) => Promise.race([readQueue(pool, repo), deadline.then((): RepoQueue => ({ repo }))])));
  } finally {
    clearTimeout(timer);
  }
}
