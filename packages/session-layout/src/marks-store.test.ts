import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LiveClaudeSession } from "@titan-design/session-read/live";
import { openDatabase, runMigrations, sqlMigration } from "@titan-design/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG_DIR, derivedFrom, SESSION_A, SESSION_B, SESSION_C } from "./fixture.js";
import { type MarksStore, openMarksStore } from "./marks-store.js";
import { sessionPredecessors } from "./session-lineage.js";

const OTHER_CONFIG_DIR = "/example/claude-other";
const A = { configDir: DEFAULT_CONFIG_DIR, sessionId: SESSION_A };
const B = { configDir: DEFAULT_CONFIG_DIR, sessionId: SESSION_B };
const C = { configDir: DEFAULT_CONFIG_DIR, sessionId: SESSION_C };
const at = (seconds: number): Date => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));

const liveSession = (key: typeof A, over: Partial<LiveClaudeSession> = {}): LiveClaudeSession => ({
  ...key,
  pid: 4242,
  cwd: "/example/project",
  name: "example session",
  nameSource: null,
  status: "idle",
  statusUpdatedAt: null,
  waitingFor: null,
  startedAt: 0,
  ...over,
});

let dir: string;
let file: string;
let store: MarksStore;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "marks-store-"));
  file = path.join(dir, "marks.sqlite3");
  store = openMarksStore(file);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const look = (seconds: number, ...live: LiveClaudeSession[]): LiveClaudeSession[] =>
  store.observe({ configDirs: [DEFAULT_CONFIG_DIR], live, readAt: at(seconds) });

const closedIds = (): string[] => store.recentlyClosed().map(({ sessionId }) => sessionId);

