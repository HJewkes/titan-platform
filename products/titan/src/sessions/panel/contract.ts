// The panel page bundles this module for the browser, so it imports nothing from Node-side modules but types.
import { z } from "zod";

/** An id of this form is safe both as an argument and inside a command the user copies. */
export const sessionIdSchema = z.guid();

const epochMs = z.number();

const sessionKey = { configDir: z.string().min(1), sessionId: z.string().min(1) };

/** Marks as stored. `session-layout` owns the rules, but its entry point opens SQLite and so cannot be bundled. */
const marksSchema = z.strictObject({
  group: z.string().nullable(),
  order: z.number().nullable(),
  starred: z.boolean(),
  colour: z.string().regex(/^#[0-9a-f]{6}$/i).nullable(),
  note: z.string(),
  tags: z.array(z.string()),
});

const describedSession = {
  ...sessionKey,
  name: z.string().nullable(),
  cwd: z.string().nullable(),
  repo: z.string().nullable(),
  marks: marksSchema,
};

const panelSessionSchema = z.strictObject({
  ...describedSession,
  pid: z.int(),
  state: z.enum(["needs-you", "working", "done", "error", "idle", "unknown"]),
  background: z.strictObject({ agents: z.int(), shells: z.int(), loops: z.int() }),
  since: epochMs.nullable(),
  /** When the last turn ended; null when that is not known, and then `since` stands in. */
  restedAt: epochMs.nullable(),
  /** When the user last looked at it; null for never. */
  lookedAt: epochMs.nullable(),
  /** Session ids from `sessionPredecessors`, nearest first, all under the same config dir. */
  predecessors: z.array(z.string()),
  pane: z.enum(["open", "none", "unknown"]),
});

const panelClosedSchema = z.strictObject({ ...describedSession, closedAt: epochMs });

/** Strict all the way down, so a field nobody meant to publish is refused instead of sent. */
export const panelStateSchema = z.strictObject({
  sessions: z.array(panelSessionSchema),
  /** Newest first. */
  closed: z.array(panelClosedSchema),
  readAt: epochMs,
  /** One line for the user when the last read failed and older data is shown. */
  problem: z.string().optional(),
});

const sessionTarget = z.strictObject({ configDir: sessionKey.configDir, sessionId: sessionIdSchema });

export const jumpRequestSchema = sessionTarget;
export const forkRequestSchema = sessionTarget;

export type PanelState = z.infer<typeof panelStateSchema>;
export type PanelSession = z.infer<typeof panelSessionSchema>;
export type PanelClosed = z.infer<typeof panelClosedSchema>;
