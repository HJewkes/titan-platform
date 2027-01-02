import { TASK_ID } from "@titan-design/session-read";
import { parseReport } from "../report-contract.js";
import type { LineageLink } from "./lineage.js";
import { pullRequestIn, readSession, type PullRequestMention, type SessionFacts } from "./snapshot-transcript.js";
import type {
  EventRow, SnapshotAgent, SnapshotAnsweredQuestion, SnapshotCursor, SnapshotCut, SnapshotDecision, SnapshotItem, SnapshotMessage,
  SnapshotPorts, SnapshotPullRequest, SnapshotQuestion, SnapshotSections, SnapshotTouch, StateSnapshot,
} from "./snapshot-types.js";

interface SnapshotLog {
  rows: EventRow[];
  sent: EventRow[];
  received: EventRow[];
  /** Whether the lineage held `name` at that time; a seat name can have had other holders. */
  mine(name: string | null, at: string): boolean;
  about(refs: readonly string[]): Promise<EventRow[]>;
}

const INBOX_KINDS = new Set(["message", "broadcast", "answer", "decided"]);
const ANSWER_KINDS = new Set(["answer", "decided"]);
/** agent-chat files what a session tells or asks the owner as a notice or a question, even when it was sent as a message. */
const SENT_KINDS = new Set(["message", "notice", "question"]);

/**
 * What the last link of `lineage` must not lose at `cut`, from event rows and its transcript. Events cover the whole
 * lineage; the transcript is read for the current generation only, back through its resumes. Throws when no link had
 * started by the cut.
 */
export async function buildSnapshot(ports: SnapshotPorts, lineage: readonly LineageLink[], cut: SnapshotCut): Promise<StateSnapshot> {
  if (Number.isNaN(Date.parse(cut.at))) throw new RangeError(`not a time: ${cut.at}`);
  const links = lineage.filter((link) => link.start === null || time(link.start) <= time(cut.at));
  const current = links.at(-1);
  if (!current) throw new RangeError(`no session in the lineage had started by ${cut.at}`);
  const log = await readLog(ports, links, cut);
  const generation = generationOf(links);
  const session = await readSession(ports, generation, briefsOf(log, links), cut);
  const agents = await agentsOf(log);
  const sections: SnapshotSections = {
    agents,
    pullRequests: await pullRequestsOf(ports, log, session, cut),
    owed: owedOf(log, new Set(agents.map((a) => a.name))),
    ...(await questionsOf(log)),
    decisions: decisionsOf(log),
    ownerMessages: [...session.ownerMessages, ...generationMail(log, generation[0]?.start ?? null)].sort(byTime),
    claims: [...session.claims.values()].filter((c) => current.start === null || time(c.at) >= time(current.start)).sort(byTime),
    ...touchedOf(log, links, session),
    inboxCursor: cursorOf(log),
  };
  return { agentName: current.agentName, cutAt: cut.at, sections };
}

const time = (at: string): number => Date.parse(at);
const byTime = (a: { at: string }, b: { at: string }): number => time(a.at) - time(b.at);
const newest = <T>(oldestFirst: readonly T[], matches: (row: T) => boolean): T | undefined => oldestFirst.filter(matches).at(-1);
const cite = (row: EventRow): SnapshotItem => ({ at: row.at, citation: { kind: "event", eventId: row.eventId } });
const bodyOf = (row: EventRow): string => row.body ?? "";
const metaText = (row: EventRow, key: string): string | null => (typeof row.meta[key] === "string" ? row.meta[key] : null);

function groupBy<T, K>(rows: readonly T[], keyOf: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group) group.push(row);
    else groups.set(keyOf(row), [row]);
  }
  return groups;
}

async function readLog(ports: SnapshotPorts, links: readonly LineageLink[], cut: SnapshotCut): Promise<SnapshotLog> {
  const beforeCut = (rows: readonly EventRow[]) =>
    rows.filter((r) => time(r.at) <= time(cut.at) && r.eventId <= (cut.eventId ?? Infinity)).sort((a, b) => a.eventId - b.eventId);
  const mine = nameHolder(links);
  const rows = beforeCut(await ports.eventsNaming([...new Set(links.map((l) => l.agentName))]));
  return {
    rows,
    mine,
    sent: rows.filter((r) => SENT_KINDS.has(r.kind) && mine(r.actor, r.at)),
    received: rows.filter((r) => INBOX_KINDS.has(r.kind) && mine(r.target, r.at)),
    about: async (refs) => (refs.length ? beforeCut(await ports.eventsAbout(refs)) : []),
  };
}

