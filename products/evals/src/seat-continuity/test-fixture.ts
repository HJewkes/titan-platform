import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** events.db's table and the indexes agent-chat creates, so a query plan here is the plan on the real log. */
const EVENT_SCHEMA = `
  create table events (id integer primary key autoincrement, ts integer not null, kind text not null, actor text not null, target text, msg_id text, ref text, body text, meta text);
  create index events_target on events(target, id);
  create index events_msg_id on events(msg_id);
  create index events_ref on events(ref);
  create index events_kind on events(kind, id);
  create index events_actor on events(actor, kind, id);
  create index events_spawn_session on events(json_extract(meta, '$.session_id')) where kind = 'agent_spawned';
  create index events_closes on events(kind, ref, msg_id) where kind in ('answer', 'resolution');
  create index events_sent on events(actor, ts, target) where kind = 'message';
`;
const FACTORY_SCHEMA = `
  create table workflow_run (id text primary key, status text not null, step_results text not null);
  create table shepherd_registration (repo text not null, pr integer, run_id text not null unique, created_at text not null);
  create unique index shepherd_registration_pr on shepherd_registration (repo, pr) where pr is not null;
  create table hitl_gate (id text primary key, status text not null, payload text, resolved_by text, created_at text not null, resolved_at text);
`;

const BASE = Date.parse("2026-01-01T00:00:00.000Z");
/** Epoch ms of minute `n`; every fixture time is a whole minute, and the cut in these tests is minute 60. */
export const minute = (n: number): number => BASE + n * 60_000;
export const iso = (n: number): string => new Date(minute(n)).toISOString();
export const CUT = 60;
export const SEAT = "lead";
export const OLD_SESSION = "00000000-0000-4000-8000-000000000001";
export const NEW_SESSION = "00000000-0000-4000-8000-000000000002";

export interface FixtureEvent {
  at: number;
  kind: string;
  actor: string;
  target?: string;
  msgId?: string;
  ref?: string;
  body?: string;
  meta?: Record<string, string>;
}

export function writeEvents(path: string, events: readonly FixtureEvent[]): string {
  const db = new DatabaseSync(path);
  db.exec(EVENT_SCHEMA);
  const insert = db.prepare("insert into events (ts, kind, actor, target, msg_id, ref, body, meta) values (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const event of [...events].sort((a, b) => a.at - b.at)) {
    const meta = event.meta === undefined ? null : JSON.stringify(event.meta);
    insert.run(minute(event.at), event.kind, event.actor, event.target ?? null, event.msgId ?? null, event.ref ?? null, event.body ?? null, meta);
  }
  db.close();
  return path;
}

export interface FixturePull {
  pr: number;
  landedAt?: number;
  status?: string;
  gate?: { askedAt: number; resolvedAt?: number; decision?: string };
}

export function writeFactory(path: string, pulls: readonly FixturePull[]): string {
  const db = new DatabaseSync(path);
  db.exec(FACTORY_SCHEMA);
  for (const { pr, landedAt, status = "running", gate } of pulls) {
    const landed = landedAt === undefined ? {} : { "sh-landed:0": { completedAt: iso(landedAt), output: { result: { headSha: "a1", mergeSha: "b2" } } } };
    db.prepare("insert into workflow_run values (?, ?, ?)").run(`run-${pr}`, status, JSON.stringify(landed));
    db.prepare("insert into shepherd_registration values ('acme/widget', ?, ?, ?)").run(pr, `run-${pr}`, iso(1));
    if (!gate) continue;
    const resolved = gate.resolvedAt === undefined ? null : iso(gate.resolvedAt);
    db.prepare("insert into hitl_gate values (?, ?, ?, ?, ?, ?)").run(
      `run-${pr}/approve-merge`,
      resolved ? "resolved" : "pending",
      JSON.stringify({ decision: gate.decision ?? "merge" }),
      JSON.stringify({ class: "owner-terminal" }),
      iso(gate.askedAt),
      resolved,
    );
  }
  db.close();
  return path;
}

type Row = Record<string, unknown>;

export const said = (at: number, text: string, context = 250_000): Row => ({
  type: "assistant",
  isSidechain: false,
  timestamp: iso(at),
  message: { id: `reply-${at}`, model: "claude-opus-5-5", content: [{ type: "text", text }], usage: { input_tokens: 0, cache_read_input_tokens: context } },
});

export const called = (at: number, name: string, input: Row, context = 250_000): Row => ({
  ...said(at, "", context),
  message: { id: `reply-${at}`, model: "claude-opus-5-5", content: [{ type: "tool_use", name, input }], usage: { input_tokens: 0, cache_read_input_tokens: context } },
});

export const heard = (at: number, text: string): Row => ({ type: "user", isSidechain: false, timestamp: iso(at), message: { role: "user", content: text } });

export function writeTranscript(root: string, session: string, rows: readonly Row[]): string {
  const dir = join(root, "main", "projects", "widget");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${session}.jsonl`);
  writeFileSync(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
  return path;
}
