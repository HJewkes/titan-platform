import { chmodSync } from "node:fs";
import type { LiveClaudeSession } from "@titan-design/session-read/live";
import { openDatabase, runMigrations, sqlMigration, type Db } from "@titan-design/store-sqlite";
import { sessionMarksSchema, type SessionMarks } from "./schema.js";

/** Append only: a shipped migration is never edited. */
const MIGRATIONS = [
  sqlMigration({
    version: 1,
    name: "session-marks-and-seen-sessions",
    sql: `
      CREATE TABLE session_marks (
        config_dir TEXT NOT NULL,
        session_id TEXT NOT NULL,
        marks      TEXT NOT NULL,
        PRIMARY KEY (config_dir, session_id)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE seen_session (
        config_dir   TEXT NOT NULL,
        session_id   TEXT NOT NULL,
        cwd          TEXT,
        name         TEXT,
        last_seen_at INTEGER NOT NULL,
        closed_at    INTEGER,
        PRIMARY KEY (config_dir, session_id)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX seen_session_closed ON seen_session (closed_at) WHERE closed_at IS NOT NULL;`,
  }),
  sqlMigration({
    version: 2,
    name: "session-looked-at",
    sql: "ALTER TABLE seen_session ADD COLUMN looked_at INTEGER",
  }),
];
const SCHEMA_VERSION = Math.max(...MIGRATIONS.map(({ version }) => version));

const KEEP_CLOSED_MS = 7 * 24 * 60 * 60 * 1000;
const NO_MARKS: SessionMarks = { group: null, order: null, starred: false, colour: null, note: "", tags: [] };

export type SessionKey = Pick<LiveClaudeSession, "configDir" | "sessionId">;

/** Only the fields given change. Tags are added and removed one by one, so two writers both keep theirs. */
export interface MarksPatch extends Partial<Omit<SessionMarks, "tags">> {
  addTags?: readonly string[];
  removeTags?: readonly string[];
}

export interface MarkedSession extends SessionKey {
  marks: SessionMarks;
}

export interface LiveSnapshot {
  /** Every config dir that was read. A known session in one of them that is not in `live` has closed. */
  configDirs: readonly string[];
  /** Read with `onUnreadable: "throw"`: a session left out is recorded as closed. */
  live: readonly LiveClaudeSession[];
  /** Taken before reading `live`, so a snapshot that lands late cannot undo a newer one. */
  readAt: Date;
}

export interface ClosedSession extends SessionKey {
  cwd: string | null;
  name: string | null;
  /** When the session was first found gone, which is no earlier than when it ended. */
  closedAt: Date;
}

type ClosedRow = SessionKey & Pick<ClosedSession, "cwd" | "name"> & { closedAt: number };

function patched(current: SessionMarks, { addTags = [], removeTags = [], ...fields }: MarksPatch): SessionMarks {
  const tags = [...new Set([...current.tags, ...addTags])].filter((tag) => !removeTags.includes(tag));
  return sessionMarksSchema.parse({ ...current, ...fields, tags });
}

/** What the user attached to each session, and which sessions have closed. Safe for several processes at once. */
export class MarksStore {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  get(key: SessionKey): SessionMarks {
    return this.#stored(key) ?? { ...NO_MARKS, tags: [] };
  }

  /** Every session that was ever marked or carried to, open or closed. */
  list(): MarkedSession[] {
    const rows = this.#db
      .prepare<[], SessionKey & { marks: string }>(
        "SELECT config_dir AS configDir, session_id AS sessionId, marks FROM session_marks ORDER BY config_dir, session_id",
      )
      .all();
    return rows.map((row) => ({ ...row, marks: sessionMarksSchema.parse(JSON.parse(row.marks)) }));
  }

  /** Returns the marks as stored. A session marked before `carry` ran for it keeps only its own. */
  update(key: SessionKey, patch: MarksPatch): SessionMarks {
    return this.#write(() => this.#put(key, patched(this.get(key), patch)));
  }

