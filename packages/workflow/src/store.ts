import { hasColumn, nowIso, quoteIdent, type Db, type Migration } from "@titan-design/store-sqlite";
import type { ActiveStep, StepResult, WorkflowOwnerFence, WorkflowRun, WorkflowStatus } from "./types.js";

export const DEFAULT_RUN_TABLE = "workflow_run";

export function workflowRunTableDdl(name: string = DEFAULT_RUN_TABLE): string {
  const t = quoteIdent(name);
  return `
    CREATE TABLE IF NOT EXISTS ${t} (
      id                  TEXT PRIMARY KEY,
      workflow_name       TEXT NOT NULL,
      params              TEXT NOT NULL,
      status              TEXT NOT NULL,
      current_step        TEXT,
      step_results        TEXT NOT NULL DEFAULT '{}',
      active_steps        TEXT NOT NULL DEFAULT '{}',
      started_at          TEXT NOT NULL,
      completed_at        TEXT,
      error               TEXT,
      revision            INTEGER NOT NULL DEFAULT 0,
      owner_generation    INTEGER NOT NULL DEFAULT 0,
      owner_runtime_id    TEXT,
      owner_lease_until   TEXT,
      definition_version  TEXT,
      error_class         TEXT
    );
    CREATE INDEX IF NOT EXISTS ${quoteIdent(`${name}_status`)} ON ${t}(status);
    CREATE INDEX IF NOT EXISTS ${quoteIdent(`${name}_owner_lease`)} ON ${t}(owner_lease_until);
    ${workflowNameIndexDdl(name)}
    ${finishedIndexDdl(name)}
  `;
}

/** Holds everything `page` filters and sorts on. `completed_at` is stored after the step results, so reading it from a row reads them too. */
function finishedIndexDdl(name: string): string {
  return `CREATE INDEX IF NOT EXISTS ${quoteIdent(`${name}_finished`)} ON ${quoteIdent(name)}(status, completed_at, id);`;
}

function workflowNameIndexDdl(name: string): string {
  return `CREATE INDEX IF NOT EXISTS ${quoteIdent(`${name}_workflow_status`)} ON ${quoteIdent(name)}(workflow_name, status);`;
}

/** Adds the (workflow_name, status) index when an earlier workflowMigration already created the table. */
export function workflowNameIndexMigration(version: number, name: string = DEFAULT_RUN_TABLE): Migration {
  return { version, name: `workflow-name-index:${name}`, up: (db) => db.exec(workflowNameIndexDdl(name)) };
}

/** Creates a fresh table. Existing deployments also add workflowOwnershipMigration once. */
export function workflowMigration(version: number, name: string = DEFAULT_RUN_TABLE): Migration {
  return { version, name: `workflow:${name}`, up: (db) => db.exec(workflowRunTableDdl(name)) };
}

/** Adds fencing columns when an earlier workflowMigration already created the table. */
export function workflowOwnershipMigration(version: number, name: string = DEFAULT_RUN_TABLE): Migration {
  return {
    version,
    name: `workflow-ownership:${name}`,
    up: (db) => {
      const t = quoteIdent(name);
      addColumn(db, name, "revision", `${t} ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`);
      addColumn(db, name, "owner_generation", `${t} ADD COLUMN owner_generation INTEGER NOT NULL DEFAULT 0`);
      addColumn(db, name, "owner_runtime_id", `${t} ADD COLUMN owner_runtime_id TEXT`);
      addColumn(db, name, "owner_lease_until", `${t} ADD COLUMN owner_lease_until TEXT`);
      db.exec(`CREATE INDEX IF NOT EXISTS ${quoteIdent(`${name}_owner_lease`)} ON ${t}(owner_lease_until)`);
    },
  };
}

/** Adds the run's pinned definition version when an earlier workflowMigration already created the table. */
export function workflowDefinitionVersionMigration(version: number, name: string = DEFAULT_RUN_TABLE): Migration {
  return {
    version,
    name: `workflow-definition-version:${name}`,
    up: (db) => addColumn(db, name, "definition_version", `${quoteIdent(name)} ADD COLUMN definition_version TEXT`),
  };
}

/** Adds a failed run's structured class when an earlier workflowMigration already created the table. */
export function workflowErrorClassMigration(version: number, name: string = DEFAULT_RUN_TABLE): Migration {
  return {
    version,
    name: `workflow-error-class:${name}`,
    up: (db) => addColumn(db, name, "error_class", `${quoteIdent(name)} ADD COLUMN error_class TEXT`),
  };
}

/** A pinned run cannot be stored in a table that would silently drop its pin. */
export class WorkflowStoreSchemaOutdated extends Error {
  constructor(readonly table: string) {
    super(`workflow table ${table} has no definition_version column; run workflowDefinitionVersionMigration`);
    this.name = "WorkflowStoreSchemaOutdated";
  }
}

