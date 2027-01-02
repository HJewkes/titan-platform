import { splitLines, verifyCitation, type Citation } from "@titan-design/evidence";
import { meaningfulTerms, orExpression } from "@titan-design/retrieval";
import { contentHashOf } from "@titan-design/store-sqlite";
import type { RecallCitation } from "./citation.js";
import { aboutKeys } from "./entities.js";
import { transcriptDocument } from "./index-documents.js";
import { EVENTS_KEY, type LineageIndex, type RecallPorts } from "./index-store.js";

export interface RecallRequest {
  /** Free text; the lines that hold most of its rarer words come first. */
  query?: string;
  /** One pull request, task id, agent name, message id, commit sha or file path, matched whole. Alone, newest first. */
  about?: string;
  /** 1 for the oldest. A resume does not start a new one. */
  generation?: number;
  /** 8 when left out, and never more than 20. */
  limit?: number;
}

export interface RecallHit {
  citation: RecallCitation;
  at: string | null;
  /** An agent's name, `human` for the owner, or `compaction` for the summary written at one. */
  speaker: string;
  /** Read back from the source; null when it is pruned or too short for a citation check. */
  quote: string | null;
  /** The source no longer holds the line that was indexed. */
  pruned: boolean;
}

interface DocumentRow {
  doc_id: number;
  byte_offset: number;
  byte_length: number;
  line: number | null;
  at: string | null;
  speaker: string;
  hash: string;
  session_id: string | null;
  path: string | null;
}

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const DEFAULT_NEIGHBOURS = 3;
const QUOTE_CHARS = 400;
/** How much of a quote may come before the word it was found by. */
const LEAD_CHARS = 80;

const COLUMNS = "d.doc_id, s.byte_offset, s.byte_length, d.line, d.at, d.speaker, d.hash, src.session_id, src.path";
const JOINS = "JOIN recall_span s ON s.span_id = d.doc_id LEFT JOIN recall_source src ON src.source_id = s.source_id";
const GENERATION = "coalesce(src.generation, (SELECT max(g.generation) FROM recall_generation g WHERE g.start_ms <= d.at_ms), 1)";

/** The lines of the lineage that best match, each with a citation and a checked quote. Refresh the index first. */
export async function recall(index: LineageIndex, { query, about, generation, limit = DEFAULT_LIMIT }: RecallRequest): Promise<RecallHit[]> {
  const ports = portsOf(index);
  const entity = about?.trim() ? about.trim() : null;
  if (!query?.trim() && entity === null) throw new RangeError("recall needs a query or an about");
  const terms = query?.trim() ? termsOf(query) : null;
  if (terms?.length === 0) return [];
  const keys = entity === null ? [] : aboutKeys(entity);
  const where: string[] = [];
  const values: (string | number)[] = [];
  const only = (condition: string, ...bound: (string | number)[]) => {
    where.push(condition);
    values.push(...bound);
  };
  if (terms) only("recall_fts MATCH ?", orExpression(terms));
  if (keys.length) only(`d.doc_id IN (SELECT doc_id FROM recall_entity WHERE value IN (${keys.map(() => "?").join(", ")}))`, ...keys);
  if (generation !== undefined) only(`${GENERATION} = ?`, generation);
  const from = terms ? "recall_fts JOIN recall_doc d ON d.doc_id = recall_fts.rowid" : "recall_doc d";
  const order = `${terms ? "recall_fts.rank, " : ""}d.at_ms DESC, d.doc_id DESC`;
  const sql = `SELECT ${COLUMNS} FROM ${from} ${JOINS} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`;
  const rows = index.db.prepare<(string | number)[], DocumentRow>(sql).all(...values, countOf(limit));
  return readHits(ports, rows, [...(entity === null ? [] : marksOf(entity)), ...(terms ?? [])]);
}

