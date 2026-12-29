import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { GateRecord } from "@titan-design/hitl";
import { FACTORY_ANSWER_ALLOWANCES } from "./coordinator-allowances.js";
import { coordinatorEvidencePolicy, stepOf } from "./coordinator-evidence.js";
import { deviceGateAuthorize } from "./device-gates.js";
import { presenceAuthorize } from "./gate-resolve-presence.js";
import { eventLogMigration } from "./event-log/event-log.js";
import { headEpochMigration } from "./head-guard/epoch-store.js";
import { GateAskStore, gateAskMigration } from "./gate-ask-store.js";
import { githubApiPoolMigration } from "./github-api/pool-state.js";
import { GateBatchStore, gateBatchMigration } from "./gate-batch-store.js";
import { botIntentMigration } from "./bot-intent.js";
import { markerTableMigration } from "./markers/marker-table.js";
import { shadowLogMigration } from "./markers/shadow-diff/log.js";
import type { PinSources } from "./markers/pins.js";
import type { EntryBudget } from "./markers/budget.js";
import { beginEntry } from "./markers/entry.js";
import type { CarryProbe } from "./markers/shadow-diff/carry-rows.js";
import type { ShadowSink } from "./markers/shadow.js";
import { mergeLogMigration } from "./merge-log.js";
import { runnerContext } from "./runner/not-after.js";
import { reconcilerCursorMigration } from "./reconciler/cursor.js";
import { SqliteGateStore, gateBriefMigration, gateDelegateMigration, gateEvidenceMigration, gateMigration, gateResolverMigration, gateRuleMigration } from "@titan-design/hitl/sqlite";
import { openDatabase, runMigrations, type Db, type Migration } from "@titan-design/store-sqlite";
import {
  CapabilityVault,
  routedRunner,
  type StepRoute,
  type WorkflowCapability,
  type WorkflowContext,
  type WorkflowEvent,
  workflowMigration,
  workflowNameIndexMigration,
  workflowErrorClassMigration,
  workflowOwnershipMigration,
  type WorkflowRun,
  WorkflowRunStore,
  WorkflowRuntime,
} from "@titan-design/workflow";
import type { ArConfig } from "./autoresearch/config.js";
import { carriedTimeouts, type CarriedTimeout, type CarriedTimeouts } from "./carried-timeouts.js";
import { composeRoutes } from "./compose-routes.js";
import type { ConfigRef } from "./config-ref.js";
import type { ShepherdServices } from "./shepherd/services.js";
import { abandonsOrphan, factoryRegistry } from "./registry/steps/index.js";
import { assertDistinctStepIds, assertNotAfter, assertRegistered, dispatchStepIds, guardedContext, type RegisteredSteps, type WorkflowDefinition } from "./definition.js";

/** State a route set keeps in the factory database: the host runs its migrations after its own and binds it while open. */
export interface DatabaseTenant {
  extraMigrations: readonly Migration[];
  /** Returns the unbind, called before the database closes. */
  bind(db: Db): () => void;
}

/** Routes travel with the tenant they read, so every caller that passes the routes also opens their tables. */
export type FactoryRoutes = readonly StepRoute[] & {
  readonly database?: DatabaseTenant;
  readonly shepherd?: ShepherdServices;
  /** The config file the routes read their live rows through; `/health` reports its stamp. */
  readonly config?: ConfigRef;
  /** Hands routes that start or read other runs the host they run on; returns the unbind, called on close. */
  readonly bindHost?: (host: FactoryHost) => () => void;
  /** Hears every workflow event beside the caller's `onEvent`; one that throws is logged, never fatal. */
  readonly onEvent?: (event: WorkflowEvent) => void;
  /** Workflows only these routes can run, registered beside the host's own; autoresearch's exist only when it is configured. */
  readonly workflows?: readonly WorkflowDefinition[];
  /** The autoresearch config section the routes were built from; the autoresearch commands read it. */
  readonly autoresearch?: ArConfig;
};

export interface FactoryHostOptions {
  dbPath: string;
  workflows: readonly WorkflowDefinition[];
  /** When set, every workflow in `workflows` may declare and call only steps it has an entry for. Routes' own workflows are outside it. */
  registry?: RegisteredSteps;
  routes: FactoryRoutes;
  now?: () => number;
  leaseMs?: number;
  gatePollMs?: number;
  runtimeId?: string;
  onEvent?: (event: WorkflowEvent) => void;
  /** Reached only through `ctx.capability`; serve passes the bot identity's here and nowhere else. */
  capabilities?: Record<string, WorkflowCapability>;
  /** Computes marker verdicts and appends markers beside `step_results` (M1b). Absent by default; serve sets it only under `markers.shadow.enabled`. */
  markerShadow?: { sink: ShadowSink; diffPin?: PinSources["diffPin"]; treeOf?: PinSources["treeOf"]; carryProbe?: CarryProbe; entryBudget?: EntryBudget };
}

export interface PendingGate {
  runId: string;
  stepId: string;
  gate: GateRecord;
}