export class WorkflowOwnershipLostError extends Error {
  constructor(readonly runId: string) {
    super(`workflow ownership lost for ${runId}`);
    this.name = "WorkflowOwnershipLostError";
  }
}

interface RawRunRow {
  id: string;
  workflow_name: string;
  params: string;
  status: WorkflowStatus;
  current_step: string | null;
  step_results: string;
  active_steps: string;
  started_at: string;
  completed_at: string | null;
  error: string | null;
  revision: number;
  owner_generation: number;
  owner_runtime_id: string | null;
  owner_lease_until: string | null;
  definition_version?: string | null;
  error_class?: string | null;
}

const STATUSES: ReadonlySet<string> = new Set<WorkflowStatus>(["running", "paused", "cancelling", "recovery_required", "completed", "failed", "cancelled"]);
const isStatus = (value: unknown): value is WorkflowStatus => typeof value === "string" && STATUSES.has(value);

/** The statuses of a run still owed work: a runtime may claim it, and everything else is final. */
export const ACTIVE_STATUSES: readonly WorkflowStatus[] = ["running", "paused", "cancelling", "recovery_required"];

/** Durable workflow rows with independent runtime ownership and revision fencing. */
export class WorkflowRunStore {
  private readonly table: string;
  private classed = false;

  constructor(private readonly db: Db, private readonly name: string = DEFAULT_RUN_TABLE) {
    this.table = quoteIdent(name);
  }

  create(run: WorkflowRun): void {
    const pinnable = hasColumn(this.db, this.name, "definition_version");
    if (!pinnable && run.definitionVersion !== undefined) throw new WorkflowStoreSchemaOutdated(this.name);
    this.db.prepare(
      `INSERT INTO ${this.table}
       (id, workflow_name, params, status, current_step, step_results, active_steps, started_at, completed_at, error,
        revision, owner_generation, owner_runtime_id, owner_lease_until${pinnable ? ", definition_version" : ""})
       VALUES (@id, @workflowName, @params, @status, @currentStep, @stepResults, @activeSteps, @startedAt, @completedAt,
        @error, @revision, @ownerGeneration, NULL, NULL${pinnable ? ", @definitionVersion" : ""})`,
    ).run(pinnable ? { ...columns(run), definitionVersion: run.definitionVersion ?? null } : columns(run));
  }

  get(id: string): WorkflowRun | undefined {
    const raw = this.db.prepare<[string], RawRunRow>(`SELECT * FROM ${this.table} WHERE id = ?`).get(id);
    return raw ? toRun(raw) : undefined;
  }

  listByStatus(statuses: readonly WorkflowStatus[]): WorkflowRun[] {
    return this.runsWhere("status IN (SELECT value FROM json_each(?))", JSON.stringify(statuses));
  }

  /** One workflow's runs of `statuses`, so a caller that reads a single workflow never loads or parses another's step results. */
  listByWorkflow(workflowName: string, statuses: readonly WorkflowStatus[]): WorkflowRun[] {
    return this.runsWhere("workflow_name = ? AND status IN (SELECT value FROM json_each(?))", workflowName, JSON.stringify(statuses));
  }

  private runsWhere(condition: string, ...params: string[]): WorkflowRun[] {
    const rows = this.db.prepare<string[], RawRunRow>(`SELECT * FROM ${this.table} WHERE ${condition} ORDER BY started_at`).all(...params);
    return rows.map(toRun);
  }

  /** Counts from the status index alone: a caller that only needs totals never loads or parses a run's step results. */
  countByStatus<S extends WorkflowStatus>(statuses: readonly S[]): Map<S, number> {
    const count = this.db.prepare(`SELECT COUNT(*) FROM ${this.table} WHERE status = ?`).pluck();
    return new Map(statuses.map((status) => [status, Number(count.get(status))]));
  }

  claim(id: string, runtimeId: string, leaseUntil: string, at: string): WorkflowRun | undefined {
    if (!runtimeId.trim()) throw new TypeError("runtimeId must not be empty");
    const timestamps = leaseTimestamps(leaseUntil, at);
    const result = this.db.prepare(
      `UPDATE ${this.table}
       SET owner_runtime_id = ?, owner_generation = owner_generation + 1, owner_lease_until = ?, revision = revision + 1
       WHERE id = ? AND status IN (SELECT value FROM json_each(?))
         AND (owner_runtime_id IS NULL OR owner_lease_until <= ?)`,
    ).run(runtimeId, timestamps.leaseUntil, id, JSON.stringify(ACTIVE_STATUSES), timestamps.at);
    return result.changes === 1 ? this.get(id) : undefined;
  }