describe("marks", () => {
  it("are kept per config dir and session id", () => {
    store.update(A, { group: "Example", order: 1, starred: true, colour: "#3d85c6", note: "a note", addTags: ["demo"] });
    store.update({ ...A, configDir: OTHER_CONFIG_DIR }, { note: "other account" });

    expect(store.get(A)).toEqual({ group: "Example", order: 1, starred: true, colour: "#3d85c6", note: "a note", tags: ["demo"] });
    expect(store.get({ ...A, configDir: OTHER_CONFIG_DIR })).toMatchObject({ group: null, note: "other account", tags: [] });
    expect(store.list().map(({ configDir }) => configDir)).toEqual([DEFAULT_CONFIG_DIR, OTHER_CONFIG_DIR]);
  });

  it("change only in the fields a patch names", () => {
    store.update(A, { group: "Example", addTags: ["one", "two"] });
    store.update(A, { starred: true, addTags: ["two", "three"], removeTags: ["one"] });

    expect(store.get(A)).toMatchObject({ group: "Example", starred: true, tags: ["two", "three"] });
  });

  it("refuse a value a save file could not hold", () => {
    expect(() => store.update(A, { colour: "red" })).toThrow(/#rrggbb/);
    expect(store.list()).toEqual([]);
  });

  it("are in a file only its owner can read", () => {
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("carrying marks", () => {
  const moveTo = (seconds: number, key: typeof A, transcripts: Record<string, string[]>): void => {
    for (const session of look(seconds, liveSession(key))) {
      store.carry(session, sessionPredecessors(session.sessionId, (id) => transcripts[id] ?? null));
    }
  };

  it.each(["branch", "fork", "clear"])("marks follow a process onto its new session id (%s)", (via) => {
    look(1, liveSession(A));
    store.update(A, { group: "Example", starred: true, addTags: ["demo"] });

    moveTo(2, B, { [SESSION_B]: [derivedFrom(SESSION_B, [SESSION_A, via])] });

    expect(store.get(B)).toEqual(store.get(A));
    expect(store.get(B)).toMatchObject({ group: "Example", starred: true, tags: ["demo"] });
    expect(closedIds()).toEqual([SESSION_A]);
  });

  it("waits for a transcript that does not name the old session yet", () => {
    store.update(A, { starred: true });
    moveTo(1, B, {});
    expect(store.get(B).starred).toBe(false);

    moveTo(2, B, { [SESSION_B]: [derivedFrom(SESSION_B, [SESSION_A, "clear"])] });
    expect(store.get(B).starred).toBe(true);
  });

  it("carries nothing into an unrelated session the process resumed", () => {
    store.update(A, { starred: true });
    moveTo(1, B, { [SESSION_B]: [derivedFrom(SESSION_B, [SESSION_B, "resume"], [SESSION_A, "subprocess"])] });

    expect(store.get(B).starred).toBe(false);
  });

  it("happens once, so a mark removed later stays removed", () => {
    store.update(A, { starred: true });
    expect(store.carry(B, [SESSION_A])).toBe(true);
    store.update(B, { starred: false });

    expect(store.carry(B, [SESSION_A])).toBe(false);
    expect(look(1, liveSession(B))).toEqual([]);
    expect(store.get(B).starred).toBe(false);
  });

  it("is settled by an unmarked predecessor, so marks it gains later stay with it", () => {
    expect(store.carry(B, [SESSION_A])).toBe(false);
    store.update(A, { starred: true });

    expect(store.carry(B, [SESSION_A])).toBe(false);
    expect(store.get(B).starred).toBe(false);
  });

  it("keeps marks the new session already has", () => {
    store.update(A, { note: "old" });
    store.update(B, { note: "new" });

    expect(store.carry(B, [SESSION_A])).toBe(false);
    expect(store.get(B).note).toBe("new");
  });

  it("reaches past a session that was never seen", () => {
    store.update(A, { note: "kept" });

    expect(store.carry(C, [SESSION_B, SESSION_A])).toBe(true);
    expect(store.get(C).note).toBe("kept");
  });

  it("stays within one config dir", () => {
    store.update({ ...A, configDir: OTHER_CONFIG_DIR }, { note: "other account" });

    expect(store.carry(B, [SESSION_A])).toBe(false);
  });
});

describe("recently closed sessions", () => {
  it("are listed newest first, with what was last known of them", () => {
    look(1, liveSession(A), liveSession(B), liveSession(C));
    look(2, liveSession(A, { name: null }), liveSession(C));
    look(3, liveSession(C));
    look(4);

    expect(closedIds()).toEqual([SESSION_C, SESSION_A, SESSION_B]);
    expect(store.recentlyClosed(2)[1]).toEqual({ ...A, cwd: "/example/project", name: "example session", closedAt: at(3) });
  });

  it("leave the list when they are resumed", () => {
    look(1, liveSession(A));
    look(2);
    look(3, liveSession(A));

    expect(closedIds()).toEqual([]);
  });

  it("are not judged by a look at another config dir", () => {
    look(1, liveSession(A));
    store.observe({ configDirs: [OTHER_CONFIG_DIR], live: [], readAt: at(2) });

    expect(closedIds()).toEqual([]);
  });

  it("are not changed by a look that lands after a newer one", () => {
    look(1, liveSession(A));
    look(3, liveSession(B));
    look(2, liveSession(A));

    expect(closedIds()).toEqual([SESSION_A]);
  });

  it("are forgotten after a week, but keep their marks", () => {
    store.update(A, { starred: true });
    look(1, liveSession(A));
    look(2);
    look(3 + 7 * 24 * 60 * 60);

    expect(closedIds()).toEqual([]);
    expect(store.get(A).starred).toBe(true);
  });
});

describe("when a session was last looked at", () => {
  const WEEK = 7 * 24 * 60 * 60;

  it("is kept per config dir and session id", () => {
    look(1, liveSession(A), liveSession(B));
    store.observe({ configDirs: [OTHER_CONFIG_DIR], live: [liveSession({ ...A, configDir: OTHER_CONFIG_DIR })], readAt: at(1) });

    expect(store.markLookedAt(A, at(2))).toBe(true);

    expect(store.lookedAt(A)).toEqual(at(2));
    expect(store.lookedAt(B)).toBeNull();
    expect(store.lookedAt({ ...A, configDir: OTHER_CONFIG_DIR })).toBeNull();
  });

  it("an older look never replaces a newer one", () => {
    look(1, liveSession(A));
    store.markLookedAt(A, at(5));
    store.markLookedAt(A, at(3));
    expect(store.lookedAt(A)).toEqual(at(5));

    store.markLookedAt(A, at(7));
    expect(store.lookedAt(A)).toEqual(at(7));
  });

  it("survives later observations, and closing and resuming", () => {
    look(1, liveSession(A));
    store.markLookedAt(A, at(2));
    look(3, liveSession(A));
    look(4);
    expect(store.lookedAt(A)).toEqual(at(2));

    look(5, liveSession(A));
    expect(store.lookedAt(A)).toEqual(at(2));
  });

  it("is dropped with the closed session after a week", () => {
    look(1, liveSession(A));
    store.markLookedAt(A, at(1));
    look(2);
    look(2 + WEEK);
    expect(store.lookedAt(A)).toEqual(at(1));

    look(3 + WEEK);
    expect(store.lookedAt(A)).toBeNull();
    look(4 + WEEK, liveSession(A));
    expect(store.lookedAt(A)).toBeNull();
  });

  it("is not stored for a session that was never observed", () => {
    expect(store.markLookedAt(A, at(1))).toBe(false);

    expect(store.lookedAt(A)).toBeNull();
    expect(closedIds()).toEqual([]);
  });
});

describe("upgrading", () => {
  /** Frozen as version 1 shipped it. The drift check fails the open if the source's copy is ever edited. */
  const VERSION_1 = sqlMigration({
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
  });

  it("a store from the previous version keeps its marks after the upgrade", () => {
    const old = path.join(dir, "old.sqlite3");
    const marks = { group: "Example", order: 1, starred: true, colour: "#3d85c6", note: "a note", tags: ["demo"] };
    const db = openDatabase(old, { wal: false });
    runMigrations(db, [VERSION_1]);
    db.prepare("INSERT INTO session_marks VALUES (?, ?, ?)").run(A.configDir, A.sessionId, JSON.stringify(marks));
    db.prepare("INSERT INTO seen_session VALUES (?, ?, ?, ?, ?, ?)").run(A.configDir, A.sessionId, "/example/project", "old", at(1).getTime(), at(2).getTime());
    db.close();

    const upgraded = openMarksStore(old);

    expect(upgraded.get(A)).toEqual(marks);
    expect(upgraded.recentlyClosed()).toEqual([{ ...A, cwd: "/example/project", name: "old", closedAt: at(2) }]);
    expect(upgraded.lookedAt(A)).toBeNull();
    expect(upgraded.markLookedAt(A, at(3))).toBe(true);
    upgraded.close();
  });
});

describe("two processes", () => {
  const WRITES = 100;
  /** Node strips the source's types; the hook points its `.js` specifiers at the `.ts` files. */
  const WRITER = `
    import { registerHooks } from "node:module";
    registerHooks({ resolve: (specifier, context, next) =>
      next(context.parentURL?.endsWith(".ts") && specifier.startsWith(".") ? specifier.replace(/\\.js$/, ".ts") : specifier, context) });
    const [source, file, key, writer, writes] = process.argv.slice(1);
    const { openMarksStore } = await import(source);
    process.stdout.write("ready");
    await new Promise((resolve) => process.stdin.once("data", resolve));
    const store = openMarksStore(file);
    for (let n = 0; n < Number(writes); n++) store.update(JSON.parse(key), { addTags: [writer + n] });
    store.close();
    process.exit(0);`;

  const startWriter = (target: string, writer: string) => {
    const source = new URL("./marks-store.ts", import.meta.url).href;
    const args = ["--input-type=module", "-e", WRITER, source, target, JSON.stringify(A), writer, String(WRITES)];
    return spawn(process.execPath, args, { stdio: ["pipe", "pipe", "inherit"] });
  };

  it("lose nothing when both create the file and write the same session at once", async () => {
    const fresh = path.join(dir, "fresh.sqlite3");
    const writers = ["x", "y"].map((writer) => startWriter(fresh, writer));
    const exits = writers.map((child) => once(child, "exit"));
    await Promise.all(writers.map((child) => once(child.stdout, "data")));
    for (const child of writers) child.stdin.write("go");

    expect((await Promise.all(exits)).map(([code]) => code)).toEqual([0, 0]);
    const result = openMarksStore(fresh);
    expect(result.get(A).tags).toHaveLength(2 * WRITES);
    result.close();
  }, 30_000);

  it("see each other's writes to different fields", () => {
    const other = openMarksStore(file);
    store.update(A, { note: "from one" });
    other.update(A, { starred: true });

    expect(store.get(A)).toMatchObject({ note: "from one", starred: true });
    other.close();
  });
});
