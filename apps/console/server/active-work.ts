import { z } from "zod";
import { BUILT_IN_STATUSES, DELIVERABLE_STATUSES } from "@titan-design/pm";
import { EXIT } from "@titan-design/registry";
import { liveSource } from "@titan-design/rpc-client";
import { loopBoard, loopTierWire } from "./loop-board.js";
import { timedFetch, type UpstreamObserver } from "./perf/timed-fetch.js";

const stat = z.object({ files: z.number(), bytes: z.number(), newest_mtime: z.string().nullable() });

const initiativeItem = z.object({
  slug: z.string(),
  title: z.string(),
  state: z.enum(["focused", "backburner", "paused", "done"]),
  rank: z.number().optional(),
  ship_target: z.string().optional(),
  updated: z.string(),
});

const task = z.object({
  slug: z.string(),
  id: z.string(),
  title: z.string(),
  priority: z.number(),
  severity: z.enum(["critical", "high", "medium", "low"]).optional(),
  estimate: z.number().optional(),
  tags: z.array(z.string()).optional(),
  /** Steps only the owner can take (`@titan-design/pm` owner_steps); `kind` stays a string so a new kind does not fail the read. */
  owner_steps: z.array(z.object({ kind: z.string(), note: z.string() })).optional(),
  // Edge and deliverable fields arrive from active-work 0.23 on; an older daemon carries edges as tags only.
  parent: z.string().optional(),
  dep: z.array(z.string()).optional(),
  deliverables: z.array(z.string()).optional(),
  /** Any category id: the registry can add statuses, and `closedStatuses` reads what each one means. */
  status: z.string(),
  notes: z.string().optional(),
  done_when: z.string().optional(),
  updated: z.string(),
});

const artifactBranch = z.object({ repo: z.string(), name: z.string(), note: z.string().optional() });

const artifactWorktree = z.object({ path: z.string(), repo: z.string(), branch: z.string().optional(), holding: z.string().optional(), note: z.string().optional() });

const reference = z.object({ slug: z.string(), source: z.enum(["task", "session", "artifacts"]), file: z.string(), field: z.string(), text: z.string() });

/** A `deliverable.list` row: the registry record's summary fields and its joined tasks' open and done counts. */
const deliverable = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(DELIVERABLE_STATUSES),
  target: z.string().nullable(),
  owner_seat: z.string(),
  tags: z.array(z.string()),
  tasks: z.object({ open: z.number(), done: z.number() }),
});

const inventoryInitiative = z.object({
  slug: z.string(),
  human_only: z.boolean(),
  /** Absent from an older daemon; readers treat absent as withheld. */
  withheld_from_agents: z.boolean().optional(),
  total: stat,
  classes: z.object({ tasks: stat, sessions: stat, notes: stat, sources: stat, nested_sources: stat }),
});

const session = z.object({
  filename: z.string(),
  frontmatter: z.object({ started: z.string(), ended: z.string(), track: z.string() }),
  first_line: z.string(),
});

const loop = z.object({
  ref: z.string(),
  text: z.string(),
  kind: z.enum(["task", "pr", "prose"]),
  target_ref: z.string().optional(),
  session_file: z.string(),
  opened_at: z.string(),
});

const note = z.object({ id: z.string(), slug: z.string(), filename: z.string(), kind: z.string(), title: z.string(), created: z.string(), mtime: z.string().nullable(), tags: z.array(z.string()).optional() });

const source = z.object({ id: z.string(), slug: z.string(), filename: z.string(), type: z.string(), title: z.string(), mtime: z.string().nullable() });

/** Absent from a daemon older than the paged lists, whose answer is whole. */
const paging = { truncated: z.boolean().optional(), next_cursor: z.string().nullable().optional() };

const searchHit = z.object({
  ref: z.string(),
  class: z.string(),
  initiative: z.string().nullable(),
  title: z.string().nullable(),
  excerpt: z.string().nullable(),
});

/** The active-work reads the console may call, with the part of each answer it uses. There is no write in this list. */
const READS = {
  list: z.object({
    sections: z.array(z.object({ heading: z.string(), items: z.array(initiativeItem) })),
    parse_errors: z.array(z.object({ slug: z.string(), error: z.string() })),
  }),
  "task.list": z.object({ tasks: z.array(task) }),
  /** One task file read by id; a daemon older than active-work's task.show answers EXIT.USAGE. */
  "task.show": task.omit({ slug: true }),
  /** The status axis of the category registry; empty when the root has no registry. */
  "category.list": z.array(z.object({ id: z.string(), closed: z.boolean() })),
  inventory: z.object({ initiatives: z.array(inventoryInitiative), human_only_known: z.boolean() }),
  "session.list": z.object({ sessions: z.array(session) }),
  loops: z.object({ open: z.array(loop) }),
  "note.list": z.object({ notes: z.array(note), ...paging }),
  "note.read": z.object({ slug: z.string(), filename: z.string(), kind: z.string(), title: z.string(), created: z.string(), body: z.string(), truncated: z.boolean() }),
  "source.list": z.object({ sources: z.array(source), ...paging }),
  "source.read": z.object({ content: z.string(), truncated: z.boolean() }),
  /** A retriever that failed is named in `degraded`; the hits it would have added are missing. */
  search: z.object({ query: z.string(), hits: z.array(searchHit), degraded: z.array(z.object({ retriever: z.string(), message: z.string() })) }),
  "artifact.list": z.object({ items: z.array(z.object({ slug: z.string(), artifacts: z.object({ branches: z.array(artifactBranch), worktrees: z.array(artifactWorktree) }) })) }),
  /** Runs `gh` once per registered branch, so only a one-task read may call it. */
  "context.graph": z.object({ references: z.array(reference) }),
  /** The platform-wide deliverables registry; a daemon older than active-work 0.23 has no such command. */
  "deliverable.list": z.array(deliverable),
  /** The platform-wide open-loops board; a daemon older than active-work 0.25 has no such command. */
  "loop.board": loopBoard,
  /** An initiative's newest weekly sheet; EXIT.NOINPUT when it has none, or on a daemon without the command. */
  "plan.sheet.show": z.object({
    week: z.string(),
    next_week: z.string(),
    deadline: z.string(),
    markdown: z.string(),
    flags: z.array(z.object({ bet: z.string(), problem: z.string() })),
    decisions: z.object({ decided_on: z.string() }).nullable(),
  }),
};