  save(run: WorkflowRun, fence: WorkflowOwnerFence, leaseUntil: string, at: string): void {
    const timestamps = leaseTimestamps(leaseUntil, at);
    const nextRevision = run.revision + 1;
    const classed = this.hasErrorClass();
    const result = this.db.prepare(
      `UPDATE ${this.table}
       SET params = @params, status = @status, current_step = @currentStep, step_results = @stepResults,
           active_steps = @activeSteps, completed_at = @completedAt, error = @error${classed ? ", error_class = @errorClass" : ""},
           revision = @nextRevision, owner_lease_until = @leaseUntil
       WHERE id = @id AND revision = @revision AND owner_runtime_id = @runtimeId
         AND owner_generation = @generation AND owner_lease_until > @at`,
    ).run({ ...columns(run), ...fence, nextRevision, ...timestamps, ...(classed ? { errorClass: run.errorClass ?? null } : {}) });
    if (result.changes !== 1) throw new WorkflowOwnershipLostError(run.id);
    run.revision = nextRevision;
    run.owner = { ...fence, leaseUntil: timestamps.leaseUntil };
  }

  /** A table that predates `workflowErrorClassMigration` keeps working; only a seen column is cached, so a later migration is picked up. */
  private hasErrorClass(): boolean {
    this.classed ||= hasColumn(this.db, this.name, "error_class");
    return this.classed;
  }

  renew(run: WorkflowRun, fence: WorkflowOwnerFence, leaseUntil: string, at: string): void {
    const timestamps = leaseTimestamps(leaseUntil, at);
    const nextRevision = run.revision + 1;
    const result = this.db.prepare(
      `UPDATE ${this.table} SET revision = ?, owner_lease_until = ?
       WHERE id = ? AND revision = ? AND owner_runtime_id = ? AND owner_generation = ? AND owner_lease_until > ?`,
    ).run(nextRevision, timestamps.leaseUntil, run.id, run.revision, fence.runtimeId, fence.generation, timestamps.at);
    if (result.changes !== 1) throw new WorkflowOwnershipLostError(run.id);
    run.revision = nextRevision;
    run.owner = { ...fence, leaseUntil: timestamps.leaseUntil };
  }

  /**
   * Adds a result under `key` to a run that already finished, for a fact learnt after it ended; no runtime owns such a
   * run, so no fence applies. False when the run is unfinished or already has that key, so a repeat never rewrites one.
   */
  annotate(id: string, key: string, result: StepResult): boolean {
    const path = `$.${JSON.stringify(key)}`;
    const changed = this.db.prepare(
      `UPDATE ${this.table} SET step_results = json_set(step_results, ?, json(?)), revision = revision + 1
       WHERE id = ? AND status IN ('completed', 'failed', 'cancelled') AND json_type(step_results, ?) IS NULL`,
    ).run(path, JSON.stringify(result), id, path).changes;
    return changed === 1;
  }

  /** Every run's status by id, read without a run's step results, so a caller can pick the few runs it must load. */
  statuses(): Map<string, WorkflowStatus> {
    const rows = this.db.prepare(`SELECT id, status FROM ${this.table}`).raw().all();
    return new Map(rows.flatMap((row) => (Array.isArray(row) && typeof row[0] === "string" && isStatus(row[1]) ? [[row[0], row[1]] as const] : [])));
  }

  /**
   * Up to `limit` runs of `statuses` with ids after `after`, in id order, finished at or after `completedSince` when
   * given; a caller reads a long history a page at a time instead of holding every run at once.
   */
  page(statuses: readonly WorkflowStatus[], { after = "", limit, completedSince }: { after?: string; limit: number; completedSince?: string }): WorkflowRun[] {
    const ids = completedSince === undefined ? this.idsFrom(statuses, after, limit) : this.idsFinishedSince(statuses, completedSince, after, limit);
    return ids.flatMap((id) => (typeof id === "string" ? (this.get(id) ?? []) : []));
  }

  /** `+status` keeps SQLite off the status index, through which every page sorted all matching runs; the id walk stops at `limit`. */
  private idsFrom(statuses: readonly WorkflowStatus[], after: string, limit: number): unknown[] {
    return this.db.prepare(`SELECT id FROM ${this.table} WHERE +status IN (SELECT value FROM json_each(?)) AND id > ? ORDER BY id LIMIT ?`)
      .pluck().all(JSON.stringify(statuses), after, limit);
  }

