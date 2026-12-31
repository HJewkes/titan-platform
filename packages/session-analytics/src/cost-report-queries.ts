import { AUDIT_FACET, EPISODE_TABLE, FACET_TABLE, KIT } from "@titan-design/session-graph";
import type { Db } from "@titan-design/store-sqlite";
import type { SessionFacts } from "./classify-session.js";
import type { TaskInitiative } from "./initiative.js";

/** ISO bounds on request `ts`: `since` inclusive, `until` exclusive, null for open. */
export interface ReportWindow {
  since: string | null;
  until: string | null;
}

export function inWindow(window: ReportWindow, ts: string): boolean {
  return (window.since === null || ts >= window.since) && (window.until === null || ts < window.until);
}

/** SQL for the lower bound alone, binding `@since`. */
export function sinceSql(column: string): string {
  return `(@since IS NULL OR ${column} >= @since)`;
}

/** SQL form of `inWindow`, binding `@since` and `@until`. */
export function inWindowSql(column: string): string {
  return `${sinceSql(column)} AND (@until IS NULL OR ${column} < @until)`;
}

/** One deduplicated, priced request as the `request_cost` view returns it. */
export interface CostRow {
  sessionId: string;
  requestId: string;
  ts: string;
  model: string;
  /** Tokens in context at the request. */
  contextTokens: number;
  isSidechain: boolean;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  outputTokens: number;
  inputCostUsd: number;
  cacheReadCostUsd: number;
  cacheWrite5mCostUsd: number;
  cacheWrite1hCostUsd: number;
  outputCostUsd: number;
  costUsd: number;
  priced: boolean;
  isCold: boolean;
  contextBand: string;
  gapBand: string | null;
  wakeCause: string | null;
  wakeDelivery: string | null;
}

/** What the report needs about one session beyond its requests. */
export interface SessionContext {
  facts: SessionFacts;
  cwd: string | null;
  account: string | null;
  tasks: TaskInitiative[];
  /** First to last main-thread request over the whole session, not just the window. */
  lifetimeMs: number;
  /** Stored episode rows of every heuristic, in episode order. */
  episodes: StoredEpisode[];
}

interface StoredEpisode {
  heuristic: string;
  openedBy: string;
}

export interface CompactionRow {
  trigger: string | null;
  midLoop: boolean;
  droppedTokens: number | null;
}

const IN_WINDOW = inWindowSql("ts");
const IN_SESSIONS = "session_id IN (SELECT value FROM json_each(@ids))";

// The 5m write column mirrors the view: a split-less write is billed at the 5m rate.
const COST_ROWS = `
  SELECT session_id AS sessionId, request_id AS requestId, ts, model, COALESCE(context_tokens, 0) AS contextTokens, is_sidechain AS isSidechain,
    input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens,
    CASE WHEN cache_creation_5m + cache_creation_1h = 0 THEN cache_creation_tokens ELSE cache_creation_5m END AS cacheWrite5mTokens,
    cache_creation_1h AS cacheWrite1hTokens, output_tokens AS outputTokens,
    input_cost_usd AS inputCostUsd, cache_read_cost_usd AS cacheReadCostUsd,
    cache_write_5m_cost_usd AS cacheWrite5mCostUsd, cache_write_1h_cost_usd AS cacheWrite1hCostUsd,
    output_cost_usd AS outputCostUsd, cost_usd AS costUsd, priced, is_cold AS isCold,
    context_band AS contextBand, gap_band AS gapBand, wake_cause AS wakeCause, wake_delivery AS wakeDelivery
  FROM request_cost WHERE ${IN_WINDOW}
`;

export function readCostRows(db: Db, window: ReportWindow): CostRow[] {
  type Row = Omit<CostRow, "priced" | "isCold" | "isSidechain"> & { priced: number; isCold: number; isSidechain: number | null };
  const rows = db.prepare<[object], Row>(COST_ROWS).all(window);
  return rows.map((row) => ({ ...row, priced: row.priced === 1, isCold: row.isCold === 1, isSidechain: row.isSidechain === 1 }));
}

