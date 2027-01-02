/** A pointer to one transcript line or one event-log row. */
type RecallCitation = {
    kind: "transcript";
    session8: string;
    line: number;
} | {
    kind: "event";
    eventId: number;
};
/** The citation as `t:<session8>:L<line>` or `e:<event id>`. Throws on one that `parseCitation` would refuse. */
declare function formatCitation(citation: RecallCitation): string;
/** Null unless the whole text is one citation. */
declare function parseCitation(text: string): RecallCitation | null;

/** An agent's start. `eventId` orders rows of every kind, so it must come from one log. */
interface SpawnRow {
    eventId: number;
    at: string;
    agentId: string;
    agentName: string;
    sessionId: string | null;
    /** The agent id this one replaced under the same name; null when it is no teleport successor. */
    teleportFrom: string | null;
    /** The agent name whose work this one was spawned to take over. */
    predecessor: string | null;
}
/** A relaunch of an agent that keeps its id. */
interface ResumeRow {
    eventId: number;
    at: string;
    agentId: string;
    /** Null when the row does not name one; the agent's spawn session is used. */
    sessionId: string | null;
}
/** A seat handed from one agent to the next. `readHandoffs` rows fit as they are. */
interface HandoffRow {
    eventId: number;
    at: string;
    seat: string;
    predecessorId: string;
    successorId: string | null;
    /** False for a teleport that was aborted or is still in progress; its successor is not linked and does not hold the seat. */
    committed: boolean;
}
interface ExitRow {
    eventId: number;
    at: string;
    agentId: string;
}
/** Where a transcript's context was replaced by a summary: the offset of the boundary line. */
interface CompactionBoundary {
    byteOffset: number;
    /** Null when the line carries no time; the newest link on the transcript then takes the cut. */
    at: string | null;
}
/** Everything the lineage is read from. The host opens the event log and the transcripts; this package opens neither. */
interface LineagePorts {
    spawns(): readonly SpawnRow[];
    resumes(): readonly ResumeRow[];
    handoffs(): readonly HandoffRow[];
    exits(): readonly ExitRow[];
    /** Null when the transcript file is gone. */
    transcriptPath(sessionId: string, agentId: string): string | null | Promise<string | null>;
    compactions(transcriptPath: string): readonly CompactionBoundary[] | Promise<readonly CompactionBoundary[]>;
}

