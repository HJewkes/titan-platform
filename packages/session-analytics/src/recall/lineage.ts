import type { CompactionBoundary, ExitRow, HandoffRow, LineagePorts, ResumeRow, SpawnRow } from "./ports.js";

export type LineageOrigin = "spawn" | "resume" | "teleport" | "successor";

/** One stretch of one agent's life, from a launch to the exit, handover or relaunch that ended it. */
export interface LineageLink {
  agentName: string;
  /** Null when a successor names a predecessor the log has no spawn row for. */
  agentId: string | null;
  sessionId: string | null;
  /** Null when the transcript is gone or no session is recorded. */
  transcriptPath: string | null;
  start: string | null;
  /** Null while the link is still open. */
  end: string | null;
  /** Null when no row records how the link began. */
  began: LineageOrigin | null;
  /** Byte offsets in the transcript of the compactions that fell inside this link, ascending. */
  compactionCuts: number[];
}

/** A name means its newest holder, never the successor of a teleport that has not landed; a session the newest agent that ran it. */
export type LineageSubject = { agentId: string } | { agentName: string } | { sessionId: string };

interface LineageLog {
  spawns: readonly SpawnRow[];
  /** The spawns that took their name: all but those of a teleport that did not land. */
  holders: readonly SpawnRow[];
  resumes: readonly ResumeRow[];
  handoffs: readonly HandoffRow[];
  exits: readonly ExitRow[];
}

/** An agent in the chain, and the handover to the agent after it. */
interface Hop {
  agentId: string | null;
  agentName: string;
  /** Launches from this event on came after the handover, so they are outside the chain. */
  before: number;
  /** Set when a teleport ended the agent's last link. */
  handover: { handedOffAt: string | null; successorStart: string | null } | null;
}

interface Previous {
  began: LineageOrigin;
  hop: Hop | null;
}

interface Run {
  link: LineageLink;
  /** When the agent's next launch began, inside the chain or not. */
  nextStart: string | null;
}

/** The subject's links and those of every agent before it, oldest first; empty when the log does not know the subject. */
export async function resolveLineage(ports: LineagePorts, subject: LineageSubject): Promise<LineageLink[]> {
  const log = readLog(ports);
  const runs = walkBack(log, subject);
  for (const { link } of runs) {
    if (link.sessionId && link.agentId) link.transcriptPath = await ports.transcriptPath(link.sessionId, link.agentId);
  }
  await placeCuts(ports, runs);
  return runs.map((run) => run.link);
}

/** A successor's spawn row is written before it registers, so its `teleportFrom` alone does not prove the teleport landed. */
function readLog(ports: LineagePorts): LineageLog {
  const all = byEvent(ports.handoffs());
  const handoffs = landedHandoffs(all);
  const landed = new Set(handoffs.map((h) => h.successorId));
  const unlanded = new Set(all.map((h) => h.successorId).filter((id) => !landed.has(id)));
  const spawns = byEvent(ports.spawns()).map((s) => (unlanded.has(s.agentId) ? { ...s, teleportFrom: null, predecessor: null } : s));
  const holders = spawns.filter((s) => !unlanded.has(s.agentId));
  return { spawns, holders, resumes: byEvent(ports.resumes()), handoffs, exits: byEvent(ports.exits()) };
}

/** One per predecessor, its last: `readHandoffs` also marks a failed attempt committed once a retry lands. */
function landedHandoffs(oldestFirst: readonly HandoffRow[]): HandoffRow[] {
  const byPredecessor = new Map(oldestFirst.filter((h) => h.committed).map((h) => [h.predecessorId, h]));
  return byEvent([...byPredecessor.values()]);
}

const byEvent = <T extends { eventId: number }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => a.eventId - b.eventId);

const newest = <T>(oldestFirst: readonly T[], matches: (row: T) => boolean): T | undefined => oldestFirst.filter(matches).at(-1);

function walkBack(log: LineageLog, subject: LineageSubject): Run[] {
  const runs: Run[] = [];
  const seen = new Set<string>();
  let hop = subjectHop(log, subject);
  while (hop && !(hop.agentId && seen.has(hop.agentId))) {
    if (hop.agentId) seen.add(hop.agentId);
    const previous = previousOf(log, hop);
    runs.unshift(...agentRuns(log, hop, previous?.began ?? null));
    hop = previous?.hop ?? null;
  }
  return runs;
}

function subjectHop(log: LineageLog, subject: LineageSubject): Hop | null {
  const agentId = subjectAgent(log, subject);
  if (!agentId) return null;
  const agentName = log.spawns.find((s) => s.agentId === agentId)?.agentName ?? newest(log.handoffs, (h) => h.successorId === agentId)?.seat;
  return agentName === undefined ? null : { agentId, agentName, before: Infinity, handover: null };
}