/** A run `resume` could not drive: parked for a human, or still leased by a process that may be alive. */
export interface HeldRun {
  run: WorkflowRun;
  reason: "recovery_required" | "leased";
}

export interface ResumeReport {
  resumed: WorkflowRun[];
  held: HeldRun[];
  gates: PendingGate[];
  /** Resumed runs this process stopped driving unfinished, because it lost their lease; each can be resumed again. */
  lost?: string[];
}

export interface FactoryHost {
  readonly runtime: WorkflowRuntime;
  /** For writers that keep their own one-transaction append, such as the webhook ingress. */
  readonly db: Db;
  /** The stored runs for reads that need no live run: statuses alone, or a page of history. */
  readonly runs: WorkflowRunStore;
  readonly gates: SqliteGateStore;
  /** Signed batches of merge-gate resolves (`gate resolve-batch`). */
  readonly batches: GateBatchStore;
  /** Gates posted to agent-chat's human queue, so an answer resolves its gate at most once. */
  readonly asks: GateAskStore;
  /** Hydrate every unfinished run, drive each until it ends or waits on a human, then release them. */
  resume(): Promise<ResumeReport>;
  /** Claim every unfinished run whose lease is free and keep driving it; the ids it claimed, never those in `exclude`. Leases stay held until `close()`. */
  adopt(options?: { exclude?: ReadonlySet<string> }): Promise<string[]>;
  pendingGates(): PendingGate[];
  /** Runs per status from the status index, for callers that need totals and must not parse every run's step results. */
  countRuns<S extends WorkflowRun["status"]>(statuses: readonly S[]): Map<S, number>;
  /** Runs that failed since this host opened, only because a ci-wait begun before it opened ran out its own timer. */
  carriedTimeouts(): readonly CarriedTimeout[];
  close(): void;
}

const SETTLED: ReadonlySet<WorkflowRun["status"]> = new Set(["completed", "failed", "cancelled", "recovery_required"]);

/** The migrations every factory database runs; the harness opens its own database from this so it cannot drift from serve. */
export function factoryMigrations(): Migration[] {
  return [gateMigration(1), workflowMigration(2), workflowOwnershipMigration(3), gateResolverMigration(7), gateBriefMigration(13), gateEvidenceMigration(14), gateBatchMigration(15), gateAskMigration(20), gateRuleMigration(27), gateDelegateMigration(28), mergeLogMigration(29), eventLogMigration(30), headEpochMigration(34), githubApiPoolMigration(35), reconcilerCursorMigration(36), botIntentMigration(37), workflowNameIndexMigration(47), markerTableMigration(49), shadowLogMigration(50), workflowErrorClassMigration(52)];
}

/** One SQLite file holds runs, gates and the routes' tenant; 1-3 match the codewatch triage host, 7 follows the shepherd tenant's 4-6, 13 to 15 follow the tenant's 12, the tenant's 16 follows them, 20 follows the tenant's 19, 27 and 28 follow the tenant's 26, 29 is the merge log, 30 the event log, 34 the head epoch, 35 the github-api pool state, 36 the reconciler cursor, 37 the bot intent rows, 47 the run table's workflow-and-status index, 49 the marker table, after the tenant's 48, 50 the shadow disagreement log and 52 the run table's error class, after the tenant's 51, and the tenant's 53 follows it (31-33 are the Shepherd tenant's). */
export function openFactoryHost(options: FactoryHostOptions): FactoryHost {
  if (options.dbPath !== ":memory:") mkdirSync(dirname(options.dbPath), { recursive: true });
  const db = openDatabase(options.dbPath);
  const tenant = options.routes.database;
  runMigrations(db, [...factoryMigrations(), ...(tenant?.extraMigrations ?? [])]);
  const batches = new GateBatchStore(db, options.now);
  const authorize = presenceAuthorize(batches, deviceGateAuthorize, options.now);
  const gates = new SqliteGateStore(db, { migrate: false, requireBrief: true, allowances: FACTORY_ANSWER_ALLOWANCES, evidencePolicy: coordinatorEvidencePolicy, authorize });
  const carried = carriedTimeouts((runId) => runtime.status(runId));
  const runtime: WorkflowRuntime = createRuntime(db, gates, options, carried);
  const unbind = tenant?.bind(db);
  const pendingGates = (): PendingGate[] => listPendingGates(runtime, gates);
  const runs = new WorkflowRunStore(db);
  const host: FactoryHost = {
    runtime,
    db,
    runs,
    gates,
    batches,
    asks: new GateAskStore(db, options.now),
    pendingGates,
    countRuns: (statuses) => runs.countByStatus(statuses),
    carriedTimeouts: () => carried.list(),
    resume: () => resume(runtime, pendingGates, options.gatePollMs ?? 250, options.now ?? Date.now),
    adopt: (adoptOptions) => runtime.hydrate(adoptOptions),
    close: () => void (runtime.shutdown(), unbindHost?.(), unbind?.(), db.close()),
  };
  const unbindHost = options.routes.bindHost?.(host);
  return host;
}

