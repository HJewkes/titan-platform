import { createHash } from "node:crypto";
import { eventDocument, transcriptDocument } from "./index-documents.js";
import { EVENTS_KEY, type LineageIndex, type RecallPorts } from "./index-store.js";
import type { LineageLink } from "./lineage.js";
import { nameHolder } from "./snapshot.js";
import type { EventRow } from "./snapshot-types.js";

const READ_BYTES = 4 * 1024 * 1024;
/** How much of what was already read is checked before reading on. */
const TAIL_BYTES = 1024;
const NEWLINE = 0x0a;

interface SourceRow {
  source_id: number;
  session_id: string;
  path: string;
  agent_name: string;
  start_at: string | null;
  lines: number;
  prompts: number;
  tail_length: number;
}

/** A session of the lineage, over the launches that shared it. */
interface Session {
  sessionId: string;
  path: string | null;
  agentName: string;
  start: string | null;
  generation: number;
  agentIds: string[];
}

const sessionKey = (sessionId: string): string => `session:${sessionId}`;
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/**
 * Brings the index up to date with the lineage, reading only what was added since the last refresh. A transcript that
 * shrank or was replaced is indexed again from its start; one that is gone keeps its entries, which then come back
 * pruned. Throws on an empty lineage, which would otherwise empty the index.
 */
export async function refreshLineageIndex(index: LineageIndex, lineage: readonly LineageLink[], ports: RecallPorts): Promise<void> {
  if (!lineage.length) throw new RangeError("the lineage has no links");
  index.ports = ports;
  index.lineage = lineage;
  const sessions = sessionsOf(lineage);
  index.write(() => adoptLineage(index, lineage, sessions));
  await refreshEvents(index, lineage, ports);
  for (const session of sessions) if (session.path !== null) await refreshTranscript(index, session, session.path, ports);
}

/** Each link's generation, 1 for the oldest. A resume carries on the generation before it. */
function generationsOf(lineage: readonly LineageLink[]): number[] {
  let generation = 0;
  return lineage.map(({ began }) => (generation === 0 || began !== "resume" ? ++generation : generation));
}

function sessionsOf(lineage: readonly LineageLink[]): Session[] {
  const sessions = new Map<string, Session>();
  const generations = generationsOf(lineage);
  lineage.forEach((link, i) => {
    if (link.sessionId === null) return;
    const earlier = sessions.get(link.sessionId);
    sessions.set(link.sessionId, {
      sessionId: link.sessionId,
      path: link.transcriptPath ?? earlier?.path ?? null,
      agentName: link.agentName,
      start: earlier?.start ?? link.start,
      generation: generations[i]!,
      agentIds: [...(earlier?.agentIds ?? []), ...(link.agentId === null ? [] : [link.agentId])],
    });
  });
  return [...sessions.values()];
}

function adoptLineage(index: LineageIndex, lineage: readonly LineageLink[], sessions: readonly Session[]): void {
  const { db, watermarks } = index;
  db.prepare("DELETE FROM recall_generation").run();
  const addGeneration = db.prepare("INSERT OR IGNORE INTO recall_generation (generation, start_ms) VALUES (?, ?)");
  generationsOf(lineage).forEach((generation, i) => {
    const { start } = lineage[i]!;
    addGeneration.run(generation, start === null ? null : Date.parse(start));
  });
  const kept = new Set(sessions.map((s) => s.sessionId));
  for (const { session_id: id } of db.prepare<[], SourceRow>("SELECT * FROM recall_source").all()) {
    if (kept.has(id)) continue;
    index.restart(sessionKey(id));
    db.prepare("DELETE FROM recall_source WHERE session_id = ?").run(id);
  }
  const addSource = db.prepare("INSERT OR IGNORE INTO recall_source (source_id, session_id, path, agent_name, start_at, generation) VALUES (?, ?, ?, ?, ?, ?)");
  const update = db.prepare("UPDATE recall_source SET path = coalesce(?, path), agent_name = ?, start_at = ?, generation = ? WHERE session_id = ?");
  for (const { sessionId, path, agentName, start, generation } of sessions) {
    if (path !== null) addSource.run(watermarks.ensure(sessionKey(sessionId)).sourceId, sessionId, path, agentName, start, generation);
    update.run(path, agentName, start, generation, sessionId);
  }
}

async function refreshEvents(index: LineageIndex, lineage: readonly LineageLink[], ports: RecallPorts): Promise<void> {
  const mine = nameHolder(lineage);
  // Which rows are the lineage's depends on who held which name when, so a change in that reads the log again.
  const holders = sha256(Buffer.from(JSON.stringify(lineage.filter((l, i) => l.agentName !== lineage[i - 1]?.agentName).map((l) => [l.agentName, l.start]))));
  let mark = index.watermarks.ensure(EVENTS_KEY);
  if (mark.prefixHash !== holders) {
    index.write(() => index.restart(EVENTS_KEY));
    mark = index.watermarks.ensure(EVENTS_KEY);
  }
  const names = [...new Set(lineage.map((l) => l.agentName))];
  const rows = (await ports.eventsNaming(names, mark.lastOffset)).filter((row) => row.eventId > mark.lastOffset);
  if (!rows.length && mark.prefixHash === holders) return;
  index.write(() => {
    for (const row of rows) addEvent(index, mark.sourceId, row, mine(row.actor, row.at) || mine(row.target, row.at));
    const lastOffset = rows.reduce((last, row) => Math.max(last, row.eventId), mark.lastOffset);
    index.watermarks.advance(EVENTS_KEY, { lastOffset, prefixHash: holders });
  });
}

