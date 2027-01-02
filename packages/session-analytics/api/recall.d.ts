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

export { type CompactionBoundary, type ExitRow, type HandoffRow, type LineageLink, type LineageOrigin, type LineagePorts, type LineageSubject, type RecallCitation, type ResumeRow, type SpawnRow, formatCitation, parseCitation, resolveLineage };