/** A name is the lineage's from its first link until a link with another name takes over. */
function nameHolder(links: readonly LineageLink[]): SnapshotLog["mine"] {
  const spans: { name: string; from: number; to: number }[] = [];
  for (const { agentName, start } of links) {
    const last = spans.at(-1);
    if (last?.name === agentName) continue;
    const from = start === null ? -Infinity : time(start);
    if (last && start !== null) last.to = from;
    spans.push({ name: agentName, from, to: Infinity });
  }
  return (name, at) => spans.some((s) => s.name === name && s.from <= time(at) && time(at) < s.to);
}

async function agentsOf(log: SnapshotLog): Promise<SnapshotAgent[]> {
  const spawns = log.rows.filter((r) => r.kind === "agent_spawned" && r.msgId && r.target && log.mine(r.actor, r.at) && !log.mine(r.target, r.at));
  const lives = groupBy(await log.about(spawns.map((s) => s.msgId!)), (r) => r.ref);
  const namesakes = groupBy(spawns, (s) => s.target);
  const mail = groupBy(log.received.filter((m) => m.kind === "message"), (m) => m.actor);
  return spawns
    .map((spawn): SnapshotAgent => {
      const replaced = namesakes.get(spawn.target)!.find((s) => s.eventId > spawn.eventId)?.eventId ?? Infinity;
      const last = newest(mail.get(spawn.target!) ?? [], (m) => m.eventId > spawn.eventId && m.eventId < replaced);
      const report = last ? { ...cite(last), firstLine: parseReport(bodyOf(last)).firstLine } : null;
      const { state, at } = lifeOf(spawn, lives.get(spawn.msgId) ?? []);
      return { ...cite(spawn), at: report && time(report.at) > time(at) ? report.at : at, name: spawn.target!, agentId: spawn.msgId!, state, report };
    })
    .sort(byTime);
}

/** agent-chat's own fold: retired is final, and a socket closing after the exit does not reopen the agent. */
function lifeOf(spawn: EventRow, rows: readonly EventRow[]): Pick<SnapshotAgent, "state" | "at"> {
  const states: Record<string, SnapshotAgent["state"]> = {
    agent_attached: "live", agent_detached: "detached", agent_resumed: "spawning", agent_exited: "exited", agent_retired: "retired",
  };
  let life: Pick<SnapshotAgent, "state" | "at"> = { state: "spawning", at: spawn.at };
  for (const row of rows) {
    const state = states[row.kind];
    if (!state || life.state === "retired" || (state === "detached" && life.state === "exited")) continue;
    life = { state, at: row.at };
  }
  return life;
}

async function pullRequestsOf(ports: SnapshotPorts, log: SnapshotLog, session: SessionFacts, cut: SnapshotCut): Promise<SnapshotPullRequest[]> {
  const mentions = groupBy([...log.sent, ...log.received].flatMap(reportedPullRequest(log)).concat(session.opened).sort(byTime), (m) => m.pr.toLowerCase());
  if (!mentions.size) return [];
  const rows = (await ports.pullRequestStates([...mentions.keys()])).filter((r) => time(r.at) <= time(cut.at)).sort(byTime);
  const statesOf = groupBy(rows, (r) => r.pr.toLowerCase());
  return [...mentions]
    .map(([key, told]): SnapshotPullRequest => {
      const last = told.at(-1)!;
      const states = statesOf.get(key) ?? [];
      const now = states.at(-1);
      const head = newest([...told, ...states].sort(byTime), (m) => m.head !== null)?.head ?? null;
      const at = now && time(now.at) > time(last.at) ? now.at : last.at;
      return { pr: last.pr, at, citation: last.citation, opened: told.some((m) => m.opened), state: now?.state ?? "open", stateRecorded: now !== undefined, head };
    })
    .sort(byTime);
}