  /** Records what is running, and returns the live sessions `carry` has yet to settle. */
  observe({ configDirs, live, readAt }: LiveSnapshot): LiveClaudeSession[] {
    const at = readAt.getTime();
    return this.#write(() => {
      for (const session of live) this.#see(session, at);
      const close = this.#db.prepare("UPDATE seen_session SET closed_at = ? WHERE config_dir = ? AND closed_at IS NULL AND last_seen_at < ?");
      for (const configDir of configDirs) close.run(at, configDir, at);
      this.#db.prepare("DELETE FROM seen_session WHERE closed_at < ?").run(at - KEEP_CLOSED_MS);
      return live.filter((session) => this.#stored(session) === null);
    });
  }

  /**
   * Copies the marks of the nearest predecessor that has any onto `key`, and says whether it did.
   *
   * It settles a session once: later calls, and calls for a session with marks of its own, change
   * nothing. An empty `predecessors` settles nothing, because the transcript may not name them yet.
   */
  carry(key: SessionKey, predecessors: readonly string[]): boolean {
    if (predecessors.length === 0) return false;
    return this.#write(() => {
      if (this.#stored(key) !== null) return false;
      const source = predecessors.map((sessionId) => this.#stored({ ...key, sessionId })).find((marks) => marks !== null);
      this.#put(key, source ?? NO_MARKS);
      return source !== undefined;
    });
  }

  /**
   * Records that the user looked at a session. The time only moves forward. False, with nothing
   * stored, for a session `observe` has not recorded or has already forgotten.
   */
  markLookedAt({ configDir, sessionId }: SessionKey, at: Date): boolean {
    const { changes } = this.#db
      .prepare(
        `UPDATE seen_session SET looked_at = COALESCE(MAX(looked_at, @at), looked_at, @at)
         WHERE config_dir = @configDir AND session_id = @sessionId`,
      )
      .run({ configDir, sessionId, at: at.getTime() });
    return changes > 0;
  }

  /** Null when the session was never looked at, or was forgotten a week after it closed. */
  lookedAt({ configDir, sessionId }: SessionKey): Date | null {
    const row = this.#db
      .prepare<[string, string], { at: number | null }>("SELECT looked_at AS at FROM seen_session WHERE config_dir = ? AND session_id = ?")
      .get(configDir, sessionId);
    return row?.at == null ? null : new Date(row.at);
  }

  /** Newest first. A session is forgotten a week after it closed; its marks are kept. */
  recentlyClosed(limit = 50): ClosedSession[] {
    const rows = this.#db
      .prepare<[number], ClosedRow>(
        `SELECT config_dir AS configDir, session_id AS sessionId, cwd, name, closed_at AS closedAt
         FROM seen_session WHERE closed_at IS NOT NULL
         ORDER BY closed_at DESC, last_seen_at DESC, session_id LIMIT ?`,
      )
      .all(limit);
    return rows.map((row) => ({ ...row, closedAt: new Date(row.closedAt) }));
  }

  close(): void {
    this.#db.close();
  }

  /** Takes the write lock before reading, so no other process can write between the read and the write. */
  #write<T>(work: () => T): T {
    return this.#db.transaction(work).immediate();
  }

  #stored({ configDir, sessionId }: SessionKey): SessionMarks | null {
    const row = this.#db
      .prepare<[string, string], { marks: string }>("SELECT marks FROM session_marks WHERE config_dir = ? AND session_id = ?")
      .get(configDir, sessionId);
    return row ? sessionMarksSchema.parse(JSON.parse(row.marks)) : null;
  }

  #put({ configDir, sessionId }: SessionKey, marks: SessionMarks): SessionMarks {
    this.#db
      .prepare("INSERT INTO session_marks VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET marks = excluded.marks")
      .run(configDir, sessionId, JSON.stringify(marks));
    return marks;
  }

  #see({ configDir, sessionId, cwd, name }: LiveClaudeSession, at: number): void {
    this.#db
      .prepare(
        `INSERT INTO seen_session (config_dir, session_id, cwd, name, last_seen_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET
           cwd = COALESCE(excluded.cwd, cwd), name = COALESCE(excluded.name, name),
           last_seen_at = excluded.last_seen_at, closed_at = NULL
         WHERE excluded.last_seen_at > COALESCE(closed_at, last_seen_at)`,
      )
      .run(configDir, sessionId, cwd, name, at);
  }
}

/** Opens the store at `file`, creating it if needed. Notes are private, so only the owner can read the file. */
export function openMarksStore(file: string): MarksStore {
  // Switching a new file to WAL fails at once, without waiting, when another process is opening it too.
  const db = openDatabase(file, { schemaVersion: SCHEMA_VERSION, wal: false });
  try {
    if (file !== ":memory:") chmodSync(file, 0o600);
    // One lock around the check and the change: two processes may both be opening a new file.
    db.transaction(() => runMigrations(db, MIGRATIONS)).immediate();
  } catch (error) {
    db.close();
    throw error;
  }
  return new MarksStore(db);
}
