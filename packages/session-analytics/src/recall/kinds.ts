import { commandHeads, decodeClaudeToolLines, TASK_ID } from "@titan-design/session-read";
import { parseReport } from "../report-contract.js";
import { entitiesIn } from "./entities.js";
import { asJson } from "./snapshot-transcript.js";
import type { EventRow } from "./snapshot-types.js";

/**
 * - `decided`: the owner's answers, a decider's answers the owner did not overrule, and endorsed messages
 * - `owed`: messages and questions to the agent that nothing it sent the asker later can have answered
 * - `promised`: what the agent told someone it would do, with no later message to them on the same subject
 * - `asked`: what the owner typed
 * - `reported`: `Status:` reports the agent received
 */
export type RecallKind = "decided" | "owed" | "promised" | "asked" | "reported";

/** `structural` when the log's own fields make it a hit, `phrase` when its wording does. */
export type RecallBasis = "structural" | "phrase";

export interface KindMatch {
  basis: RecallBasis;
  /** The words it was matched by. */
  phrase?: string;
  filed?: boolean;
}

/** An indexed line or message, as far as its kind depends on it. */
export interface KindDocument {
  docId: number;
  generation: number;
  atMs: number | null;
}
export interface LoggedMessage extends KindDocument {
  row: EventRow;
}

/** A lineage's bus messages, oldest first, by which side of them the lineage was on. */
export interface KindLog {
  sent: readonly LoggedMessage[];
  received: readonly LoggedMessage[];
}

type Matches = Map<number, KindMatch>;

