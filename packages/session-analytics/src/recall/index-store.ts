import { contentHashOf, openDatabase, quoteIdent, runMigrations, spanFtsTablesDdl, SpanFtsTables, sqlMigration, WatermarkTable, watermarkTableDdl, type Db } from "@titan-design/store-sqlite";
import { entitiesIn } from "./entities.js";
import type { RecallDocument } from "./index-documents.js";
import type { LineageLink } from "./lineage.js";
import type { EventRow } from "./snapshot-types.js";

/** A file's state without reading it; a transcript with the same two values is taken as unchanged. */
export interface TranscriptStat {
  size: number;
  mtimeMs: number;
}

/** What the index is filled from, and what quotes are read back from. Only `transcriptBytes` and the event reads touch content. */
export interface RecallPorts {
  /** Null when the file is gone. */
  transcriptStat(transcriptPath: string): TranscriptStat | null | Promise<TranscriptStat | null>;
  /** The bytes from `start` up to but not including `end`, fewer when the file is shorter; null when it is gone. */
  transcriptBytes(transcriptPath: string, start: number, end: number): Uint8Array | null | Promise<Uint8Array | null>;
  /** Every row after event `afterEventId` whose actor or target is one of `names`. */
  eventsNaming(names: readonly string[], afterEventId: number): readonly EventRow[] | Promise<readonly EventRow[]>;
  eventsById(eventIds: readonly number[]): readonly EventRow[] | Promise<readonly EventRow[]>;
  /** Every row whose `ref` is one of `refs`, whoever it is from or to. */
  eventsAbout(refs: readonly string[]): readonly EventRow[] | Promise<readonly EventRow[]>;
}

const SPANS = { name: "recall", contentlessDelete: true } as const;
export const EVENTS_KEY = "events";

const SCHEMA = sqlMigration({
  version: 1,
  name: "recall:lineage-index",
  sql: `${spanFtsTablesDdl(SPANS)}${watermarkTableDdl({ name: "recall_watermark" })}
    CREATE TABLE recall_source ( -- one per session of the lineage
      source_id   INTEGER PRIMARY KEY, -- its recall_watermark row
      session_id  TEXT NOT NULL UNIQUE,
      path        TEXT NOT NULL,
      agent_name  TEXT NOT NULL,
      start_at    TEXT,
      generation  INTEGER NOT NULL,
      lines       INTEGER NOT NULL DEFAULT 0, -- read so far
      prompts     INTEGER NOT NULL DEFAULT 0, -- read so far
      tail_length INTEGER NOT NULL DEFAULT 0  -- bytes before the watermark that prefix_hash covers
    );
    CREATE TABLE recall_doc ( -- what recall_span leaves out; the text itself is stored nowhere
      doc_id  INTEGER PRIMARY KEY,
      line    INTEGER, -- null for an event
      at      TEXT,
      at_ms   INTEGER,
      speaker TEXT NOT NULL,
      hash    TEXT NOT NULL
    );
    CREATE TABLE recall_entity (value TEXT NOT NULL, doc_id INTEGER NOT NULL, PRIMARY KEY (value, doc_id)) WITHOUT ROWID;
    CREATE TABLE recall_generation (generation INTEGER PRIMARY KEY, start_ms INTEGER);
    CREATE TABLE recall_briefed (agent_id TEXT PRIMARY KEY);`,
});

/** Where a document sits in its source, and the raw content its hash pins. */
interface Placement {
  sourceId: number;
  ownerRef: string;
  /** A transcript byte offset, or an event id. */
  offset: number;
  length: number;
  line: number | null;
  raw: string;
}

/** One lineage's index. It holds no text: every quote is read back through the ports of the last refresh. */
export class LineageIndex {
  /** @internal */
  readonly db: Db;
  /** @internal */
  readonly watermarks: WatermarkTable;
  /** @internal */
  ports: RecallPorts | null = null;
  /** @internal As of the last refresh. `recall_source` leaves out the sessions whose transcript was never seen. */
  lineage: readonly LineageLink[] = [];
  private readonly spans: SpanFtsTables;
  private readonly insertDoc;
  private readonly insertEntity;

  /** @internal */
  constructor(db: Db) {
    this.db = db;
    this.spans = new SpanFtsTables(db, SPANS);
    this.watermarks = new WatermarkTable(db, { name: "recall_watermark" });
    this.insertDoc = db.prepare("INSERT OR IGNORE INTO recall_doc (doc_id, line, at, at_ms, speaker, hash) VALUES (?, ?, ?, ?, ?, ?)");
    this.insertEntity = db.prepare("INSERT OR IGNORE INTO recall_entity (value, doc_id) VALUES (?, ?)");
  }

  close(): void {
    this.db.close();
  }

  /** @internal */
  add({ sourceId, ownerRef, offset, length, line, raw }: Placement, { field, speaker, text, names, at }: RecallDocument & { speaker: string }): void {
    const docId = this.spans.index({ ownerRef, field, sourceId, byteOffset: offset, byteLength: length }, text);
    this.insertDoc.run(docId, line, at, at === null ? null : Date.parse(at), speaker, contentHashOf(raw));
    for (const value of new Set([...names, ...entitiesIn(text)])) this.insertEntity.run(value, docId);
  }

  /** @internal Forgets what a source said and starts it again from its first byte. */
  restart(key: string): void {
    const { sourceId } = this.watermarks.ensure(key);
    for (const table of ["recall_entity", "recall_doc"]) {
      this.db.prepare(`DELETE FROM ${quoteIdent(table)} WHERE doc_id IN (SELECT span_id FROM recall_span WHERE source_id = ?)`).run(sourceId);
    }
    this.spans.purgeSource(sourceId);
    this.watermarks.rewind(key);
    this.db.prepare("UPDATE recall_source SET lines = 0, prompts = 0, tail_length = 0 WHERE source_id = ?").run(sourceId);
  }

  /** @internal Runs `work` as one write, so a crash or a second process sees all of it or none. */
  write<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }
}

/** Opens the index file, creating it when absent. `:memory:` works for tests. */
export function openLineageIndex(file: string): LineageIndex {
  const db = openDatabase(file);
  runMigrations(db, [SCHEMA]);
  return new LineageIndex(db);
}
