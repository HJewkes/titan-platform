import type { FactoryConfig } from "../config.js";
import { isoWeek } from "../shepherd/stats.js";
import type { Component } from "./lane-components.js";

/*
 * Back-pressure (operating model PROPOSAL 2.3, TP-5453 P4b): a lane admits new work only while it can land it.
 * Pure: lane-signals.ts reads the signals from the factory's own stores, and this file judges them against the limits.
 */

export interface BackPressureLimits {
  /** Work in flight (unmerged PRs plus merged ones not yet deployed) at which the lane admits no new spawn. */
  laneOpenPrs: number;
  /** Shepherd gates waiting on the owner above which no gate-creating task is dispatched. */
  ownerQueue: number;
  /** Complete weeks in a row of task inflow above outflow that pause agent filing in the lane; reported, not enforced. */
  inflowWeeks: number;
}

/** The owner's starting values (2026-11-12); an absent config key means its value here. */
export const DEFAULT_LIMITS: BackPressureLimits = { laneOpenPrs: 3, ownerQueue: 10, inflowWeeks: 2 };

/** Each absent `shepherd.backPressure` key takes the owner's starting value. */
export function limitsOf(config: FactoryConfig): BackPressureLimits {
  const set = config.shepherd?.backPressure ?? {};
  return { laneOpenPrs: set.laneOpenPrs ?? DEFAULT_LIMITS.laneOpenPrs, ownerQueue: set.ownerQueue ?? DEFAULT_LIMITS.ownerQueue, inflowWeeks: set.inflowWeeks ?? DEFAULT_LIMITS.inflowWeeks };
}

/**
 * The resources model's starting values (owner unblock plan 2.3): real limits, each hold stated at the reading it starts at.
 * The machine values are agent-chat's machine-guard defaults, and `headless` is its cap of 10 less 2 slots kept for the owner.
 */
const RESOURCE_LIMITS = {
  cpuSomeAvg60: 40,
  freeMemoryPct: 15,
  memoryPressureLevel: 2,
  headless: 8,
  accountSevenDayPct: 85,
  queuedRuns: 10,
  queuedMinutes: 20,
  repoOpenPrs: 8,
  scoreLostPerOpenPr: 0.5,
} as const;

/** One spawn account's `seven_day` usage; `usedPct` is absent when it could not be read, which counts as no headroom. */
export interface AccountHeadroom {
  account: string;
  usedPct?: number;
}

/** One repo's queued Actions runs; `queue` is absent when the repo's read failed, which holds that repo's lanes only. */
export interface RepoQueue {
  repo: string;
  queue?: { queued: number; oldestMinutes: number };
}

/** What the resources model judges beyond the landing signals; an absent reading is named in `LaneSignals.unread`. */
export interface ResourceSignals {
  /** `/proc/pressure/cpu` `some avg60`, in percent. */
  cpuSomeAvg60?: number;
  memory?: { freePct: number; pressureLevel: number };
  /** Headless agents the broker's roster shows live, machine-wide. */
  headless?: number;
  accounts?: readonly AccountHeadroom[];
  actionsQueue?: readonly RepoQueue[];
  /** Unmerged registered PRs per repo; a repo with none has no entry. */
  repoOpenPrs?: Readonly<Record<string, number>>;
}

/** The signals a lane is judged on; a signal its source could not answer is absent and named in `unread`. */
export interface LaneSignals {
  /** Registered PRs of the lane's tasks whose Shepherd run has not finished. */
  openPrs?: number;
  /** Lane PRs whose run merged no earlier than the oldest commit the running factory build lacks. */
  mergedNotDeployed?: number;
  /** The `initiative/ID` keys behind `mergedNotDeployed`, so a rule counting the same merge elsewhere can skip it. */
  mergedNotDeployedTasks?: readonly string[];
  /** Shepherd gates waiting on the owner, as `titan-factory shepherd waiting` lists them; not the `needs` inbox. */
  ownerQueue?: number;
  reviewers?: { accounts: number; exhausted: number };
  /** The deploy alarm's causes; empty while the deploy is healthy. */
  deployStall?: readonly string[];
  /** Repos whose main is frozen red. */
  redMain?: readonly string[];
  /** Present when `backPressure.model` is `resources`, and then the lane is judged on it in place of the landing holds. */
  resources?: ResourceSignals;
  unread: Readonly<Partial<Record<SignalName, string>>>;
}