/** The `PR:` line of a report; a number with no repository names no pull request. */
const reportedPullRequest = (log: SnapshotLog) => (row: EventRow): PullRequestMention[] => {
  const report = parseReport(bodyOf(row));
  const pr = pullRequestIn(report.pr ?? "");
  return pr ? [{ ...cite(row), pr, opened: log.mine(row.actor, row.at), head: report.head ?? null }] : [];
};

/**
 * Any later message from the lineage to the asker settles what the asker sent before it, since many answers carry no
 * reply reference. A spawned agent's clean final report asks for nothing and is already in the agents section.
 */
function owedOf(log: SnapshotLog, spawned: ReadonlySet<string>): SnapshotMessage[] {
  const lastSentTo = new Map(log.sent.map((r) => [r.target, r.eventId]));
  const asks = log.received.filter((r) => r.kind === "message" && !isAutomated(r));
  const takenBack = new Set([...groupBy(asks, (r) => r.actor).values()].flatMap(takenBackIn));
  const closes = (r: EventRow) => spawned.has(r.actor) && parseReport(bodyOf(r)).status === "DONE";
  return asks.filter((r) => !closes(r) && !takenBack.has(r) && (lastSentTo.get(r.actor) ?? 0) < r.eventId).map(toMessage);
}

/** A line that opens by taking something back; reports also use these verbs about code, so the verb alone proves nothing. */
const TAKES_BACK = /^[ \t*-]*(?:please\s+)?(?:(?:i|this)\s+)?(?:withdr[ae]w[ns]?|withdrawing|supersed(?:es?|ing)|retract(?:s|ing)?|disregard|ignore|never\s?mind|scratch that)\b.*$/gim;
/** Wording that means the asker's own message when the line gives no message id. */
const OWN_MESSAGE = /\b(?:my|the above)\b|^[ \t*-]*(?:never\s?mind|scratch that)\b/i;
const MESSAGE_ID = /\b[0-9a-f]{8}(?:-[0-9a-f-]+)?\b/gi;

/**
 * The messages of one asker that a later one of theirs withdraws or supersedes: those whose ids the line gives, else
 * the one it replies to, else the one just before it. The later message itself stays owed, as it may ask anew.
 */
function takenBackIn(asks: readonly EventRow[]): EventRow[] {
  return asks.flatMap((row, i) =>
    (bodyOf(row).match(TAKES_BACK) ?? []).flatMap((line) => {
      const earlier = asks.slice(0, i);
      const ids = line.toLowerCase().match(MESSAGE_ID) ?? [];
      const named = earlier.filter((r) => ids.some((id) => r.msgId?.toLowerCase().startsWith(id)));
      if (named.length || ids.length || !OWN_MESSAGE.test(line)) return named;
      return earlier.find((r) => r.msgId !== null && r.msgId === row.ref) ?? earlier.at(-1) ?? [];
    }),
  );
}

/** The broker's own notices, and automation that writes as the human under a `source` of its own. */
const isAutomated = (row: EventRow): boolean => row.actor === "agent-chat" || (row.actor === "human" && (metaText(row, "source") ?? "console") !== "console");
const toMessage = (row: EventRow): SnapshotMessage => ({ ...cite(row), from: row.actor, msgId: row.msgId, text: bodyOf(row) });

/** A question closed without an answer, such as a dismissed one, is in neither list. */
async function questionsOf(log: SnapshotLog): Promise<Pick<SnapshotSections, "openQuestions" | "answeredQuestions">> {
  const asked = log.rows.filter((r) => r.kind === "question" && r.msgId && log.mine(r.actor, r.at));
  const replies = await log.about(asked.map((q) => q.msgId!));
  const closed = replies.filter((r) => r.kind === "resolution");
  const undone = new Set((await log.about(closed.flatMap((r) => r.msgId ?? []))).filter((r) => r.kind === "reopened").map((r) => r.ref));
  const resolved = new Set(closed.filter((r) => !undone.has(r.msgId)).map((r) => r.ref));
  const openQuestions: SnapshotQuestion[] = [];
  const answeredQuestions: SnapshotAnsweredQuestion[] = [];
  for (const q of asked) {
    const question = { ...cite(q), msgId: q.msgId!, text: bodyOf(q) };
    const answer = newest(replies, (r) => r.ref === q.msgId && ANSWER_KINDS.has(r.kind));
    if (answer) answeredQuestions.push({ ...question, at: answer.at, answer: { ...cite(answer), by: answer.actor, text: bodyOf(answer) } });
    else if (!resolved.has(q.msgId)) openQuestions.push(question);
  }
  return { openQuestions, answeredQuestions: answeredQuestions.sort(byTime) };
}