  /** Answered from the finished index alone; without that index it is still right, but reads past every matching run's step results. */
  private idsFinishedSince(statuses: readonly WorkflowStatus[], since: string, after: string, limit: number): unknown[] {
    return this.db.prepare(
      `SELECT id FROM ${this.table} WHERE status IN (SELECT value FROM json_each(?)) AND completed_at >= ? AND id > ? ORDER BY id LIMIT ?`,
    ).pluck().all(JSON.stringify(statuses), since, after, limit);
  }

  hasFinishedIndex(): boolean {
    return this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(`${this.name}_finished`) !== undefined;
  }

  /**
   * Builds the index `page` reads by completion time on a table created before it, and says whether it did. Not a
   * migration: the build reads every stored run, too long to hold up a host that must answer while it starts.
   */
  ensureFinishedIndex(): boolean {
    if (this.hasFinishedIndex()) return false;
    this.db.exec(finishedIndexDdl(this.name));
    return true;
  }

  release(run: WorkflowRun, fence: WorkflowOwnerFence): void {
    const nextRevision = run.revision + 1;
    const result = this.db.prepare(
      `UPDATE ${this.table} SET revision = ?, owner_runtime_id = NULL, owner_lease_until = NULL
       WHERE id = ? AND revision = ? AND owner_runtime_id = ? AND owner_generation = ?`,
    ).run(nextRevision, run.id, run.revision, fence.runtimeId, fence.generation);
    if (result.changes !== 1) throw new WorkflowOwnershipLostError(run.id);
    run.revision = nextRevision;
    run.owner = undefined;
  }
}

export function newRun(id: string, workflowName: string, params: Record<string, string>, definitionVersion?: string): WorkflowRun {
  return {
    id,
    workflowName,
    ...(definitionVersion === undefined ? {} : { definitionVersion }),
    params: { ...params },
    status: "running",
    currentStep: null,
    stepResults: {},
    activeSteps: {},
    revision: 0,
    ownerGeneration: 0,
    startedAt: nowIso(),
    completedAt: null,
    error: null,
  };
}

function toRun(raw: RawRunRow): WorkflowRun {
  const active: Record<string, Partial<ActiveStep> & Pick<ActiveStep, "stepId" | "iterKey" | "startedAt">> = JSON.parse(raw.active_steps);
  const params: Record<string, string> = JSON.parse(raw.params);
  const stepResults: Record<string, StepResult> = JSON.parse(raw.step_results);
  return {
    id: raw.id,
    workflowName: raw.workflow_name,
    ...(raw.definition_version == null ? {} : { definitionVersion: raw.definition_version }),
    params,
    status: raw.status,
    currentStep: raw.current_step,
    stepResults,
    activeSteps: Object.fromEntries(Object.entries(active).map(([key, step]) => [key, normalizeActiveStep(step)])),
    revision: raw.revision,
    ownerGeneration: raw.owner_generation,
    ...(raw.owner_runtime_id && raw.owner_lease_until
      ? { owner: { runtimeId: raw.owner_runtime_id, generation: raw.owner_generation, leaseUntil: raw.owner_lease_until } }
      : {}),
    startedAt: raw.started_at,
    completedAt: raw.completed_at,
    error: raw.error,
    ...(raw.error_class == null ? {} : { errorClass: raw.error_class }),
  };
}

function normalizeActiveStep(step: Partial<ActiveStep> & Pick<ActiveStep, "stepId" | "iterKey" | "startedAt">): ActiveStep {
  if (step.kind === "recoverable" && typeof step.executionId === "string" && typeof step.requestKey === "string") {
    return { ...step, kind: "recoverable", executionId: step.executionId, requestKey: step.requestKey, attempt: step.attempt ?? 0 };
  }
  return { ...step, kind: "legacy", attempt: step.attempt ?? 0 };
}

function columns(run: WorkflowRun) {
  return {
    id: run.id,
    workflowName: run.workflowName,
    params: JSON.stringify(run.params),
    status: run.status,
    currentStep: run.currentStep,
    stepResults: JSON.stringify(run.stepResults),
    activeSteps: JSON.stringify(run.activeSteps),
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    error: run.error,
    revision: run.revision,
    ownerGeneration: run.ownerGeneration,
  };
}

function addColumn(db: Db, table: string, column: string, clause: string): void {
  if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${clause}`);
}

function leaseTimestamps(leaseUntil: string, at: string): { leaseUntil: string; at: string } {
  const normalized = { leaseUntil: timestamp(leaseUntil, "leaseUntil"), at: timestamp(at, "at") };
  if (normalized.leaseUntil <= normalized.at) throw new RangeError("leaseUntil must be later than at");
  return normalized;
}

function timestamp(value: string, name: string): string {
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) throw new TypeError(`${name} must be a valid timestamp`);
  try {
    return new Date(milliseconds).toISOString();
  } catch {
    throw new TypeError(`${name} must be a valid timestamp`);
  }
}
