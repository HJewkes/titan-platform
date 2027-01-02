import type { Verbs } from "../cli-types.js";
import { checkedDeploy } from "../cli-shepherd.js";
import { configPath, loadConfig } from "../config.js";
import { deployBlockOf, type DeployHealth } from "../deploy-health.js";
import { EXIT } from "../exit-codes.js";
import type { FactoryHost, FactoryRoutes } from "../host.js";
import { errorMessage } from "../narrow.js";
import { probeServe } from "../serve-probe.js";
import { FACTORY_PORT } from "../serve.js";
import { DEFAULT_ACCOUNT } from "../shepherd/account-limit.js";
import { AccountLimitStore } from "../shepherd/account-store.js";
import { FreezeStore } from "../shepherd/freeze.js";
import { FINISHED_PHASES } from "../shepherd/step-phase.js";
import { waitingGates } from "../shepherd/waiting.js";
import { LIST_FILTER, runFinished, waitingFilter, watchRows } from "../shepherd/watch-rows.js";
import type { LaneScope, LaneSignalRead, LaneSignals, RepoQueue, ResourceSignals, SignalName } from "./back-pressure.js";
import { laneComponents } from "./lane-components.js";
import { readActionsQueues, readMachineSignals, resourcePorts, type ResourcePorts } from "./resource-signals.js";

/** The factory config's `shepherd.repos`, as `laneComponents` reads it. */
type ConfiguredRepos = NonNullable<Parameters<typeof laneComponents>[2]>;

type Unread = Partial<Record<SignalName, string>>;

/** A merge within this many minutes of the oldest commit the running build lacks counts as not deployed; covers the whole-minute rounding. */
const ROUNDING_SLACK_MIN = 1;

/** serve's `/health` deploy block, with git's reading of origin/main past the running build, exactly as `shepherd status` reads it. */
async function readDeploy(verbs: Verbs): Promise<DeployHealth> {
  const probe = await probeServe(FACTORY_PORT, verbs.deps.serveWaitMs);
  if (probe.state !== "up") throw new Error(`titan-factory serve did not answer /health (${probe.state})`);
  const block = await checkedDeploy(verbs, deployBlockOf(probe.health));
  if (block === null) throw new Error("serve's /health keeps no deploy block");
  return block;
}

/** The instant before which every lane merge is in the running build, grace window or not; undefined when nothing waits to deploy. */
export function deployCutoff(deploy: DeployHealth, now: number): number | undefined {
  if (deploy.waitingSince !== undefined) return deploy.waitingSince - ROUNDING_SLACK_MIN * 60_000;
  return deploy.behind > 0 ? now - (deploy.behindMinutes + ROUNDING_SLACK_MIN) * 60_000 : undefined;
}

type MergeRow = { task: string; outcome?: { kind: string } | null | undefined; phaseSince: string };

export const mergedSince = (rows: readonly MergeRow[], cutoff: number | undefined): MergeRow[] =>
  rows.filter((row) => row.outcome?.kind === "merged" && cutoff !== undefined && Date.parse(row.phaseSince) >= cutoff);

/** Lane PRs from Shepherd's watch rows: only lane runs still going, or finished since the cutoff, are loaded. */
type PrCounts = Pick<LaneSignals, "openPrs" | "mergedNotDeployed" | "mergedNotDeployedTasks">;

async function prCounts(host: FactoryHost, routes: FactoryRoutes, scope: LaneScope, cutoff: number | undefined): Promise<PrCounts> {
  if (!routes.shepherd) throw new Error("this host was opened without the shepherd routes");
  const since = cutoff === undefined ? undefined : new Date(cutoff).toISOString();
  const rows = await watchRows(host, routes.shepherd, (registration, status) => scope.inLane(registration.task) && (!runFinished(status) || (since !== undefined && registration.updatedAt >= since)));
  const undeployed = mergedSince(rows, cutoff);
  const openPrs = rows.filter((row) => !FINISHED_PHASES.has(row.phase)).length;
  return { openPrs, mergedNotDeployed: undeployed.length, mergedNotDeployedTasks: undeployed.map((row) => row.task) };
}

