/** An agent's start. `eventId` orders rows of every kind, so it must come from one log. */
export interface SpawnRow {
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
export interface ResumeRow {
  eventId: number;
  at: string;
  agentId: string;
  /** Null when the row does not name one; the agent's spawn session is used. */
  sessionId: string | null;
}

/** A seat handed from one agent to the next. `readHandoffs` rows fit as they are. */
export interface HandoffRow {
  eventId: number;
  at: string;
  seat: string;
  predecessorId: string;
  successorId: string | null;
  /** False for a teleport that was aborted or is still in progress; its successor is not linked and does not hold the seat. */
  committed: boolean;
}

export interface ExitRow {
  eventId: number;
  at: string;
  agentId: string;
}

/** Where a transcript's context was replaced by a summary: the offset of the boundary line. */
export interface CompactionBoundary {
  byteOffset: number;
  /** Null when the line carries no time; the newest link on the transcript then takes the cut. */
  at: string | null;
}

/** Everything the lineage is read from. The host opens the event log and the transcripts; this package opens neither. */
export interface LineagePorts {
  spawns(): readonly SpawnRow[];
  resumes(): readonly ResumeRow[];
  handoffs(): readonly HandoffRow[];
  exits(): readonly ExitRow[];
  /** Null when the transcript file is gone. */
  transcriptPath(sessionId: string, agentId: string): string | null | Promise<string | null>;
  compactions(transcriptPath: string): readonly CompactionBoundary[] | Promise<readonly CompactionBoundary[]>;
}