function subjectAgent(log: LineageLog, subject: LineageSubject): string | undefined {
  if ("agentId" in subject) return subject.agentId;
  if ("agentName" in subject) return newest(log.holders, (s) => s.agentName === subject.agentName)?.agentId;
  return newest(byEvent([...log.spawns, ...log.resumes]), (row) => row.sessionId === subject.sessionId)?.agentId;
}

/** How the agent began and the agent before it; null when no row records its start. */
function previousOf(log: LineageLog, { agentId, agentName }: Hop): Previous | null {
  const spawn = log.spawns.find((s) => s.agentId === agentId);
  const handoff = newest(log.handoffs, (h) => h.successorId === agentId);
  const fromId = spawn?.teleportFrom ?? handoff?.predecessorId;
  if (agentId && fromId) return { began: "teleport", hop: teleportedFrom(log, fromId, { agentId, agentName }, spawn, handoff) };
  if (!spawn) return null;
  if (spawn.predecessor) {
    const named = newest(log.holders, (s) => s.eventId < spawn.eventId && s.agentName === spawn.predecessor);
    return { began: "successor", hop: { agentId: named?.agentId ?? null, agentName: spawn.predecessor, before: spawn.eventId, handover: null } };
  }
  const sameSession = newest(log.spawns, (s) => s.eventId < spawn.eventId && s.sessionId !== null && s.sessionId === spawn.sessionId);
  if (!sameSession) return { began: "spawn", hop: null };
  return { began: "resume", hop: { agentId: sameSession.agentId, agentName: sameSession.agentName, before: spawn.eventId, handover: null } };
}

function teleportedFrom(log: LineageLog, fromId: string, to: { agentId: string; agentName: string }, spawn?: SpawnRow, incoming?: HandoffRow): Hop {
  const handoff = incoming ?? newest(log.handoffs, (h) => h.predecessorId === fromId && h.successorId === null);
  return {
    agentId: fromId,
    agentName: log.spawns.find((s) => s.agentId === fromId)?.agentName ?? to.agentName,
    before: spawn?.eventId ?? handoff?.eventId ?? Infinity,
    handover: { handedOffAt: handoff?.at ?? null, successorStart: spawn?.at ?? handoff?.at ?? null },
  };
}

/** The agent's launches before its handover, oldest first; one link with no start when the log holds none. */
function agentRuns(log: LineageLog, hop: Hop, began: LineageOrigin | null): Run[] {
  const { agentId, agentName, before, handover } = hop;
  const spawn = log.spawns.find((s) => s.agentId === agentId);
  const launches = [...(spawn ? [spawn] : []), ...log.resumes.filter((r) => r.agentId === agentId)];
  const exits = log.exits.filter((e) => e.agentId === agentId);
  const runs = launches.map((launch, i): Run => {
    const next = launches[i + 1];
    const exit = newest(exits, (e) => e.eventId > launch.eventId && e.eventId < (next?.eventId ?? Infinity));
    const nextStart = next?.at ?? null;
    const sessionId = launch.sessionId ?? spawn?.sessionId ?? null;
    const link: LineageLink = { agentName, agentId, sessionId, transcriptPath: null, start: launch.at, end: exit?.at ?? nextStart, began: launch === spawn ? began : "resume", compactionCuts: [] };
    return { link, nextStart };
  });
  const inChain = runs.filter((_, i) => launches[i]!.eventId < before);
  if (!inChain.length) inChain.push({ link: { agentName, agentId, sessionId: null, transcriptPath: null, start: null, end: exits.at(-1)?.at ?? null, began, compactionCuts: [] }, nextStart: null });
  const last = inChain.at(-1)!.link;
  if (handover) last.end = handover.handedOffAt ?? last.end ?? handover.successorStart;
  return inChain;
}

/** A resume appends to the same transcript, so each file is read once and its cuts are shared out by time. */
async function placeCuts(ports: LineagePorts, runs: readonly Run[]): Promise<void> {
  const paths = new Set(runs.flatMap((r) => r.link.transcriptPath ?? []));
  for (const path of paths) {
    const sharing = runs.filter((r) => r.link.transcriptPath === path);
    const cuts = [...(await ports.compactions(path))].sort((a, b) => a.byteOffset - b.byteOffset);
    for (const cut of cuts) runAtCut(sharing, cut)?.link.compactionCuts.push(cut.byteOffset);
  }
}

/** The last run started by the cut, or the first when none was: a session can be older than its first row. Undefined when a launch outside the chain made the cut. */
function runAtCut(runs: readonly Run[], { at }: CompactionBoundary): Run | undefined {
  if (at === null) return runs.at(-1);
  const time = Date.parse(at);
  const run = newest(runs, (r) => r.link.start !== null && Date.parse(r.link.start) <= time) ?? runs[0];
  return run?.nextStart && Date.parse(run.nextStart) <= time ? undefined : run;
}