export function readCompactions(db: Db, window: ReportWindow): CompactionRow[] {
  const sql = `SELECT trigger, mid_loop AS midLoop, dropped_tokens AS droppedTokens FROM compaction WHERE ${IN_WINDOW}`;
  const rows = db.prepare<[object], (Omit<CompactionRow, "midLoop"> & { midLoop: number | null })>(sql).all(window);
  return rows.map((row) => ({ ...row, midLoop: row.midLoop === 1 }));
}

/** The graph's own price version, which is what `request_cost` priced with; null before any price row exists. */
export function readPriceTableVersion(db: Db): number | null {
  return db.prepare<[], { version: number | null }>("SELECT MAX(table_version) AS version FROM price").get()?.version ?? null;
}

/** Indexed transcripts, and the readable (status `ok`) ones whose audit facet is missing or older than `facetVersion`; a quarantined or missing file cannot be extracted, so it is no backlog. */
export function readCoverage(db: Db, facetVersion: number | null): { transcriptsIndexed: number; facetBacklog: number } {
  const indexed = db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM "${KIT.watermark}"`).get();
  const backlog = db
    .prepare<[object], { n: number }>(
      `SELECT COUNT(*) AS n FROM "${KIT.watermark}" t LEFT JOIN "${FACET_TABLE}" f
         ON f.transcript_id = t.source_id AND f.facet = @facet AND (@version IS NULL OR f.version >= @version)
       WHERE t.status = 'ok' AND f.transcript_id IS NULL`,
    )
    .get({ facet: AUDIT_FACET, version: facetVersion });
  return { transcriptsIndexed: indexed?.n ?? 0, facetBacklog: backlog?.n ?? 0 };
}

/** An arrival that opens a wake episode: a turn-start record or a mid-loop `queued_command` delivery. */
export interface WakeEventRow {
  key: string;
  sessionId: string;
  cause: string;
  delivery: string;
  fromName: string | null;
  /** The channel tag's broadcast flag; for rows extracted before it was stored, the same `msg_id` reached more than one session. */
  broadcast: boolean;
}

/** One agent-chat identity: the name a session carries and how it came to carry it. */
export interface AgentNameRow {
  sessionId: string;
  agentName: string;
  originKind: string | null;
  profile: string | null;
}

const EPISODE_DELIVERIES = "('turn_start', 'mid_loop')";

// A record with several blocks is one event; its last block decides, as the request rollup does.
// A forked session copies a DM's msg_id, so fan-out only stands in for a NULL flag on pre-EXTRACT_VERSION 8 rows.
const WAKE_EVENTS = `
  WITH event AS (
    SELECT transcript_id, byte_offset, MAX(block_index) AS block_index FROM inbound
    WHERE ${IN_SESSIONS} AND ${IN_WINDOW} AND delivery IN ${EPISODE_DELIVERIES}
    GROUP BY transcript_id, byte_offset
  ), fanout AS (
    SELECT msg_id, COUNT(DISTINCT session_id) AS receivers FROM inbound
    WHERE msg_id IN (SELECT i.msg_id FROM event JOIN inbound i USING (transcript_id, byte_offset, block_index))
    GROUP BY msg_id
  )
  SELECT i.transcript_id || ':' || i.byte_offset AS key, i.session_id AS sessionId, i.cause, i.delivery,
    i.from_name AS fromName, COALESCE(i.broadcast, COALESCE(f.receivers, 1) > 1) AS broadcast
  FROM event JOIN inbound i USING (transcript_id, byte_offset, block_index)
  LEFT JOIN fanout f ON f.msg_id = i.msg_id
  ORDER BY i.transcript_id, i.byte_offset`;

const REQUEST_EVENTS = `
  SELECT d.request_id AS requestId, d.transcript_id || ':' || (
    SELECT MAX(i.byte_offset) FROM inbound i
    WHERE i.transcript_id = d.transcript_id AND i.session_id = d.session_id AND i.byte_offset < d.byte_offset
      AND i.delivery IN ${EPISODE_DELIVERIES}) AS eventKey
  FROM request_dedup d WHERE d.${IN_SESSIONS} AND ${inWindowSql("d.ts")}`;

export function readWakeEvents(db: Db, window: ReportWindow, sessionIds: readonly string[]): WakeEventRow[] {
  const rows = db.prepare<[object], (Omit<WakeEventRow, "broadcast"> & { broadcast: number })>(WAKE_EVENTS).all({ ...window, ids: JSON.stringify(sessionIds) });
  return rows.map((row) => ({ ...row, broadcast: row.broadcast === 1 }));
}

/** The event each request in the window follows, keyed by `request_id`; null before a transcript's first event. */
export function readRequestEvents(db: Db, window: ReportWindow, sessionIds: readonly string[]): Map<string, string | null> {
  const rows = db.prepare<[object], { requestId: string; eventKey: string | null }>(REQUEST_EVENTS).all({ ...window, ids: JSON.stringify(sessionIds) });
  return new Map(rows.map((row) => [row.requestId, row.eventKey]));
}

export function readAgentNames(db: Db): AgentNameRow[] {
  const sql = `SELECT session_id AS sessionId, agent_name AS agentName, origin_kind AS originKind, profile FROM session_origin WHERE agent_name IS NOT NULL`;
  return db.prepare<[], AgentNameRow>(sql).all();
}

/** Each agent-chat agent id to the sessions it ran as; the broker log names agents by id. */
export function readAgentSessions(db: Db): Map<string, string[]> {
  const sql = `SELECT agent_id AS agentId, session_id AS sessionId FROM session_origin WHERE agent_id IS NOT NULL`;
  const sessions = new Map<string, string[]>();
  for (const row of db.prepare<[], { agentId: string; sessionId: string }>(sql).all()) sessions.set(row.agentId, [...(sessions.get(row.agentId) ?? []), row.sessionId]);
  return sessions;
}

export function readSessionContexts(db: Db, sessionIds: readonly string[]): Map<string, SessionContext> {
  const ids = JSON.stringify(sessionIds);
  const contexts = new Map<string, SessionContext>(sessionIds.map((id) => [id, emptyContext()]));
  addSessionRows(db, ids, contexts);
  addOrigins(db, ids, contexts);
  addInbounds(db, ids, contexts);
  addSignals(db, ids, contexts);
  addTaskInitiatives(db, ids, contexts);
  addLifetimes(db, ids, contexts);
  addEpisodes(db, ids, contexts);
  return contexts;
}

function emptyContext(): SessionContext {
  return { facts: { inboundKinds: [], signalKinds: [], humanTurnCount: 0 }, cwd: null, account: null, tasks: [], lifetimeMs: 0, episodes: [] };
}

function addSessionRows(db: Db, ids: string, contexts: Map<string, SessionContext>): void {
  const sql = `SELECT session_id AS sessionId, start_type AS startType, cwd, seed_prompt AS seedPrompt, account FROM session WHERE ${IN_SESSIONS}`;
  type Row = { sessionId: string; startType: string | null; cwd: string | null; seedPrompt: string | null; account: string | null };
  for (const row of db.prepare<[object], Row>(sql).all({ ids })) {
    const context = contexts.get(row.sessionId)!;
    context.cwd = row.cwd;
    context.account = row.account;
    context.facts.startType = row.startType;
    context.facts.firstUserText = row.seedPrompt;
  }
}

function addOrigins(db: Db, ids: string, contexts: Map<string, SessionContext>): void {
  const sql = `SELECT session_id AS sessionId, depth, parent_name AS parentName, origin_kind AS originKind, profile FROM session_origin WHERE ${IN_SESSIONS}`;
  type Row = { sessionId: string; depth: number | null; parentName: string | null; originKind: string | null; profile: string | null };
  for (const { sessionId, depth, ...origin } of db.prepare<[object], Row>(sql).all({ ids })) {
    contexts.get(sessionId)!.facts.origin = { ...origin, depth: depth ?? 0 };
  }
}

function addInbounds(db: Db, ids: string, contexts: Map<string, SessionContext>): void {
  const sql = `SELECT session_id AS sessionId, cause, SUM(delivery = 'turn_start') AS turnStarts
    FROM (SELECT *, ${INBOUND_COPY_RANK} AS copy_rank FROM inbound WHERE ${IN_SESSIONS})
    WHERE copy_rank = 1 GROUP BY session_id, cause`;
  for (const row of db.prepare<[object], { sessionId: string; cause: string; turnStarts: number }>(sql).all({ ids })) {
    const facts = contexts.get(row.sessionId)!.facts;
    facts.inboundKinds = [...(facts.inboundKinds ?? []), row.cause];
    if (row.cause === "human_typed") facts.humanTurnCount = row.turnStarts;
  }
}

/**
 * The inbound twin of session-graph's `SIGNAL_COPY_RANK`: a session held in two transcripts (a
 * mirror, a resumed history) carries each inbound line in both, and only the first copy counts.
 */
export const INBOUND_COPY_RANK =
  "ROW_NUMBER() OVER (PARTITION BY session_id, ts, block_index, cause, delivery, content_hash ORDER BY transcript_id, byte_offset)";

function addSignals(db: Db, ids: string, contexts: Map<string, SessionContext>): void {
  const sql = `SELECT DISTINCT session_id AS sessionId, signal FROM session_signal WHERE ${IN_SESSIONS}`;
  for (const row of db.prepare<[object], { sessionId: string; signal: string }>(sql).all({ ids })) {
    const facts = contexts.get(row.sessionId)!.facts;
    facts.signalKinds = [...(facts.signalKinds ?? []), row.signal];
  }
}

function addTaskInitiatives(db: Db, ids: string, contexts: Map<string, SessionContext>): void {
  const sql = `
    SELECT substr(e.source_ref, 9) AS sessionId, t.initiative, COUNT(*) AS edges
    FROM "${KIT.edge}" e JOIN task t ON t.task_ref = e.target_ref
    WHERE e.relation = 'ran' AND e.t_expired IS NULL AND t.initiative IS NOT NULL
      AND e.source_ref IN (SELECT 'session:' || value FROM json_each(@ids))
    GROUP BY e.source_ref, t.initiative`;
  for (const row of db.prepare<[object], ({ sessionId: string } & TaskInitiative)>(sql).all({ ids })) {
    contexts.get(row.sessionId)!.tasks.push({ initiative: row.initiative, edges: row.edges });
  }
}

/**
 * `request_dedup`'s filter for a request `r`, without the view: SQLite cannot push a session filter
 * through the view's window, so a scoped read through it ranks every request. The earliest
 * `(ts, transcript_id)` copy wins as in the view; `ts` is NOT NULL and `(transcript_id, request_id)`
 * is the key, so no two copies tie. The lookup rides `idx_request_id`.
 */
export const FIRST_COPY = `NOT EXISTS (
    SELECT 1 FROM request e WHERE e.request_id = r.request_id
      AND (e.ts < r.ts OR (e.ts = r.ts AND e.transcript_id < r.transcript_id)))`;

function addLifetimes(db: Db, ids: string, contexts: Map<string, SessionContext>): void {
  const sql = `SELECT r.session_id AS sessionId, MIN(r.ts) AS first, MAX(r.ts) AS last FROM request r
    WHERE r.${IN_SESSIONS} AND r.is_sidechain = 0 AND ${FIRST_COPY} GROUP BY r.session_id`;
  for (const row of db.prepare<[object], { sessionId: string; first: string; last: string }>(sql).all({ ids })) {
    contexts.get(row.sessionId)!.lifetimeMs = Date.parse(row.last) - Date.parse(row.first);
  }
}

function addEpisodes(db: Db, ids: string, contexts: Map<string, SessionContext>): void {
  const sql = `SELECT session_id AS sessionId, heuristic, opened_by AS openedBy FROM "${EPISODE_TABLE}" WHERE ${IN_SESSIONS} ORDER BY session_id, heuristic, episode_index`;
  for (const { sessionId, ...episode } of db.prepare<[object], ({ sessionId: string } & StoredEpisode)>(sql).all({ ids })) {
    contexts.get(sessionId)!.episodes.push(episode);
  }
}