type LineageOrigin = "spawn" | "resume" | "teleport" | "successor";
/** One stretch of one agent's life, from a launch to the exit, handover or relaunch that ended it. */
interface LineageLink {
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
type LineageSubject = {
    agentId: string;
} | {
    agentName: string;
} | {
    sessionId: string;
};
/** The subject's links and those of every agent before it, oldest first; empty when the log does not know the subject. */
declare function resolveLineage(ports: LineagePorts, subject: LineageSubject): Promise<LineageLink[]>;

/** One row of agent-chat's `events` table, with `meta` parsed. */
interface EventRow {
    eventId: number;
    at: string;
    kind: string;
    actor: string;
    target: string | null;
    msgId: string | null;
    ref: string | null;
    body: string | null;
    meta: Readonly<Record<string, unknown>>;
}
type PullRequestState = "open" | "merged" | "closed";
/** A pull request entering a state, or moving its head, at a time. */
interface PullRequestStateRow {
    /** `<owner>/<repo>#<number>`; case does not matter. */
    pr: string;
    at: string;
    state: PullRequestState;
    head: string | null;
}
/** What the snapshot is read from. The host may return rows from after the cut; they are ignored. */
interface SnapshotPorts {
    /** Every row whose actor or target is one of `names`. */
    eventsNaming(names: readonly string[]): readonly EventRow[] | Promise<readonly EventRow[]>;
    /** Every row whose `ref` is one of `refs`. */
    eventsAbout(refs: readonly string[]): readonly EventRow[] | Promise<readonly EventRow[]>;
    /** State changes of the named pull requests, each at the time it happened. */
    pullRequestStates(prs: readonly string[]): readonly PullRequestStateRow[] | Promise<readonly PullRequestStateRow[]>;
    /** Every line of the file, blank ones included, without its newline. */
    transcriptLines(transcriptPath: string): Iterable<string> | AsyncIterable<string>;
}
/** The moment the context was replaced; what happened at `at` itself is still before it. */
interface SnapshotCut {
    at: string;
    /** The last event row before the cut, when the host knows it. */
    eventId?: number;
    /** The size in bytes of the subject's transcript at the cut, when the host knows it. */
    byteOffset?: number;
}
/** `at` is when the item last changed, which is what a renderer drops the oldest by. */
interface SnapshotItem {
    at: string;
    citation: RecallCitation;
}
interface SnapshotAgent extends SnapshotItem {
    name: string;
    agentId: string;
    state: "spawning" | "live" | "detached" | "exited" | "retired";
    report: (SnapshotItem & {
        firstLine: string;
    }) | null;
}
interface SnapshotPullRequest extends SnapshotItem {
    pr: string;
    opened: boolean;
    state: PullRequestState;
    /** False when no state row reached the host by the cut; `state` is then `open` by assumption. */
    stateRecorded: boolean;
    head: string | null;
}
interface SnapshotMessage extends SnapshotItem {
    from: string;
    /** Null for a message typed straight into the session. */
    msgId: string | null;
    text: string;
}
interface SnapshotQuestion extends SnapshotItem {
    msgId: string;
    text: string;
}
interface SnapshotAnsweredQuestion extends SnapshotQuestion {
    answer: SnapshotItem & {
        by: string;
        text: string;
    };
}
interface SnapshotDecision extends SnapshotItem {
    basis: "owner" | "decider" | "endorsed";
    by: string;
    text: string;
    /** The message it answers, when the log holds it. */
    question: string | null;
}
interface SnapshotClaim extends SnapshotItem {
    /** Null for the worktree the session runs in. */
    worktreePath: string | null;
    /** Empty for a claim on the whole worktree. */
    patterns: string[];
}
interface SnapshotTouch extends SnapshotItem {
    id: string;
}
interface SnapshotCursor extends SnapshotItem {
    /** The newest inbox message a read receipt names. */
    msgId: string;
    /** Inbox messages that arrived after it, which no receipt names. */
    later: number;
}
/** Each section is oldest first. */
interface SnapshotSections {
    agents: SnapshotAgent[];
    pullRequests: SnapshotPullRequest[];
    owed: SnapshotMessage[];
    openQuestions: SnapshotQuestion[];
    answeredQuestions: SnapshotAnsweredQuestion[];
    decisions: SnapshotDecision[];
    ownerMessages: SnapshotMessage[];
    claims: SnapshotClaim[];
    tasks: SnapshotTouch[];
    branches: SnapshotTouch[];
    inboxCursor: SnapshotCursor[];
}
interface StateSnapshot {
    agentName: string;
    cutAt: string;
    sections: SnapshotSections;
}

/**
 * What the last link of `lineage` must not lose at `cut`, from event rows and its transcript. Events cover the whole
 * lineage; the transcript is read for the current generation only, back through its resumes. Throws when no link had
 * started by the cut.
 */
declare function buildSnapshot(ports: SnapshotPorts, lineage: readonly LineageLink[], cut: SnapshotCut): Promise<StateSnapshot>;

/**
 * The snapshot as text of at most `maxChars` characters, each line ending in its citation. Over the limit, the longest
 * section gives up its oldest item first, so a long section cannot push out a short one. Throws when `maxChars` cannot
 * hold the section headers.
 */
declare function renderSnapshot(snapshot: StateSnapshot, { maxChars }?: {
    maxChars?: number;
}): string;

export { type CompactionBoundary, type EventRow, type ExitRow, type HandoffRow, type LineageLink, type LineageOrigin, type LineagePorts, type LineageSubject, type PullRequestStateRow, type RecallCitation, type ResumeRow, type SnapshotCut, type SnapshotPorts, type SnapshotSections, type SpawnRow, type StateSnapshot, buildSnapshot, formatCitation, parseCitation, renderSnapshot, resolveLineage };