/** Which Shepherd registrations belong to the lane, by their `initiative/ID` task key. */
export interface LaneScope {
  inLane: (taskKey: string) => boolean;
}

export type LaneSignalRead = (scope: LaneScope) => Promise<LaneSignals>;

/** `deploy` unread also leaves `mergedNotDeployed` and `deployStall` absent: both are judged from the deploy reading. */
export type SignalName = "openPrs" | "ownerQueue" | "reviewers" | "deploy" | "redMain" | "machineCpu" | "machineMemory" | "headless" | "accounts" | "actionsQueue" | "repoOpenPrs";

type LandingCode = "lane-open-prs" | "merged-not-deployed" | "owner-queue";
type ResourceCode = "machine-cpu" | "machine-memory" | "machine-headless" | "account-headroom" | "actions-queue" | "repo-open-prs";
type HoldCode = LandingCode | ResourceCode | "reviewer-limit" | "dependency-stalled" | "signal-unreadable";

interface Hold {
  code: HoldCode;
  /** `lane` holds every spawn in the lane; `gate-creating` holds only tasks that list owner steps. */
  scope: "lane" | "gate-creating";
  numbers: Record<string, number>;
  detail: string;
}

/** The unmerged PRs of the lane's fullest repo against the repo cap; `free` is what the cap still lets the lane open. */
type RepoSlots = Record<"repoOpenPrs" | "repoOpenPrsLimit" | "free", number>;

export interface Admission {
  decision: "admit" | "hold";
  holds: Hold[];
  /** Resources model only: what the lane's open PRs add to each task's rank score, zero or less. */
  scoreAdjustment?: number;
  /** Resources model only: the lane's slots under the repo cap; absent when the per-repo count was not read. */
  repoSlots?: RepoSlots;
  /** Resources model only: the accounts no implementer may spawn on, at their weekly limit or unread. */
  skippedAccounts?: string[];
}

function prHolds(signals: LaneSignals, limit: number): Hold[] {
  if (signals.openPrs === undefined) return [];
  const merged = signals.mergedNotDeployed ?? 0;
  const numbers = { open: signals.openPrs, mergedNotDeployed: merged, limit };
  if (signals.openPrs >= limit) return [{ code: "lane-open-prs", scope: "lane", numbers, detail: `${signals.openPrs} unmerged PR(s) at a limit of ${limit}` }];
  if (signals.openPrs + merged >= limit) {
    return [{ code: "merged-not-deployed", scope: "lane", numbers, detail: `${signals.openPrs} unmerged and ${merged} merged-not-deployed PR(s) at a limit of ${limit}` }];
  }
  return [];
}

function ownerQueueHolds(count: number | undefined, limit: number): Hold[] {
  if (count === undefined || count <= limit) return [];
  return [{ code: "owner-queue", scope: "gate-creating", numbers: { items: count, limit }, detail: `${count} gate(s) waiting on the owner, above a limit of ${limit}` }];
}

function reviewerHolds(reviewers: LaneSignals["reviewers"]): Hold[] {
  if (reviewers === undefined || reviewers.exhausted < reviewers.accounts) return [];
  return [{ code: "reviewer-limit", scope: "lane", numbers: { ...reviewers }, detail: `all ${reviewers.accounts} reviewer account(s) are at their usage limit` }];
}

