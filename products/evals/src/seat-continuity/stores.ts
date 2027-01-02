import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { readOnlyUri } from "../corpus/factory-db.js";
import { LandedSchema, readStep, stepFamily } from "../corpus/step-record.js";

const EventSchema = z.object({
  id: z.number(),
  ts: z.number(),
  kind: z.string(),
  actor: z.string(),
  target: z.string().nullable(),
  msgId: z.string().nullable(),
  ref: z.string().nullable(),
  body: z.string().nullable(),
  sessionId: z.string().nullable(),
  successor: z.string().nullable(),
});
export type EventRow = z.infer<typeof EventSchema>;

const COLUMNS = `id, ts, kind, actor, target, msg_id as msgId, ref, body,
  json_extract(meta, '$.session_id') as sessionId, json_extract(meta, '$.successor') as successor`;

/**
 * Every event query the cuts make. Each must be an index search: the log is near a gigabyte and a live broker writes it.
 * `+kind` keeps the planner off `events_kind`, which would walk every message on the machine.
 */
export const EVENT_QUERIES = {
  handoffs: "kind = 'agent_handoff'",
  spawnOf: "msg_id = ? and +kind = 'agent_spawned'",
  lifecycleOf: "ref = ? and +kind in ('agent_resumed', 'agent_exited', 'agent_retired', 'agent_stood_down')",
  spawnOfSession: "kind = 'agent_spawned' and json_extract(meta, '$.session_id') = ?",
  spawnedBy: "actor = ? and kind = 'agent_spawned' and id >= ? and ts <= ?",
  spawnsNamed: "target = ? and +kind = 'agent_spawned' and id >= ? and ts <= ?",
  messagesTo: "target = ? and +kind = 'message' and id >= ? and ts <= ?",
  messagesFrom: "actor = ? and kind = 'message' and ts between ? and ?",
  repliesTo: "ref = ? and +kind = 'message' and actor = ?",
  asksBy: "actor = ? and kind in ('question', 'endorse_request') and ts <= ?",
  closesOf: "ref = ? and kind in ('answer', 'resolution')",
} as const;
type EventQuery = keyof typeof EVENT_QUERIES;

export const eventSql = (where: string): string => `select ${COLUMNS} from events where ${where} order by id`;

export interface EventStore {
  read(name: EventQuery, ...params: SQLInputValue[]): EventRow[];
  close(): void;
}

export function openEvents(path: string): EventStore {
  const db = new DatabaseSync(readOnlyUri(path));
  return {
    read: (name, ...params) => db.prepare(eventSql(EVENT_QUERIES[name])).all(...params).map((row) => EventSchema.parse(row)),
    close: () => db.close(),
  };
}

export interface OwnerGate {
  id: string;
  decision: string | undefined;
  createdAt: number;
  resolvedAt: number | undefined;
  status: string;
  byOwner: boolean;
}

export interface PullRun {
  repo: string;
  pr: number;
  registeredAt: number;
  landedAt: number | undefined;
  /** The run is still going, so a missing landing means the pull request has not merged. */
  open: boolean;
  gates: OwnerGate[];
}

export interface PullStore {
  /** Full names of the registered repos. */
  repos: string[];
  run(repo: string, pr: number): PullRun | undefined;
  close(): void;
}

const PullRowSchema = z.object({ runId: z.string(), createdAt: z.string(), status: z.string(), stepResults: z.string() });
const GateRowSchema = z.object({ id: z.string(), status: z.string(), payload: z.string().nullable(), resolvedBy: z.string().nullable(), createdAt: z.string(), resolvedAt: z.string().nullable() });

export const PULL_QUERIES = {
  run: `select w.id as runId, r.created_at as createdAt, w.status as status, w.step_results as stepResults
    from shepherd_registration r join workflow_run w on w.id = r.run_id where r.repo = ? and r.pr = ?`,
  // '0' is the character after '/', so this is the primary-key range of ids under `<run id>/`.
  gates: `select id, status, payload, resolved_by as resolvedBy, created_at as createdAt, resolved_at as resolvedAt
    from hitl_gate where id >= ? || '/approve-merge' and id < ? || '0'`,
} as const;

function jsonField(text: string | null, field: string): string | undefined {
  const value: unknown = text === null ? undefined : JSON.parse(text);
  const record = z.record(z.string(), z.unknown()).safeParse(value);
  const found = record.success ? record.data[field] : undefined;
  return typeof found === "string" ? found : undefined;
}

function toGate(value: unknown): OwnerGate {
  const row = GateRowSchema.parse(value);
  return {
    id: row.id,
    status: row.status,
    decision: jsonField(row.payload, "decision"),
    createdAt: Date.parse(row.createdAt),
    resolvedAt: row.resolvedAt === null ? undefined : Date.parse(row.resolvedAt),
    byOwner: (jsonField(row.resolvedBy, "class") ?? "").startsWith("owner-"),
  };
}

function landedAt(stepResults: string): number | undefined {
  const steps = z.record(z.string(), z.unknown()).parse(JSON.parse(stepResults));
  for (const [key, entry] of Object.entries(steps)) {
    const step = stepFamily(key) === "sh-landed" ? readStep(entry) : undefined;
    if (step?.completedAt && LandedSchema.safeParse(step.result).success) return Date.parse(step.completedAt);
  }
  return undefined;
}

export function openPulls(path: string): PullStore {
  const db = new DatabaseSync(readOnlyUri(path));
  const repos = db.prepare("select distinct repo from shepherd_registration order by repo").all().map((row) => z.object({ repo: z.string() }).parse(row).repo);
  const run = (repo: string, pr: number): PullRun | undefined => {
    const found = db.prepare(PULL_QUERIES.run).get(repo, pr);
    if (found === undefined) return undefined;
    const row = PullRowSchema.parse(found);
    const gates = db.prepare(PULL_QUERIES.gates).all(row.runId, row.runId).map(toGate);
    const open = row.status === "running" || row.status === "paused";
    return { repo, pr, registeredAt: Date.parse(row.createdAt), landedAt: landedAt(row.stepResults), open, gates };
  };
  return { repos, run, close: () => db.close() };
}