function addEvent(index: LineageIndex, sourceId: number, row: EventRow, isMine: boolean): void {
  if (row.kind === "agent_spawned" && row.msgId !== null && typeof row.meta.briefing_chars === "string") {
    index.db.prepare("INSERT OR IGNORE INTO recall_briefed (agent_id) VALUES (?)").run(row.msgId);
  }
  const document = isMine ? eventDocument(row) : null;
  if (!document) return;
  const raw = document.text;
  index.add({ sourceId, ownerRef: EVENTS_KEY, offset: row.eventId, length: Buffer.byteLength(raw), line: null, raw }, { ...document, speaker: row.actor });
}

async function refreshTranscript(index: LineageIndex, session: Session, path: string, ports: RecallPorts): Promise<void> {
  const key = sessionKey(session.sessionId);
  const stat = await ports.transcriptStat(path);
  const known = index.watermarks.ensure(key);
  if (!stat || (known.fileSize === stat.size && known.fileMtime === String(stat.mtimeMs))) return;
  const appended = await isAppendOnly(index, key, path, stat.size, ports);
  if (appended === null) return;
  if (!appended) index.write(() => index.restart(key));
  let wanted = READ_BYTES;
  for (;;) {
    const from = index.watermarks.ensure(key).lastOffset;
    const to = Math.min(from + wanted, stat.size);
    const bytes = from < to ? await ports.transcriptBytes(path, from, to) : new Uint8Array();
    if (!bytes) return;
    const end = bytes.lastIndexOf(NEWLINE) + 1;
    if (end > 0) index.write(() => addLines(index, session, from, bytes.subarray(0, end)));
    else if (to >= stat.size) return settle(index, key, from, { fileSize: stat.size, fileMtime: String(stat.mtimeMs) });
    wanted = end > 0 ? READ_BYTES : wanted * 2;
  }
}

/** Whether the bytes before the watermark are still the ones that were read; null when the file has gone. */
async function isAppendOnly(index: LineageIndex, key: string, path: string, size: number, ports: RecallPorts): Promise<boolean | null> {
  const { lastOffset, prefixHash } = index.watermarks.ensure(key);
  if (lastOffset === 0) return true;
  if (size < lastOffset) return false;
  const tail = await ports.transcriptBytes(path, lastOffset - sourceRow(index, key).tail_length, lastOffset);
  return tail && sha256(tail) === prefixHash;
}

const sourceRow = (index: LineageIndex, key: string): SourceRow =>
  index.db.prepare<[string], SourceRow>("SELECT * FROM recall_source WHERE session_id = ?").get(key.slice(sessionKey("").length))!;

/** Records the file's state once all of it is read, so a refresh that stops halfway never looks finished. */
function settle(index: LineageIndex, key: string, from: number, file: { fileSize: number; fileMtime: string }): void {
  index.write(() => {
    const { lastOffset, prefixHash } = index.watermarks.ensure(key);
    if (lastOffset === from) index.watermarks.advance(key, { lastOffset, prefixHash, ...file });
  });
}

/** Indexes whole lines that start at byte `from`; nothing when another refresh has already moved past it. */
function addLines(index: LineageIndex, session: Session, from: number, bytes: Uint8Array): void {
  const key = sessionKey(session.sessionId);
  const { sourceId, lastOffset } = index.watermarks.ensure(key);
  if (lastOffset !== from) return;
  const briefedPrompts = wasBriefed(index, session) ? 1 : 0;
  let { lines, prompts } = sourceRow(index, key);
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let start = 0; start < buffer.length; ) {
    const end = buffer.indexOf(NEWLINE, start);
    const raw = buffer.toString("utf8", start, end);
    lines += 1;
    const document = transcriptDocument(raw);
    // The first prompt of a briefed agent is its brief, whoever wrote it.
    const isBrief = document?.isPrompt === true && ++prompts <= briefedPrompts;
    if (document && document.text !== "" && !isBrief) {
      const placement = { sourceId, ownerRef: key, offset: from + start, length: end - start, line: lines, raw };
      index.add(placement, { ...document, speaker: document.speaker ?? session.agentName, at: document.at ?? session.start });
    }
    start = end + 1;
  }
  const tail = bytes.subarray(-TAIL_BYTES);
  index.db.prepare("UPDATE recall_source SET lines = ?, prompts = ?, tail_length = ? WHERE source_id = ?").run(lines, prompts, tail.length, sourceId);
  index.watermarks.advance(key, { lastOffset: from + bytes.length, prefixHash: sha256(tail) });
}

function wasBriefed(index: LineageIndex, { agentIds }: Session): boolean {
  const isBriefed = index.db.prepare("SELECT 1 FROM recall_briefed WHERE agent_id = ?");
  return agentIds.some((id) => isBriefed.get(id) !== undefined);
}