const taskWritten = z.object({ id: z.string(), status: z.string() });

/** The active-work writes the console may call, kept apart so `READS` stays write-free. Only owner-write commands call them. */
const WRITES = {
  "loop.tier": loopTierWire,
  /** `task.done` and `task.edit` answer the whole task; the console keeps its id and status. `task.edit` is called for status only. */
  "task.done": taskWritten,
  "task.edit": taskWritten,
};

export type ReadName = keyof typeof READS;
export type ReadResult<K extends ReadName> = z.infer<(typeof READS)[K]>;
export type WriteName = keyof typeof WRITES;
export type WriteResult<K extends WriteName> = z.infer<(typeof WRITES)[K]>;
export type WireInitiative = z.infer<typeof initiativeItem>;
export type WireTask = z.infer<typeof task>;
export type WireDeliverable = z.infer<typeof deliverable>;
export type WireInventoryInitiative = z.infer<typeof inventoryInitiative>;

/** `READS` under the type that lets a generic command name pick its own result. */
const READ_SCHEMAS: { [K in ReadName]: z.ZodType<ReadResult<K>> } = READS;

export interface ActiveWork {
  /** Rejects with an error that carries a sysexits `code` when the daemon is down, refuses, or answers another shape. */
  read<K extends ReadName>(command: K, args?: Record<string, unknown>): Promise<ReadResult<K>>;
  /** Rejects as `read` does. Absent on a read-only source, such as a test's; a write through it is then unavailable. */
  write?(command: "loop.tier", args: Record<string, unknown>): Promise<WriteResult<"loop.tier">>;
  write?(command: "task.done" | "task.edit", args: Record<string, unknown>): Promise<WriteResult<"task.done">>;
}

const READ_TIMEOUT_MS = 10_000;

export function failure(message: string, code: number): Error {
  return Object.assign(new Error(message), { code });
}

/** Schema drift in an upstream answer: every upstream client reports it with this message shape and EXIT.SOFTWARE. */
export function unexpectedShape(upstream: string): Error {
  return failure(`${upstream} answered an unexpected shape`, EXIT.SOFTWARE);
}

/** The statuses that close a task, from the registry or, as active-work does without one, from pm's built-in set. */
export async function closedStatuses(activeWork: ActiveWork): Promise<ReadonlySet<string>> {
  const listed = await activeWork.read("category.list", { axis: "status" }).catch((error: unknown) => {
    // A daemon without category.list predates the registry, so it has none.
    if (error instanceof Error && "code" in error && error.code === EXIT.USAGE) return [];
    throw error;
  });
  const statuses = listed.length > 0 ? listed : BUILT_IN_STATUSES;
  return new Set(statuses.filter((status) => status.closed).map((status) => status.id));
}

/** Calls the active-work daemon's `/rpc` on loopback. It never starts the daemon. */
export function activeWorkClient(port: number, timeoutMs: number = READ_TIMEOUT_MS, recorder?: UpstreamObserver): ActiveWork {
  const source = liveSource({
    origin: `http://127.0.0.1:${port}`,
    fetch: timedFetch("active-work", recorder, (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) })),
  });
  const dataOf = async (command: string, args: Record<string, unknown>): Promise<unknown> => {
    const envelope = await source.call(command, args);
    if (!envelope.ok) throw failure(`active-work ${command}: ${envelope.error}`, envelope.code);
    return envelope.data;
  };
  return activeWorkFrom(dataOf);
}

/** An `ActiveWork` over any transport: each answer is checked against the shape the console uses of it. */
export function activeWorkFrom(dataOf: (command: string, args: Record<string, unknown>) => Promise<unknown>): ActiveWork {
  return {
    async read(command, args = {}) {
      const parsed = READ_SCHEMAS[command].safeParse(await dataOf(command, args));
      if (!parsed.success) throw unexpectedShape(`active-work ${command}`);
      return parsed.data;
    },
    write,
  };

  async function write(command: "loop.tier", args: Record<string, unknown>): Promise<WriteResult<"loop.tier">>;
  async function write(command: "task.done" | "task.edit", args: Record<string, unknown>): Promise<WriteResult<"task.done">>;
  async function write(command: WriteName, args: Record<string, unknown>): Promise<WriteResult<WriteName>> {
    const parsed = WRITES[command].safeParse(await dataOf(command, args));
    if (!parsed.success) throw unexpectedShape(`active-work ${command}`);
    return parsed.data;
  }
}