/** The hit's own line with up to `k` indexed lines on each side of it in the same source, oldest first. */
export async function neighbours(index: LineageIndex, { citation }: Pick<RecallHit, "citation">, k = DEFAULT_NEIGHBOURS): Promise<RecallHit[]> {
  const ports = portsOf(index);
  const count = countOf(k);
  const at = citation.kind === "event" ? citation.eventId : citation.line;
  const position = citation.kind === "event" ? "s.byte_offset" : "d.line";
  const source = citation.kind === "event" ? "s.owner_ref = ?" : "substr(src.session_id, 1, 8) = ?";
  const near = (condition: string, order: string, limit: number) =>
    index.db
      .prepare<(string | number)[], DocumentRow>(`SELECT ${COLUMNS} FROM recall_doc d ${JOINS} WHERE ${source} AND ${position} ${condition} ? ORDER BY ${position} ${order} LIMIT ?`)
      .all(citation.kind === "event" ? EVENTS_KEY : citation.session8, at, limit);
  return readHits(ports, [...near("<", "DESC", count).reverse(), ...near("=", "ASC", 1), ...near(">", "ASC", count)], []);
}

function portsOf(index: LineageIndex): RecallPorts {
  if (!index.ports) throw new Error("refresh the lineage index before reading it");
  return index.ports;
}

function countOf(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`not a count: ${limit}`);
  return Math.min(limit, MAX_LIMIT);
}

/** A query made only of common or short words is still searched, by those words. */
function termsOf(query: string): string[] {
  const terms = meaningfulTerms(query);
  return terms.length ? terms : (query.match(/[\p{L}\p{N}]+/gu) ?? []);
}

/** How an entity may be written where it was found: a pull request shows as its bare number in a URL or a command. */
const marksOf = (entity: string): string[] => [entity, ...(/(?:^|[#/\s])(\d+)$/.exec(entity)?.slice(1) ?? [])];

async function readHits(ports: RecallPorts, rows: readonly DocumentRow[], marks: readonly string[]): Promise<RecallHit[]> {
  const eventIds = rows.filter((row) => row.line === null).map((row) => row.byte_offset);
  const events = eventIds.length ? await ports.eventsById(eventIds) : [];
  const bodies = new Map(events.map((event) => [event.eventId, event.body]));
  return Promise.all(rows.map(async (row) => toHit(row, row.line === null ? (bodies.get(row.byte_offset) ?? null) : await readLine(ports, row), marks)));
}

async function readLine(ports: RecallPorts, { path, byte_offset: start, byte_length: length }: DocumentRow): Promise<string | null> {
  const bytes = path === null ? null : await ports.transcriptBytes(path, start, start + length);
  return bytes && Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
}

function toHit(row: DocumentRow, raw: string | null, marks: readonly string[]): RecallHit {
  const citation: RecallCitation = row.line === null ? { kind: "event", eventId: row.byte_offset } : { kind: "transcript", session8: row.session_id!.slice(0, 8), line: row.line };
  const hit = { citation, at: row.at, speaker: row.speaker };
  if (raw === null || contentHashOf(raw) !== row.hash) return { ...hit, quote: null, pruned: true };
  return { ...hit, quote: checkedQuote(row, raw, marks), pruned: false };
}

/** A transcript line is checked by what it says, since its JSON escapes quotes and line breaks. */
function checkedQuote({ line }: DocumentRow, raw: string, marks: readonly string[]): string | null {
  const text = line === null ? raw : (transcriptDocument(raw)?.text ?? "");
  const lines = line === null ? splitLines(text) : [];
  if (line !== null) lines[line - 1] = text;
  const cited: Citation = { path: "source", lineStart: line ?? 1, lineEnd: lines.length, quote: excerpt(text, marks) };
  return verifyCitation({ lines: () => lines }, cited).ok ? cited.quote : null;
}

/** At most `QUOTE_CHARS` of the text, from where most of the marks fall close together. */
function excerpt(text: string, marks: readonly string[]): string {
  const whole = text.trim();
  if (whole.length <= QUOTE_CHARS) return whole;
  const found = marks.flatMap((mark) => {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${mark.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu");
    return [...whole.matchAll(pattern)].map(({ index }) => ({ mark, index }));
  });
  const marksFrom = (from: number) => new Set(found.filter((f) => f.index >= from && f.index + f.mark.length <= from - LEAD_CHARS + QUOTE_CHARS).map((f) => f.mark)).size;
  const best = found.map(({ index }) => ({ index, marks: marksFrom(index) })).reduce((a, b) => (b.marks > a.marks ? b : a), { index: 0, marks: 0 }).index;
  const start = Math.min(Math.max(0, best - LEAD_CHARS), whole.length - QUOTE_CHARS);
  // A cut can fall inside a surrogate pair.
  return whole.slice(start, start + QUOTE_CHARS).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "").trim();
}