const OWNER = "human";
const PULL_REQUEST = /^(?:[^#\s]+\/[^#\s]+)?#\d+$/;
const WHOLE_TASK_ID = new RegExp(`^(?:${TASK_ID.source})$`);
const TASK_ADD_COMMAND = /^(?:active-work|aw) task add$/;
const TASK_ADD_TOOL = /active-work.*__task__?add$/;

const PROMISES = [
  /\bI(?:['’]ll| will| shall)\b(?! (?:not|never)\b)/i,
  /\b(?:I['’]m|I am) (?:going|about) to\b/i,
  /\bI (?:plan|intend|aim) to\b/i,
  /\blet me\b(?! know\b)/i,
  /^(?:next,? I|will (?!(?:it|this|that|the|you|there|we|they)\b)[a-z]+)/i,
];
/** An offer, a question, a wait, an opinion or someone else's words, in a sentence that has the words of a promise. */
const NOT_PROMISES = [
  /\bif you(?:['’]d)? (?:want|wish|prefer|like|agree|need)\b/i,
  /\bI(?:['’]ll| will) (?:wait|hold|assume|admit|leave)\b/i,
  /\b(?:says?|said|told|claims?|whether|unless)\b/i,
  /\?$/,
];
const WITHDRAWALS = [
  /\bnever ?mind\b/i,
  /\b(?:ignore|disregard|scratch|forget) (?:(?:my|the|that) )?(?:last|previous|earlier|above|ask|request|question|message|that)\b/i,
  /\b(?:I )?(?:withdraw|am withdrawing|['’]m withdrawing) (?:my|the|that|this)\b/i,
  /\b(?:this|that) (?:supersedes|replaces)\b|\bsupersedes (?:my|the)\b/i,
  /\bno longer need(?:ed)?\b/i,
];
const POINTS_BACK = /\b(?:last|previous|earlier|above|supersedes|replaces)\b/i;
const ASKS_AGAIN = /\b(?:supersedes|replaces|instead|please)\b|\?/i;

/** The words that state a future action of the writer's own, or null. */
export function promiseIn(text: string): string | null {
  for (const sentence of sentencesOf(text)) {
    const found = firstMatch(PROMISES, sentence);
    if (found !== null && firstMatch(NOT_PROMISES, sentence) === null) return found;
  }
  return null;
}

/** The words that take back something the writer asked before, or null. */
export function withdrawalIn(text: string): string | null {
  return sentencesOf(text).map((sentence) => firstMatch(WITHDRAWALS, sentence)).find((found) => found !== null) ?? null;
}

const firstMatch = (patterns: readonly RegExp[], text: string): string | null => patterns.map((p) => p.exec(text)?.[0] ?? null).find((found) => found !== null) ?? null;

/** The writer's own sentences: code and quoted words are left out. */
function sentencesOf(text: string): string[] {
  const own = text.replace(/```[\s\S]*?(?:```|$)/g, "\n").replace(/^\s*>.*$/gm, "").replace(/`[^`\n]*`|"[^"\n]*"|“[^”\n]*”/g, "…");
  return own.split(/(?<=[.!?:;])\s+|\n+/).map((s) => s.replace(/^\s*(?:[-*+]|\d+\.)?\s+/, "").trim()).filter(Boolean);
}

/** The matches of a kind that the lineage's own messages decide, by document. */
export function messagesOfKind(kind: Exclude<RecallKind, "asked" | "decided">, log: KindLog): Matches {
  if (kind === "promised") return promisedIn(log);
  return structural({ owed: owedIn, reported: reportedIn }[kind](log));
}

const structural = (found: readonly LoggedMessage[]): Matches => new Map(found.map((m) => [m.docId, { basis: "structural" }]));

const reportedIn = ({ received }: KindLog): LoggedMessage[] => received.filter(({ row }) => row.kind === "message" && parseReport(textOf(row)).status !== "unknown");

/** The questions a decider answered, to or from the lineage. */
export const decidedQuestions = ({ sent, received }: KindLog): string[] => [...new Set([...sent, ...received].flatMap(({ row }) => (row.kind === "decided" && row.ref !== null ? [row.ref] : [])))];

/**
 * An agent that is the decider sends its decisions; every other agent receives them. `aboutDecided` holds every row
 * about `decidedQuestions`: an overrule goes to the asker, so the decider's own log does not have it.
 */
export function decisionsIn({ sent, received }: KindLog, aboutDecided: readonly EventRow[]): Matches {
  const answers = received.filter(({ row }) => row.kind === "answer");
  const overruled = ({ row }: LoggedMessage) => aboutDecided.some((a) => a.kind === "answer" && a.ref === row.ref && a.eventId > row.eventId);
  const isDecision = (m: LoggedMessage) => (m.row.kind === "decided" && !overruled(m)) || (m.row.kind === "message" && m.row.meta.provenance === "human-endorsed");
  return structural([...answers, ...sent.filter(isDecision), ...received.filter(isDecision)]);
}

/** A clean final report asks for nothing. Any later message to the asker counts as the reply, since many name no thread. */
function owedIn(log: KindLog): LoggedMessage[] {
  const lastSentTo = new Map(log.sent.map(({ row }) => [row.target, row.eventId]));
  const withdrawn = withdrawnIn(log);
  return log.received.filter(({ row, docId }) => {
    if ((row.kind !== "message" && row.kind !== "question") || isAutomated(row) || withdrawn.has(docId)) return false;
    return parseReport(textOf(row)).status !== "DONE" && (lastSentTo.get(row.actor) ?? 0) < row.eventId;
  });
}

/** What its own asker took back: what the withdrawal names, or else the asker's message before it. */
function withdrawnIn(log: KindLog): Set<number> {
  const ids = messageIds(log);
  const withdrawn = new Set<number>();
  const asks = new Map<string, LoggedMessage[]>();
  for (const message of log.received) {
    const { row, docId } = message;
    const earlier = asks.get(row.actor) ?? [];
    asks.set(row.actor, earlier);
    const phrase = withdrawalIn(textOf(row));
    if (phrase !== null) {
      const named = namedIn(textOf(row), ids);
      const about = row.ref === null ? named : [...named, row.ref];
      const matched = earlier.filter((ask) => shareTopic(about, topicsOf(ask.row, ids)));
      // What it names may be the new ask, when its words point back at the old one.
      const isPrevious = matched.length === 0 && (named.length === 0 || POINTS_BACK.test(phrase));
      for (const ask of isPrevious ? earlier.slice(-1) : matched) withdrawn.add(ask.docId);
      if (!ASKS_AGAIN.test(textOf(row))) withdrawn.add(docId);
    }
    if (!withdrawn.has(docId)) earlier.push(message);
  }
  return withdrawn;
}

function promisedIn(log: KindLog): Matches {
  const ids = messageIds(log);
  const sent = log.sent.map((message) => ({ ...message, topics: topicsOf(message.row, ids) }));
  const found: Matches = new Map();
  for (const { row, docId, topics } of sent) {
    const phrase = row.kind === "message" ? promiseIn(textOf(row)) : null;
    const followedUp = () => sent.some((later) => later.row.eventId > row.eventId && later.row.target === row.target && shareTopic(topics, later.topics));
    if (phrase !== null && !followedUp()) found.set(docId, { basis: "phrase", phrase });
  }
  return found;
}

/**
 * What the owner typed, in a session or on the bus. `filed` is whether the agent messaged the owner or added a task
 * later in the same generation; `taskAdds` are the task adds.
 */
export function asksIn({ sent, received }: KindLog, prompts: readonly KindDocument[], taskAdds: readonly KindDocument[]): Matches {
  const filings = [...repliesToOwner(sent), ...taskAdds];
  const follows = (ask: KindDocument) => (later: KindDocument) => later.generation === ask.generation && (later.atMs ?? 0) > (ask.atMs ?? Infinity);
  return new Map([...prompts, ...received.filter(({ row }) => isOwnerTyped(row))].map((ask) => [ask.docId, { basis: "structural", filed: filings.some(follows(ask)) }]));
}

const repliesToOwner = (sent: readonly LoggedMessage[]): LoggedMessage[] => sent.filter(({ row }) => row.kind === "message" && row.target === OWNER);

/** Whether an assistant line calls a tool that adds a task. */
export function addsTask(raw: string): boolean {
  return [...decodeClaudeToolLines([raw])].some((line) => {
    if (line.kind !== "tool_call") return false;
    const command = asJson(line.input)?.command;
    return TASK_ADD_TOOL.test(line.name) || (line.name === "Bash" && typeof command === "string" && commandHeads(command).some((head) => TASK_ADD_COMMAND.test(head)));
  });
}

const textOf = (row: EventRow): string => row.body ?? "";
/** Automation can write as the owner, under a `source` of its own. */
const isOwnerTyped = (row: EventRow): boolean => row.kind === "message" && row.actor === OWNER && (row.meta.source ?? "console") === "console";
const isAutomated = (row: EventRow): boolean => row.actor === "agent-chat" || (row.kind === "message" && row.actor === OWNER && !isOwnerTyped(row));
const messageIds = ({ sent, received }: KindLog): Set<string> => new Set([...sent, ...received].flatMap(({ row }) => [row.msgId, row.ref]).filter((id) => id !== null));

/** The pull requests, tasks and messages a text names. A number written with its repository is not also a bare one. */
function namedIn(text: string, ids: ReadonlySet<string>): string[] {
  const named = entitiesIn(text).filter((value) => PULL_REQUEST.test(value) || WHOLE_TASK_ID.test(value) || ids.has(value));
  return named.filter((value) => !value.startsWith("#") || !named.some((other) => other !== value && other.endsWith(value)));
}

const topicsOf = (row: EventRow, ids: ReadonlySet<string>): string[] => [...namedIn(textOf(row), ids), ...[row.msgId, row.ref].filter((id) => id !== null)];

/** A bare `#<n>` means that pull request in any repository. */
const isSameTopic = (a: string, b: string): boolean => a === b || (a.startsWith("#") && b.endsWith(a)) || (b.startsWith("#") && a.endsWith(b));
const shareTopic = (some: readonly string[], others: readonly string[]): boolean => some.some((a) => others.some((b) => isSameTopic(a, b)));