function createRuntime(db: Db, gates: SqliteGateStore, options: FactoryHostOptions, carried: CarriedTimeouts): WorkflowRuntime {
  const runner = routedRunner(options.routes);
  const runtime = new WorkflowRuntime({
    db,
    gates,
    runner,
    now: options.now,
    leaseMs: options.leaseMs,
    gatePollMs: options.gatePollMs,
    runtimeId: options.runtimeId,
    onEvent: composeRoutes(carried, composeRoutes({ onEvent: options.onEvent }, options.routes)).onEvent,
    capabilities: options.capabilities,
  });
  const registered = new Set(options.workflows);
  const drive = shadowDriver(db, options, runtime);
  for (const definition of [...options.workflows, ...(options.routes.workflows ?? [])]) {
    assertDistinctStepIds(definition);
    const registry = registered.has(definition) ? options.registry : undefined;
    if (registry) assertRegistered(definition, registry);
    assertNotAfter(definition, registry);
    runner.assertRoutes(definition.name, dispatchStepIds(definition));
    runtime.register(definition.name, (ctx) => drive(definition, guardedContext(ctx, definition, registry)), { abandonsOrphan, strictReplay: true });
  }
  return runtime;
}

type Drive = (definition: WorkflowDefinition, ctx: WorkflowContext) => Promise<void>;

/**
 * The shadow wraps the guard, so the guard still refuses every undeclared or unregistered call and the shadow answers none.
 * Each drive is one entry: the orphan trap runs when it settles, however it settles, and changes nothing the run records.
 */
function shadowDriver(db: Db, options: FactoryHostOptions, runtime: WorkflowRuntime): Drive {
  const shadow = options.markerShadow;
  if (!shadow) return (definition, ctx) => definition.run(runnerContext(ctx, definition));
  const blobs = { blobDir: join(dirname(options.dbPath), "marker-blobs"), capabilities: new CapabilityVault(options.capabilities ?? {}) };
  const now = (): string => new Date((options.now ?? Date.now)()).toISOString();
  const resultsOf = (runId: string): Record<string, unknown> => runtime.status(runId)?.stepResults ?? {};
  const recordedOf = (runId: string): string[] => Object.keys(resultsOf(runId));
  const deps = { ...shadow, db, blobs, registry: factoryRegistry, now, clock: options.now ?? Date.now, recordedOf, resultsOf, closedRuns: new Set<string>(), sentOrphans: new Set<string>() };
  return async (definition, ctx) => {
    const entry = beginEntry(ctx, definition, deps);
    try {
      await definition.run(runnerContext(entry.ctx, definition, entry.notAfter));
    } finally {
      await entry.end();
    }
  };
}

async function resume(runtime: WorkflowRuntime, pendingGates: () => PendingGate[], pollMs: number, now: () => number): Promise<ResumeReport> {
  const resumedIds = await runtime.hydrate();
  const outcomes = await Promise.all(resumedIds.map((id) => untilSettledOrGated(runtime, pendingGates, id, pollMs)));
  const resumed = resumedIds.map((id) => runtime.status(id)).filter((run): run is WorkflowRun => run !== undefined);
  const lost = resumedIds.filter((_, index) => outcomes[index] === "ownership-lost");
  const report: ResumeReport = { resumed, held: heldRuns(runtime, new Set(resumedIds), now()), gates: pendingGates(), ...(lost.length > 0 ? { lost } : {}) };
  runtime.shutdown();
  return report;
}

/** How a wait on one run ended: the run settled, it waits on a human, or this process no longer drives it and it is still unfinished. */
export type DriveOutcome = "settled" | "gated" | "ownership-lost";

/** A run this runtime dropped unfinished, after its lease lapsed or another owner took it, would never move again here, so the wait ends. */
export async function untilSettledOrGated(runtime: WorkflowRuntime, pendingGates: () => PendingGate[], runId: string, pollMs: number): Promise<DriveOutcome> {
  for (;;) {
    const run = runtime.status(runId);
    if (!run || SETTLED.has(run.status)) return "settled";
    if (run.status === "paused" && pendingGates().some((pending) => pending.runId === runId)) return "gated";
    if (!runtime.isLive(runId)) return "ownership-lost";
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

function heldRuns(runtime: WorkflowRuntime, resumed: ReadonlySet<string>, nowMs: number): HeldRun[] {
  return runtime.list().flatMap((run): HeldRun[] => {
    if (resumed.has(run.id)) return [];
    if (run.status === "recovery_required") return [{ run, reason: "recovery_required" }];
    if (run.owner && Date.parse(run.owner.leaseUntil) > nowMs) return [{ run, reason: "leased" }];
    return [];
  });
}

/** Gate ids are `<runId>/<stepId>` or `<runId>/<stepId>:<n>`; the gate's own id names its step, because the run's current step can still name an older one. */
function listPendingGates(runtime: WorkflowRuntime, gates: SqliteGateStore): PendingGate[] {
  return gates.listPending().flatMap((gate) => {
    const slash = gate.id.indexOf("/");
    if (slash < 0) return [];
    const runId = gate.id.slice(0, slash);
    const run = runtime.status(runId);
    if (!run) return [];
    return [{ runId, stepId: stepOf(gate.id), gate }];
  });
}