interface Stalls {
  deployCauses: number;
  redMainRepos: number;
  /** Named components whose health could not be read; each counts as stalled. */
  unreadComponents: number;
}

/** An unmapped lane depends on every component; an unread signal there is held by `signal-unreadable` instead. */
function everyStall(signals: LaneSignals): Stalls {
  return { deployCauses: signals.deployStall?.length ?? 0, redMainRepos: signals.redMain?.length ?? 0, unreadComponents: 0 };
}

function healthRead(signals: LaneSignals, isDeploy: boolean): boolean {
  if (isDeploy) return signals.unread.deploy === undefined && signals.deployStall !== undefined;
  return signals.unread.redMain === undefined && signals.redMain !== undefined;
}

function namedStalls(signals: LaneSignals, components: readonly Component[]): Stalls {
  const stalls: Stalls = { deployCauses: 0, redMainRepos: 0, unreadComponents: 0 };
  const red = new Set(signals.redMain?.map((repo) => repo.toLowerCase()));
  for (const component of components) {
    const isDeploy = component === "factory-deploy";
    if (!healthRead(signals, isDeploy)) stalls.unreadComponents += 1;
    else if (isDeploy) stalls.deployCauses = signals.deployStall?.length ?? 0;
    else if (red.has(component.slice("main:".length).toLowerCase())) stalls.redMainRepos += 1;
  }
  return stalls;
}

/** A deploy stall or red main holds the lane only through a component it depends on (`lane-components.ts`). */
function dependencyHolds(signals: LaneSignals, components: readonly Component[] | undefined): Hold[] {
  const stalls = components === undefined ? everyStall(signals) : namedStalls(signals, components);
  const { deployCauses, redMainRepos, unreadComponents } = stalls;
  if (deployCauses + redMainRepos + unreadComponents === 0) return [];
  const parts = [
    deployCauses > 0 && `deploy alarm (${deployCauses} cause(s))`,
    redMainRepos > 0 && `red main in ${redMainRepos} repo(s)`,
    unreadComponents > 0 && `${unreadComponents} component(s) unreadable`,
  ];
  const scope = components === undefined ? "the lane has no component mapping, so it depends on every component" : `the lane depends on ${components.join(", ")}`;
  return [{ code: "dependency-stalled", scope: "lane", numbers: { ...stalls }, detail: `${parts.filter(Boolean).join(", ")}; ${scope}` }];
}

/** A signal nobody could read holds what it guards, so an outage never reads as headroom. */
function unreadHolds(unread: LaneSignals["unread"]): Hold[] {
  return Object.entries(unread).map(([signal, why]) => ({
    code: "signal-unreadable" as const,
    scope: signal === "ownerQueue" ? ("gate-creating" as const) : ("lane" as const),
    numbers: {},
    detail: `${signal}: ${why}`,
  }));
}

const laneHold = (code: HoldCode, numbers: Record<string, number>, detail: string): Hold => ({ code, scope: "lane", numbers, detail });

function machineHolds({ cpuSomeAvg60: cpu, memory, headless }: ResourceSignals): Hold[] {
  const { cpuSomeAvg60, freeMemoryPct, memoryPressureLevel, headless: cap } = RESOURCE_LIMITS;
  const holds: Hold[] = [];
  if (cpu !== undefined && cpu >= cpuSomeAvg60) holds.push(laneHold("machine-cpu", { cpuSomeAvg60: cpu, cpuLimit: cpuSomeAvg60 }, `CPU pressure some avg60 ${cpu}% at a limit of ${cpuSomeAvg60}%`));
  if (memory !== undefined && (memory.freePct < freeMemoryPct || memory.pressureLevel >= memoryPressureLevel)) {
    const numbers = { freeMemoryPct: memory.freePct, freeMemoryFloor: freeMemoryPct, memoryPressureLevel: memory.pressureLevel };
    holds.push(laneHold("machine-memory", numbers, `memory ${memory.freePct}% free (floor ${freeMemoryPct}%), pressure level ${memory.pressureLevel} (limit ${memoryPressureLevel})`));
  }
  if (headless !== undefined && headless >= cap) holds.push(laneHold("machine-headless", { headless, headlessLimit: cap }, `${headless} live headless agent(s) at a limit of ${cap}`));
  return holds;
}