/** Every configured reviewer account, and how many the account-limit store holds exhausted now. */
function reviewerCounts(host: FactoryHost, env: NodeJS.ProcessEnv): NonNullable<LaneSignals["reviewers"]> {
  const review = loadConfig(configPath(env)).shepherd?.review;
  const dirs = [...new Set([review?.configDir ?? DEFAULT_ACCOUNT, ...(review?.fallbackConfigDirs ?? [])])];
  const store = new AccountLimitStore(host.db);
  return { accounts: dirs.length, exhausted: dirs.filter((dir) => store.exhausted(dir) !== undefined).length };
}

/** The Shepherd gates `titan-factory shepherd waiting` lists under "waiting on the owner", read the way that command reads them. */
async function ownerQueueCount(host: FactoryHost, routes: FactoryRoutes): Promise<number> {
  if (!routes.shepherd) throw new Error("this host was opened without the shepherd routes");
  return waitingGates(await watchRows(host, routes.shepherd, waitingFilter(host))).owner.length;
}

async function attempt<T>(unread: Unread, names: readonly SignalName[], read: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    for (const name of names) unread[name] ??= errorMessage(error);
    return undefined;
  }
}

type HostSignals = Pick<LaneSignals, "openPrs" | "mergedNotDeployed" | "mergedNotDeployedTasks" | "ownerQueue" | "reviewers" | "redMain">;

/** How long after its last change a finished registration still names a repo whose Actions queue is read. */
const REPO_ACTIVE_MS = 30 * 24 * 60 * 60_000;

/** Unmerged registered PRs per lower-cased repo, whichever lane or author they belong to. */
async function repoOpenPrs(host: FactoryHost, routes: FactoryRoutes): Promise<Record<string, number>> {
  if (!routes.shepherd) throw new Error("this host was opened without the shepherd routes");
  const counts: Record<string, number> = {};
  for (const row of await watchRows(host, routes.shepherd, LIST_FILTER.active)) {
    if (FINISHED_PHASES.has(row.phase) || row.phase === "post-merge") continue;
    const repo = row.repo.toLowerCase();
    counts[repo] = (counts[repo] ?? 0) + 1;
  }
  return counts;
}

interface QueueRepos {
  /** Repos with a recent or live registration; an unread queue here holds unmapped lanes too. */
  recent: string[];
  /** Repos only the lane map names; an unread queue here holds just the lanes mapped to it. */
  mapped: string[];
}

/** The lower-cased repos that the lanes of every initiative named in the config or by a registration land in. */
function mappedRepos(registrations: readonly { task: string }[], configured: ConfiguredRepos): string[] {
  const tagged = Object.values(configured).flatMap(({ initiative }) => (initiative === undefined ? [] : [initiative]));
  const initiatives = new Set([...tagged, ...registrations.map(({ task }) => task.split("/")[0] ?? "")]);
  const components = [...initiatives].flatMap((initiative) => laneComponents({ initiative }, undefined, configured) ?? []);
  return components.flatMap((component) => (component === "factory-deploy" ? [] : [component.slice("main:".length).toLowerCase()]));
}

function queueRepos(host: FactoryHost, routes: FactoryRoutes, configured: ConfiguredRepos): QueueRepos {
  if (!routes.shepherd) throw new Error("this host was opened without the shepherd routes");
  const registrations = routes.shepherd.store.get().all();
  const since = new Date(Date.now() - REPO_ACTIVE_MS).toISOString();
  const statuses = host.runs.statuses();
  const live = (runId: string): boolean => {
    const status = statuses.get(runId);
    return status !== undefined && !runFinished(status);
  };
  const active = registrations.filter((registration) => registration.updatedAt >= since || live(registration.runId));
  const recent = new Set(active.map((registration) => registration.repo.toLowerCase()));
  const mapped = new Set(mappedRepos(registrations, configured).filter((repo) => !recent.has(repo)));
  return { recent: [...recent], mapped: [...mapped] };
}

type RepoSignals = Pick<ResourceSignals, "repoOpenPrs"> & { repos?: QueueRepos };

async function readRepos(host: FactoryHost, routes: FactoryRoutes, configured: ConfiguredRepos, unread: Unread): Promise<RepoSignals> {
  const open = await attempt(unread, ["repoOpenPrs"], () => repoOpenPrs(host, routes));
  const repos = await attempt(unread, ["actionsQueue"], () => queueRepos(host, routes, configured));
  return { ...(open && { repoOpenPrs: open }), ...(repos && { repos }) };
}

