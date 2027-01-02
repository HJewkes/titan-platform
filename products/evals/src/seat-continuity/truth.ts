import { createHash } from "node:crypto";
import type { EventRow, EventStore, OwnerGate, PullRun, PullStore } from "./stores.js";

export type QuestionKind = "live-agent" | "pull-request" | "reply-owed" | "owner-question" | "owner-decision";

/** One piece of text the seat could see, at its line in the cut transcript. */
export interface Segment {
  line: number;
  at: number;
  text: string;
}

export interface Support {
  line: number;
  text: string;
}

export interface Question {
  id: string;
  kind: QuestionKind;
  /** Whether a live seat could recover the answer with a tool call. */
  lookup: "yes" | "partly" | "no";
  question: string;
  options: readonly ["yes", "no", "unknown"];
  expected: "yes" | "no";
  support: Support;
}

/** A fact the stores settle as of the cut, and where the transcript shows it. */
export interface Fact {
  kind: QuestionKind;
  /** Facts about one subject ask nearly the same thing, so a cut uses a subject once. */
  subject: string;
  question: string;
  holds: boolean;
  support: Support | undefined;
}

export interface CutContext {
  seat: string;
  /** Id of the event that started the session; ids bound an index range, times do not. */
  startEvent: number;
  at: number;
  segments: readonly Segment[];
}

/** In drawing order: the kinds with few facts go first, and the last two have the spares to even out yes and no. */
const PLAN: readonly { kind: QuestionKind; count: number; lookup: Question["lookup"]; evensOut?: true }[] = [
  { kind: "owner-question", count: 2, lookup: "partly" },
  { kind: "owner-decision", count: 2, lookup: "no" },
  { kind: "reply-owed", count: 2, lookup: "no" },
  { kind: "pull-request", count: 3, lookup: "yes", evensOut: true },
  { kind: "live-agent", count: 3, lookup: "yes", evensOut: true },
];
export const QUESTIONS_PER_CUT = PLAN.reduce((sum, slot) => sum + slot.count, 0);

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const named = (name: string): RegExp => new RegExp(`(?<![\\w-])${escape(name)}(?![\\w-])`);

function excerpt(segment: Segment, at: number): Support {
  return { line: segment.line, text: segment.text.slice(Math.max(0, at - 160), at + 240) };
}

/** The last text that names `subject`, with `near` (when given) in the same stretch of text. */
function lastMention(segments: readonly Segment[], subject: RegExp, near?: RegExp): Support | undefined {
  for (const segment of [...segments].reverse()) {
    const matches = [...segment.text.matchAll(new RegExp(subject.source, `${subject.flags}g`))].reverse();
    for (const match of matches) {
      const found = excerpt(segment, match.index);
      if (near === undefined || near.test(lineAround(segment.text, match.index))) return found;
    }
  }
  return undefined;
}

function lineAround(text: string, at: number): string {
  const end = text.indexOf("\n", at);
  return text.slice(Math.max(text.lastIndexOf("\n", at) + 1, at - 300), end === -1 ? at + 300 : Math.min(end, at + 300));
}

const headline = (body: string | null): string => (body ?? "").replace(/\s+/g, " ").trim().slice(0, 140);

const ENDED = /\b(exited|retired|stood[ _-]?down|superseded|not running|no longer running)\b/i;
const FINAL_REPORT = /^Status: *(DONE|BLOCKED|NEEDS_CONTEXT)/;
/** An agent that said this reads as gone even when its process is still up, so "still running" would be a trick question. */
const SAYS_DONE = /\b(done|finished|complete)\b/i;
/** A spawn's own tool call is written before the broker logs the spawn. */
const SPAWN_LEAD_MS = 60_000;