/** The headless agents the machine may still start under the cap; undefined when the roster was not read. */
export function machineSlots({ headless }: ResourceSignals): number | undefined {
  return headless === undefined ? undefined : Math.max(0, RESOURCE_LIMITS.headless - headless);
}

const hasHeadroom = ({ usedPct }: AccountHeadroom): boolean => usedPct !== undefined && usedPct < RESOURCE_LIMITS.accountSevenDayPct;

function accountHolds(accounts: ResourceSignals["accounts"]): Hold[] {
  if (accounts === undefined || accounts.some(hasHeadroom)) return [];
  const unread = accounts.filter((account) => account.usedPct === undefined).length;
  const limit = RESOURCE_LIMITS.accountSevenDayPct;
  const detail = `none of ${accounts.length} spawn account(s) reads under ${limit}% seven_day; ${unread} unread`;
  return [laneHold("account-headroom", { accounts: accounts.length, accountsUnread: unread, sevenDayLimit: limit }, detail)];
}

/** The lower-cased repos a lane lands in; undefined when the lane is unmapped, which means every repo. */
function laneRepos(components: readonly Component[] | undefined): ReadonlySet<string> | undefined {
  return components && new Set(components.filter((component) => component !== "factory-deploy").map((component) => component.slice("main:".length).toLowerCase()));
}

type Queue = NonNullable<RepoQueue["queue"]>;

function longQueueHolds(queues: readonly Queue[]): Hold[] {
  const { queuedRuns: queuedRunsLimit, queuedMinutes: queuedMinutesLimit } = RESOURCE_LIMITS;
  const over = queues.filter((queue) => queue.queued > queuedRunsLimit || queue.oldestMinutes > queuedMinutesLimit);
  if (over.length === 0) return [];
  const queuedRuns = Math.max(...over.map((queue) => queue.queued));
  const oldestMinutes = Math.max(...over.map((queue) => queue.oldestMinutes));
  const detail = `Actions queue past the limit in ${over.length} repo(s) of the lane: at most ${queuedRuns} queued, oldest ${oldestMinutes} min`;
  return [laneHold("actions-queue", { queuedRuns, oldestMinutes, queuedRunsLimit, queuedMinutesLimit }, detail)];
}

/** Holds only the lanes of a queued-up repo; a lane's repo with no reading holds that lane as unreadable. */
function queueHolds(queues: ResourceSignals["actionsQueue"], repos: ReadonlySet<string> | undefined): Hold[] {
  if (queues === undefined) return [];
  const byRepo = new Map(queues.map(({ repo, queue }) => [repo.toLowerCase(), queue]));
  const read = [...(repos ?? byRepo.keys())].map((repo) => byRepo.get(repo));
  const known = read.filter((queue) => queue !== undefined);
  const unread = read.length - known.length;
  const holds = longQueueHolds(known);
  if (unread > 0) holds.push(laneHold("signal-unreadable", {}, `actionsQueue: no reading for ${unread} repo(s) of the lane`));
  return holds;
}

function repoSlotsOf(open: ResourceSignals["repoOpenPrs"], repos: ReadonlySet<string> | undefined): RepoSlots | undefined {
  if (open === undefined) return undefined;
  const limit = RESOURCE_LIMITS.repoOpenPrs;
  const counts = Object.entries(open).filter(([repo]) => repos === undefined || repos.has(repo.toLowerCase())).map(([, count]) => count);
  const most = Math.max(0, ...counts);
  return { repoOpenPrs: most, repoOpenPrsLimit: limit, free: Math.max(0, limit - most) };
}

