import { fakeGitHub, githubPort, successRun, type FakeGitHub, type GitHubPort } from "@titan-design/github";
import type { OwnerItemDeposit } from "@titan-design/owner-queue";
import { inProcessCaller, type JsonEnvelope } from "@titan-design/registry";
import type { WorkflowDefinition } from "../definition.js";
import type { FactoryHost, FactoryRoutes } from "../host.js";
import { createFactoryRegistry, factoryContext } from "../registry.js";
import type { PrFilesRead } from "../shepherd/git-pr-files.js";
import type { ShepherdPhases } from "../shepherd/phases.js";
import { shepherdPrWorkflow } from "../shepherd/pr.js";
import type { PackageRegistry } from "../shepherd/release.js";
import type { SeatBook } from "../shepherd/seats.js";
import type { ShepherdServices } from "../shepherd/services.js";
import { REPO } from "./land.js";
import { DRIFTED } from "./toolchain.js";
import { shepherdStoreRef } from "../shepherd/store.js";
import type { VisualThreshold } from "../shepherd/visual-delta-read.js";
import { factoryRoutesFor } from "../workflows.js";
import { sleep } from "../workflows/land.js";
import { landPrWorkflow } from "../workflows/land-pr.js";
import { prSnapshot } from "../workflows/pr-snapshot.js";
import type { SpawnGate } from "../shepherd/ports.js";

export const BRANCH = "agent-chat/demo-1";

/** Review says none and every wake is unhandled, so an owner-gated run parks on approve-merge. */
const IDLE_PHASES: ShepherdPhases = {
  wake: async () => ({ kind: "unhandled", reason: "no agent in this test" }),
  review: async () => ({ kind: "none" }),
};

export interface ShepherdFixture {
  fake: FakeGitHub;
  routes: FactoryRoutes;
  workflows: WorkflowDefinition[];
}

export interface FixtureOptions {
  seats?: SeatBook;
  /** Polls never come back, so a run waiting on `sh-await-pr` stays there after its first read. */
  frozen?: boolean;
  /** Defaults to a registry that has every package, so no test reaches npm. */
  registry?: PackageRegistry;
  /** Replaces the port over `fake`, for a test that needs a GitHub with more than one repo. */
  port?: GitHubPort;
  /** Answers every git file read; absent means the serve process's reader, which fetches from GitHub. */
  prFiles?: PrFilesRead;
  /** Wires a PR snapshot over the port on the fixture's clock, as `configuredRoutes` does. */
  snapshot?: boolean;
  /** The spawn gate whose reviewer reading `/health` reports; absent means no gate. */
  spawnGate?: SpawnGate;
  /** Every repo's `shepherd.visualThreshold`; absent means none, so `shepherd visual-delta` refuses. */
  visualThreshold?: VisualThreshold;
  /** `shepherd.releaseAppLogin`; absent means none, so no release re-head keeps or takes the owner's answer. */
  releaseAppLogin?: string;
  /** Task tags read at registration while main is red; absent means no tag marks a fix PR. */
  taskTags?: ShepherdServices["taskTags"];
  /** Files the owner's publish items; absent files none. */
  tellOwner?: (deposit: OwnerItemDeposit) => Promise<void>;
}

/** A fake GitHub whose checks pass on every head, and the factory routes over it on a fake clock. */
export function shepherdFixture(options: FixtureOptions = {}): ShepherdFixture {
  const fake = fakeGitHub();
  fake.onGetPr = (pr) => fake.setRuns(pr.headSha, [successRun("validate", 1), successRun("dag-check", 2)]);
  let clock = 0;
  const tick = async (ms: number, signal: AbortSignal): Promise<void> => ((clock += ms), sleep(1, signal));
  const never = (_ms: number, signal: AbortSignal): Promise<void> => sleep(2 ** 31 - 1, signal);
  const port = options.port ?? githubPort(fake.wire);
  const routes = factoryRoutesFor({
    port,
    store: shepherdStoreRef(),
    now: () => clock,
    sleep: options.frozen ? never : tick,
    registry: options.registry ?? (async () => "trusted"),
    versions: async () => true,
    seats: () => options.seats ?? DEFAULT_SEATS,
    ...(options.prFiles && { prFiles: options.prFiles }),
    ...(options.snapshot && { snapshot: prSnapshot(port, { now: () => clock }) }),
    ...(options.spawnGate && { spawnGate: options.spawnGate }),
    ...(options.visualThreshold && { visualThreshold: () => options.visualThreshold }),
    ...(options.taskTags && { taskTags: options.taskTags }),
    ...(options.releaseAppLogin && { releaseAppLogin: options.releaseAppLogin }),
    ...(options.tellOwner && { tellOwner: options.tellOwner }),
  });
  return { fake, routes, workflows: [shepherdPrWorkflow(IDLE_PHASES), landPrWorkflow()] };
}

/** A seat that lists the fixture repo and grants nothing, so a registration reaches the owner gate as it did unseated. */
const DEFAULT_SEATS: SeatBook = { seats: [{ name: "fixture-seat", remotes: [REPO, "example-org/example-repo", DRIFTED.toLowerCase()], paths: {}, grants: [] }], denied: [] };

export async function callCommand<T>(host: FactoryHost, routes: FactoryRoutes, name: string, args: unknown): Promise<JsonEnvelope<T>> {
  return (await inProcessCaller(createFactoryRegistry(), () => factoryContext(host, routes, "agent"))(name, args)) as JsonEnvelope<T>;
}

export function shepherdRuns(host: FactoryHost): string[] {
  const every = host.runtime.list(["running", "paused", "cancelling", "recovery_required", "completed", "failed", "cancelled"]);
  return every.filter((run) => run.workflowName === "shepherd-pr").map((run) => run.id);
}