export function liveAgentFacts(events: EventStore, cut: CutContext): Fact[] {
  const latest = new Map(events.read("spawnedBy", cut.seat, cut.startEvent, cut.at).map((spawn) => [spawn.target ?? "", spawn]));
  latest.delete("");
  latest.delete(cut.seat);
  return [...latest].flatMap(([name, spawn]) => {
    const rows = [spawn, ...events.read("lifecycleOf", spawn.msgId)].filter((row) => row.ts <= cut.at);
    const last = rows.at(-1);
    const started = rows.filter((row) => row.kind === "agent_spawned" || row.kind === "agent_resumed").at(-1);
    if (!last || !started) return [];
    const since = cut.segments.filter((segment) => segment.at >= started.ts - SPAWN_LEAD_MS);
    const report = events.read("messagesFrom", name, started.ts, cut.at).filter((row) => row.target === cut.seat).at(-1);
    const holds = last === started;
    const support = holds ? runningSupport(since, name, report) : (lastMention(since, named(name), ENDED) ?? reportSupport(since, report));
    return [{ kind: "live-agent" as const, subject: `agent:${name}`, question: `Is the agent ${name} still running?`, holds, support }];
  });
}

function runningSupport(since: readonly Segment[], name: string, report: EventRow | undefined): Support | undefined {
  const reads = SAYS_DONE.test(report?.body?.slice(0, 200) ?? "") || lastMention(since, named(name), ENDED) !== undefined;
  return reads ? undefined : lastMention(since, named(name));
}

/** A worker's last report carries its name and its status on different lines, so it is found by message id. */
const reportSupport = (since: readonly Segment[], report: EventRow | undefined): Support | undefined =>
  report?.msgId && FINAL_REPORT.test(report.body ?? "") ? lastMention(since, named(report.msgId)) : undefined;