function repoPrHolds(slots: RepoSlots | undefined): Hold[] {
  if (slots === undefined || slots.free > 0) return [];
  const { repoOpenPrs, repoOpenPrsLimit } = slots;
  return [laneHold("repo-open-prs", { repoOpenPrs, repoOpenPrsLimit }, `${repoOpenPrs} unmerged PR(s) in one repo of the lane at a limit of ${repoOpenPrsLimit}`)];
}

const decide = (holds: Hold[]): Admission => ({ decision: holds.some((hold) => hold.scope === "lane") ? "hold" : "admit", holds });

/** The resources model: the lane's open PRs lower its rank instead of holding it, and the owner's queue is information only. */
function admitOnResources(signals: LaneSignals, resources: ResourceSignals, components: readonly Component[] | undefined): Admission {
  const repos = laneRepos(components);
  const repoSlots = repoSlotsOf(resources.repoOpenPrs, repos);
  const unread = { ...signals.unread };
  delete unread.ownerQueue;
  const holds = [
    ...machineHolds(resources),
    ...accountHolds(resources.accounts),
    ...queueHolds(resources.actionsQueue, repos),
    ...repoPrHolds(repoSlots),
    ...reviewerHolds(signals.reviewers),
    ...dependencyHolds(signals, components),
    ...unreadHolds(unread),
  ];
  const skippedAccounts = (resources.accounts ?? []).filter((account) => !hasHeadroom(account)).map(({ account }) => account);
  return { ...decide(holds), scoreAdjustment: 0 - (signals.openPrs ?? 0) * RESOURCE_LIMITS.scoreLostPerOpenPr, ...(repoSlots && { repoSlots }), skippedAccounts };
}

/** Admit or hold the lane, with every hold that applies and the numbers behind it; `components` undefined means every component. */
export function admitLane(signals: LaneSignals, limits: BackPressureLimits, components?: readonly Component[]): Admission {
  if (signals.resources !== undefined) return admitOnResources(signals, signals.resources, components);
  return decide([
    ...prHolds(signals, limits.laneOpenPrs),
    ...ownerQueueHolds(signals.ownerQueue, limits.ownerQueue),
    ...reviewerHolds(signals.reviewers),
    ...dependencyHolds(signals, components),
    ...unreadHolds(signals.unread),
  ]);
}

/** The holds that keep one task back: every lane hold, and gate-creating holds when the task lists owner steps. */
export function holdsFor(admission: Admission, ownerSteps: readonly unknown[] | undefined): Hold[] {
  const gateCreating = (ownerSteps?.length ?? 0) > 0;
  return admission.holds.filter((hold) => hold.scope === "lane" || gateCreating);
}

export interface LaneTask {
  created: string;
  doneAt: string | null;
}

interface FlowWeek {
  week: string;
  inflow: number;
  outflow: number;
}

export interface Filing {
  /** True when every one of the last `weeks` complete ISO weeks had inflow above outflow. */
  paused: boolean;
  weeks: FlowWeek[];
}

const WEEK_MS = 7 * 24 * 60 * 60_000;

const weekOf = (date: string | null): string | undefined => {
  const at = date === null ? Number.NaN : Date.parse(date);
  return Number.isNaN(at) ? undefined : isoWeek(at);
};

/** Tasks created against tasks done in each of the `count` complete ISO weeks before `now`'s, oldest first. */
export function filingFlow(tasks: readonly LaneTask[], now: number, count: number): Filing {
  const weeks = Array.from({ length: count }, (_, at) => isoWeek(now - (count - at) * WEEK_MS));
  const flow = weeks.map((week) => ({
    week,
    inflow: tasks.filter((task) => weekOf(task.created) === week).length,
    outflow: tasks.filter((task) => weekOf(task.doneAt) === week).length,
  }));
  return { paused: flow.length > 0 && flow.every((week) => week.inflow > week.outflow), weeks: flow };
}