/** A decider's answer that the owner later overruled is left out: the owner's own stands. */
function decisionsOf(log: SnapshotLog): SnapshotDecision[] {
  const overruled = (r: EventRow) => r.kind === "decided" && log.received.some((a) => a.kind === "answer" && a.ref === r.ref && a.eventId > r.eventId);
  return log.received.flatMap((r) => {
    const endorsed = r.kind === "message" && metaText(r, "provenance") === "human-endorsed";
    if ((!endorsed && !ANSWER_KINDS.has(r.kind)) || overruled(r)) return [];
    const question = log.rows.find((q) => r.ref !== null && q.msgId === r.ref)?.body ?? null;
    return [{ ...cite(r), basis: endorsed ? "endorsed" : r.kind === "answer" ? "owner" : "decider", by: r.actor, text: bodyOf(r), question }];
  });
}

/** What the owner sent over the bus to this generation, such as from the console. */
function generationMail(log: SnapshotLog, start: string | null): SnapshotMessage[] {
  return log.received.filter((r) => r.kind === "message" && r.actor === "human" && !isAutomated(r) && (start === null || time(r.at) >= time(start))).map(toMessage);
}

function touchedOf(log: SnapshotLog, links: readonly LineageLink[], session: SessionFacts): Pick<SnapshotSections, "tasks" | "branches"> {
  const agentIds = new Set(links.map((l) => l.agentId));
  const own = (r: EventRow) => r.kind === "agent_spawned" && agentIds.has(r.msgId);
  const touch = (row: EventRow, id: string | undefined | null): SnapshotTouch[] => (id ? [{ ...cite(row), id }] : []);
  const tasks = log.rows
    .filter((r) => own(r) || (r.kind === "agent_spawned" && log.mine(r.actor, r.at)))
    .flatMap((r) => touch(r, TASK_ID.exec(metaText(r, "task") ?? "")?.[1]));
  const branches = log.rows.filter((r) => own(r) || (r.kind === "isolation_allocated" && agentIds.has(r.ref))).flatMap((r) => touch(r, metaText(r, "branch")));
  return { tasks: lastTouches([...tasks, ...session.tasks]), branches: lastTouches([...branches, ...session.branches]) };
}

function lastTouches(touches: SnapshotTouch[]): SnapshotTouch[] {
  return [...new Map(touches.sort(byTime).map((t) => [t.id, t])).values()].sort(byTime);
}

function cursorOf(log: SnapshotLog): SnapshotCursor[] {
  const receipts = log.rows.filter((r) => (r.kind === "inbox_read" || r.kind === "inbox_shown") && log.mine(r.actor, r.at));
  const read = new Set(receipts.flatMap((r) => metaText(r, "msgIds")?.split(",") ?? []));
  const row = newest(log.received, (r) => r.msgId !== null && read.has(r.msgId));
  return row ? [{ ...cite(row), msgId: row.msgId!, later: log.received.filter((r) => r.eventId > row.eventId).length }] : [];
}

/** The last link and the launches it resumed: one agent's working memory, whatever was compacted inside it. */
function generationOf(links: readonly LineageLink[]): LineageLink[] {
  const first = newest(links, (l) => l.began !== "resume");
  return links.slice(first ? links.indexOf(first) : 0);
}

/**
 * What the lineage's agents were launched with. Every spawn row has a body, but that of a session agent-chat adopted is
 * the broker's own description, so only finding the body in a prompt shows that the prompt is a brief.
 */
function briefsOf(log: SnapshotLog, links: readonly LineageLink[]): string[] {
  const agentIds = new Set(links.map((l) => l.agentId));
  return log.rows.filter((r) => r.kind === "agent_spawned" && agentIds.has(r.msgId)).map(bodyOf);
}