/** Without the deploy reading no merge can be judged deployed, so the merged count is left unread with it. */
async function readHost(verbs: Verbs, host: FactoryHost, routes: FactoryRoutes, scope: LaneScope, deploy: DeployHealth | undefined, unread: Unread): Promise<HostSignals> {
  const cutoff = deploy && deployCutoff(deploy, Date.now());
  const prs = await attempt(unread, ["openPrs"], () => prCounts(host, routes, scope, cutoff));
  const reviewers = await attempt(unread, ["reviewers"], () => reviewerCounts(host, verbs.io.env));
  const ownerQueue = await attempt(unread, ["ownerQueue"], () => ownerQueueCount(host, routes));
  const redMain = await attempt(unread, ["redMain"], () => new FreezeStore(host.db).activeFreezes().map((freeze) => freeze.repo));
  return {
    ...(prs?.openPrs !== undefined && { openPrs: prs.openPrs }),
    ...(prs?.mergedNotDeployed !== undefined && deploy !== undefined && { mergedNotDeployed: prs.mergedNotDeployed, mergedNotDeployedTasks: prs.mergedNotDeployedTasks }),
    ...(reviewers && { reviewers }),
    ...(ownerQueue !== undefined && { ownerQueue }),
    ...(redMain && { redMain }),
  };
}

interface HostRead {
  signals: HostSignals;
  repos: RepoSignals;
}

/** `configured` is the config's `shepherd.repos` under the resources model; undefined reads no repo signal. */
async function hostSignals(verbs: Verbs, scope: LaneScope, deploy: DeployHealth | undefined, configured: ConfiguredRepos | undefined, unread: Unread): Promise<HostRead> {
  let read: HostRead = { signals: {}, repos: {} };
  const names: SignalName[] = ["openPrs", "ownerQueue", "reviewers", "redMain", ...(configured ? (["repoOpenPrs", "actionsQueue"] as const) : [])];
  await attempt(unread, names, () =>
    verbs.withHost(async (host, routes) => {
      const signals = await readHost(verbs, host, routes, scope, deploy, unread);
      read = { signals, repos: configured ? await readRepos(host, routes, configured, unread) : {} };
      return EXIT.OK;
    }),
  );
  return read;
}

/** A mapped repo's failed read is left out, because an unmapped lane is judged on every repo listed here. */
async function readQueues(ports: ResourcePorts, { recent, mapped }: QueueRepos): Promise<RepoQueue[]> {
  const queues = await readActionsQueues(ports, [...recent, ...mapped]);
  return queues.filter(({ repo, queue }) => queue !== undefined || recent.includes(repo));
}

async function readResources(ports: ResourcePorts, { repos, ...open }: RepoSignals, unread: Unread): Promise<ResourceSignals> {
  const [machine, actionsQueue] = await Promise.all([
    readMachineSignals(ports, (name, read) => attempt(unread, [name], read)),
    repos && attempt(unread, ["actionsQueue"], () => readQueues(ports, repos)),
  ]);
  return { ...machine, ...open, ...(actionsQueue && { actionsQueue }) };
}

/**
 * Reads each signal from the factory's own stores and serve's `/health`, and under `backPressure.model: "resources"` the
 * machine, the broker's roster, the account readings and each repo's Actions queue too; reads only.
 */
export function liveLaneSignals(verbs: Verbs, given: Partial<ResourcePorts> = {}): LaneSignalRead {
  return async (scope) => {
    const unread: Unread = {};
    const shepherd = loadConfig(configPath(verbs.io.env)).shepherd;
    const onResources = shepherd?.backPressure?.model === "resources";
    const deploy = await attempt(unread, ["deploy"], () => readDeploy(verbs));
    const { signals, repos } = await hostSignals(verbs, scope, deploy, onResources ? (shepherd.repos ?? {}) : undefined, unread);
    const resources = onResources ? await readResources({ ...resourcePorts(verbs.io.env, shepherd.agentChatBin), ...given }, repos, unread) : undefined;
    return { ...signals, ...(deploy && { deployStall: deploy.alarm ? deploy.causes : [] }), ...(resources && { resources }), unread };
  };
}