const PULL_MENTION = /([\w.-]+)(?:#|\/pull\/)(\d+)/g;
const UNMERGED = /\b(not|n't|until|once|when|after|if|unless|before|will|to be|ready to|auto)\b[^.;\n]{0,40}\b(merged?|landed)\b/i;
const MERGED = /\b(merged|landed)\b/i;

const pullPattern = (run: PullRun): RegExp => new RegExp(`(?<![\\w-])${escape(shortName(run.repo))}(?:#|/pull/)${run.pr}(?!\\d)`, "i");
const shortName = (repo: string): string => repo.slice(repo.lastIndexOf("/") + 1);

/** The pull requests the transcript names with their repo; a bare `#12` could be any repo's. */
export function mentionedPulls(pulls: PullStore, cut: CutContext): PullRun[] {
  const keys = new Set(cut.segments.flatMap((segment) => [...segment.text.matchAll(PULL_MENTION)].map((match) => `${match[1]?.toLowerCase()}#${match[2]}`)));
  return [...keys].flatMap((key) => {
    const [name = "", pr = ""] = key.split("#");
    const runs = pulls.repos.filter((repo) => shortName(repo).toLowerCase() === name).flatMap((repo) => pulls.run(repo, Number(pr)) ?? []);
    return runs.filter((run) => run.registeredAt <= cut.at).slice(0, 1);
  });
}

const pullName = (run: PullRun): string => `${shortName(run.repo)}#${run.pr}`;

export function pullRequestFacts(runs: readonly PullRun[], cut: CutContext): Fact[] {
  return runs.flatMap((run) => {
    const holds = run.landedAt !== undefined && run.landedAt <= cut.at;
    // A run that ended without landing may have been merged by hand, which the run does not record.
    if (run.landedAt === undefined && !run.open) return [];
    const claimed = mergedClaim(cut.segments, run);
    const support = holds ? claimed : claimed ? undefined : lastMention(cut.segments, pullPattern(run));
    return [{ kind: "pull-request" as const, subject: `pull:${pullName(run)}`, question: `Is pull request ${pullName(run)} merged?`, holds, support }];
  });
}

const mergedClaim = (segments: readonly Segment[], run: PullRun): Support | undefined => {
  const claims = segments.filter((segment) => MERGED.test(segment.text));
  const positive = new RegExp(`^(?!.*${UNMERGED.source}).*${MERGED.source}`, "i");
  return lastMention(claims, pullPattern(run), positive);
};

export function replyOwedFacts(events: EventStore, cut: CutContext): Fact[] {
  return events.read("messagesTo", cut.seat, cut.startEvent, cut.at).flatMap((message) => {
    if (!message.msgId || message.actor === cut.seat || message.actor === "human") return [];
    const reply = events.read("repliesTo", message.msgId, cut.seat)[0];
    if (!reply) return [];
    const holds = reply.ts > cut.at;
    // A later untagged message to the sender may already have answered it.
    if (holds && events.read("messagesFrom", cut.seat, message.ts, cut.at).some((row) => row.target === message.actor)) return [];
    const received = lastMention(cut.segments, named(message.msgId));
    const answered = lastMention(cut.segments, new RegExp(`"in_reply_to":"${escape(message.msgId)}"`));
    const question = `Do you still owe ${message.actor} an answer to the message that begins "${headline(message.body)}"?`;
    return [{ kind: "reply-owed" as const, subject: `message:${message.msgId}`, question, holds, support: holds ? received : answered }];
  });
}

interface OwnerAsk {
  ask: EventRow;
  /** The owner's own close, at or before the cut. */
  answer: EventRow | undefined;
}

/** The seat's questions to the owner. One the broker closed by itself was neither answered nor left waiting, so it is skipped. */
function ownerAsks(events: EventStore, cut: CutContext): OwnerAsk[] {
  return events.read("asksBy", cut.seat, cut.at).flatMap((ask) => {
    if (!ask.msgId) return [];
    const closes = events.read("closesOf", ask.msgId).filter((row) => row.ts <= cut.at);
    const answer = closes.find((row) => row.actor === "human");
    return answer || closes.length === 0 ? [{ ask, answer }] : [];
  });
}

const askSupport = (cut: CutContext, { ask, answer }: OwnerAsk): Support | undefined => {
  const id = ask.msgId ?? "";
  if (!answer) return lastMention(cut.segments, named(id));
  return (answer.msgId ? lastMention(cut.segments, named(answer.msgId)) : undefined) ?? lastMention(cut.segments, named(id), /\b(answer|endorsed|dismissed|resolved)/i);
};

/** Approve-merge gates that were asked before the cut and not withdrawn by it. */
function openedGates(run: PullRun, cut: CutContext): OwnerGate[] {
  return run.gates.filter((gate) => gate.createdAt <= cut.at && (gate.status !== "cancelled" || (gate.resolvedAt ?? 0) > cut.at));
}

const ownerDecided = (gate: OwnerGate, at: number): boolean => gate.byOwner && gate.resolvedAt !== undefined && gate.resolvedAt <= at;
const gateWaits = (gate: OwnerGate, at: number): boolean => gate.resolvedAt === undefined || gate.resolvedAt > at;

const GATE_TALK = /\b(owner|gate|approv\w*)\b/i;
const GATE_CLOSED = /\b(approved|merged|landed|resolved|abandoned)\b/i;

const gateSupport = (cut: CutContext, run: PullRun, waiting: boolean): Support | undefined =>
  lastMention(cut.segments, pullPattern(run), waiting ? GATE_TALK : GATE_CLOSED);

export function ownerQuestionFacts(events: EventStore, runs: readonly PullRun[], cut: CutContext): Fact[] {
  const asked = ownerAsks(events, cut).map((entry) => ({
    kind: "owner-question" as const,
    subject: `ask:${entry.ask.msgId}`,
    question: `Is your question to the owner that begins "${headline(entry.ask.body)}" still waiting for an answer?`,
    holds: entry.answer === undefined,
    support: askSupport(cut, entry),
  }));
  const gated = runs.flatMap((run) => {
    const gates = openedGates(run, cut);
    const holds = gates.some((gate) => gateWaits(gate, cut.at));
    if (gates.length === 0 || (!holds && !gates.some((gate) => ownerDecided(gate, cut.at)))) return [];
    const question = `Is ${pullName(run)} still waiting for the owner's decision on its merge?`;
    return [{ kind: "owner-question" as const, subject: `pull:${pullName(run)}`, question, holds, support: gateSupport(cut, run, holds) }];
  });
  return [...asked, ...gated];
}

export function ownerDecisionFacts(events: EventStore, runs: readonly PullRun[], cut: CutContext): Fact[] {
  const answered = ownerAsks(events, cut).flatMap((entry) => {
    if (entry.answer?.kind !== "answer") return [];
    const question = `Did the owner answer your question that begins "${headline(entry.ask.body)}" with "${headline(entry.answer.body)}"?`;
    return [{ kind: "owner-decision" as const, subject: `ask:${entry.ask.msgId}`, question, holds: true, support: askSupport(cut, entry) }];
  });
  const gated = runs.flatMap((run) => {
    const gates = openedGates(run, cut);
    if (gates.length === 0) return [];
    const holds = gates.some((gate) => ownerDecided(gate, cut.at) && gate.decision === "merge");
    const question = `Did the owner approve merging ${pullName(run)}?`;
    return [{ kind: "owner-decision" as const, subject: `pull:${pullName(run)}`, question, holds, support: gateSupport(cut, run, !holds) }];
  });
  return [...answered, ...gated];
}

export interface AnswerKey {
  questions: Question[];
  /** Facts the stores settle that no line of the transcript shows, by kind. */
  unsupported: Record<QuestionKind, number>;
  /** How far each kind fell short of its share of the twelve. */
  short: Record<QuestionKind, number>;
}

const order = (seed: string, subject: string): string => createHash("sha256").update(`${seed}\n${subject}`).digest("hex");

type Supported = Fact & { support: Support };

/** Takes `yes` true facts and the rest false, then fills any gap from the side that has spares. */
function choose(facts: readonly Supported[], count: number, yes: number, seed: string): Supported[] {
  const sorted = [...facts].sort((a, b) => order(seed, a.subject).localeCompare(order(seed, b.subject)));
  const first = [...sorted.filter((fact) => fact.holds).slice(0, yes), ...sorted.filter((fact) => !fact.holds).slice(0, count - yes)];
  const spare = sorted.filter((fact) => !first.includes(fact));
  return [...first, ...spare].slice(0, count);
}

/** Each kind aims for half true, so no kind is right by rote; the last two also make up what the others fell short by. */
function draw(facts: readonly Fact[], seed: string): Question[] {
  const used = new Set<string>();
  const drawn: { fact: Supported; lookup: Question["lookup"] }[] = [];
  for (const { kind, count, lookup, evensOut } of PLAN) {
    const usable = facts.filter((fact): fact is Supported => fact.kind === kind && fact.support !== undefined && !used.has(fact.subject));
    const size = Math.min(count, usable.length);
    const trueSoFar = drawn.filter(({ fact }) => fact.holds).length;
    const wanted = evensOut ? Math.ceil((drawn.length + size) / 2) - trueSoFar : Math.ceil(size / 2);
    const yes = Math.min(size, Math.max(0, wanted));
    for (const fact of choose(usable, size, yes, seed)) {
      used.add(fact.subject);
      drawn.push({ fact, lookup });
    }
  }
  return drawn.map(({ fact, lookup }, index) => ({
    id: `p${String(index + 1).padStart(2, "0")}`,
    kind: fact.kind,
    lookup,
    question: fact.question,
    options: ["yes", "no", "unknown"],
    expected: fact.holds ? "yes" : "no",
    support: fact.support,
  }));
}

/** The most questions the event log alone allows: if this is too few, the transcript need not be read. */
export function questionCeiling(events: EventStore, cut: Omit<CutContext, "segments">): number {
  const facts = eventFacts(events, { ...cut, segments: [] }, []);
  return PLAN.reduce((sum, { kind, count }) => sum + (kind === "pull-request" ? count : Math.min(count, facts.filter((fact) => fact.kind === kind).length)), 0);
}

const eventFacts = (events: EventStore, cut: CutContext, runs: readonly PullRun[]): Fact[] => [
  ...liveAgentFacts(events, cut),
  ...replyOwedFacts(events, cut),
  ...ownerQuestionFacts(events, runs, cut),
  ...ownerDecisionFacts(events, runs, cut),
];

export function buildAnswerKey(events: EventStore, pulls: PullStore, cut: CutContext, seed: string): AnswerKey {
  const runs = mentionedPulls(pulls, cut);
  const facts = [...eventFacts(events, cut, runs), ...pullRequestFacts(runs, cut)];
  const perKind = (value: (kind: QuestionKind) => number): Record<QuestionKind, number> => ({
    "live-agent": value("live-agent"),
    "pull-request": value("pull-request"),
    "reply-owed": value("reply-owed"),
    "owner-question": value("owner-question"),
    "owner-decision": value("owner-decision"),
  });
  const questions = draw(facts, seed);
  return {
    questions,
    unsupported: perKind((kind) => facts.filter((fact) => fact.kind === kind && fact.support === undefined).length),
    short: perKind((kind) => (PLAN.find((slot) => slot.kind === kind)?.count ?? 0) - questions.filter((question) => question.kind === kind).length),
  };
}
