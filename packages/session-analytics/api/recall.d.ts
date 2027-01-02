import { Db, WatermarkTable } from '@titan-design/store-sqlite';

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
    /** False for a teleport that was aborted; those rows are ignored. */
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
/** A name means its newest holder, a session the newest agent that ran it. */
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

/** What one source line says, in the one form it is both indexed and quoted in. */
interface RecallDocument {
    field: "assistant" | "prompt" | "summary" | "message";
    /** Null for the agent whose transcript it is. */
    speaker: string | null;
    text: string;
    /** Names and message ids the source states in a field of its own. */
    names: string[];
    at: string | null;
}

/** A file's state without reading it; a transcript with the same two values is taken as unchanged. */
interface TranscriptStat {
    size: number;
    mtimeMs: number;
}
/** What the index is filled from, and what quotes are read back from. Only `transcriptBytes` and the event reads touch content. */
interface RecallPorts {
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
declare class LineageIndex {
    /** @internal */
    readonly db: Db;
    /** @internal */
    readonly watermarks: WatermarkTable;
    /** @internal */
    ports: RecallPorts | null;
    /** @internal As of the last refresh. `recall_source` leaves out the sessions whose transcript was never seen. */
    lineage: readonly LineageLink[];
    private readonly spans;
    private readonly insertDoc;
    private readonly insertEntity;
    /** @internal */
    constructor(db: Db);
    close(): void;
    /** @internal */
    add({ sourceId, ownerRef, offset, length, line, raw }: Placement, { field, speaker, text, names, at }: RecallDocument & {
        speaker: string;
    }): void;
    /** @internal Forgets what a source said and starts it again from its first byte. */
    restart(key: string): void;
    /** @internal Runs `work` as one write, so a crash or a second process sees all of it or none. */
    write<T>(work: () => T): T;
}
/** Opens the index file, creating it when absent. `:memory:` works for tests. */
declare function openLineageIndex(file: string): LineageIndex;

/**
 * Brings the index up to date with the lineage, reading only what was added since the last refresh. A transcript that
 * shrank or was replaced is indexed again from its start; one that is gone keeps its entries, which then come back
 * pruned. Throws on an empty lineage, which would otherwise empty the index.
 */
declare function refreshLineageIndex(index: LineageIndex, lineage: readonly LineageLink[], ports: RecallPorts): Promise<void>;

/**
 * - `decided`: the owner's answers, a decider's answers the owner did not overrule, and endorsed messages
 * - `owed`: messages and questions to the agent that nothing it sent the asker later can have answered
 * - `promised`: what the agent told someone it would do, with no later message to them on the same subject
 * - `asked`: what the owner typed
 * - `reported`: `Status:` reports the agent received
 */
type RecallKind = "decided" | "owed" | "promised" | "asked" | "reported";
/** `structural` when the log's own fields make it a hit, `phrase` when its wording does. */
type RecallBasis = "structural" | "phrase";

interface RecallRequest {
    /** Free text; the lines that hold most of its rarer words come first. */
    query?: string;
    /** One pull request, task id, agent name, message id, commit sha or file path, matched whole. Alone, newest first. */
    about?: string;
    /** What the agent decided on, owes, promised, was asked or was told. Alone, newest first. */
    kind?: RecallKind;
    /** 1 for the oldest. A resume does not start a new one. */
    generation?: number;
    /** 8 when left out, and never more than 20. */
    limit?: number;
}
interface RecallHit {
    citation: RecallCitation;
    at: string | null;
    /** An agent's name, `human` for the owner, or `compaction` for the summary written at one. */
    speaker: string;
    /** Read back from the source; null when it is pruned or too short for a citation check. */
    quote: string | null;
    /** The source no longer holds the line that was indexed. */
    pruned: boolean;
    /** Set when a `kind` was asked for: whether the log's fields or its wording make this line one. */
    basis?: RecallBasis;
    /** Set for `asked`: whether a message to the owner or a task add followed in the same generation. */
    filed?: boolean;
}
/** The lines of the lineage that best match, each with a citation and a checked quote. Refresh the index first. */
declare function recall(index: LineageIndex, { query, about, kind, generation, limit }: RecallRequest): Promise<RecallHit[]>;
/** The hit's own line with up to `k` indexed lines on each side of it in the same source, oldest first. */
declare function neighbours(index: LineageIndex, { citation }: Pick<RecallHit, "citation">, k?: number): Promise<RecallHit[]>;

export { type CompactionBoundary, type EventRow, type ExitRow, type HandoffRow, LineageIndex, type LineageLink, type LineageOrigin, type LineagePorts, type LineageSubject, type PullRequestStateRow, type RecallBasis, type RecallCitation, type RecallHit, type RecallKind, type RecallPorts, type RecallRequest, type ResumeRow, type SnapshotCut, type SnapshotPorts, type SnapshotSections, type SpawnRow, type StateSnapshot, type TranscriptStat, buildSnapshot, formatCitation, neighbours, openLineageIndex, parseCitation, recall, refreshLineageIndex, renderSnapshot, resolveLineage };
