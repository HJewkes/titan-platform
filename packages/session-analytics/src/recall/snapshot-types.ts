import type { RecallCitation } from "./citation.js";

/** One row of agent-chat's `events` table, with `meta` parsed. */
export interface EventRow {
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

export type PullRequestState = "open" | "merged" | "closed";

/** A pull request entering a state, or moving its head, at a time. */
export interface PullRequestStateRow {
  /** `<owner>/<repo>#<number>`; case does not matter. */
  pr: string;
  at: string;
  state: PullRequestState;
  head: string | null;
}

/** What the snapshot is read from. The host may return rows from after the cut; they are ignored. */
export interface SnapshotPorts {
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
export interface SnapshotCut {
  at: string;
  /** The last event row before the cut, when the host knows it. */
  eventId?: number;
  /** The size in bytes of the subject's transcript at the cut, when the host knows it. */
  byteOffset?: number;
}

/** `at` is when the item last changed, which is what a renderer drops the oldest by. */
export interface SnapshotItem {
  at: string;
  citation: RecallCitation;
}
export interface SnapshotAgent extends SnapshotItem {
  name: string;
  agentId: string;
  state: "spawning" | "live" | "detached" | "exited" | "retired";
  report: (SnapshotItem & { firstLine: string }) | null;
}
export interface SnapshotPullRequest extends SnapshotItem {
  pr: string;
  opened: boolean;
  state: PullRequestState;
  /** False when no state row reached the host by the cut; `state` is then `open` by assumption. */
  stateRecorded: boolean;
  head: string | null;
}
export interface SnapshotMessage extends SnapshotItem {
  from: string;
  /** Null for a message typed straight into the session. */
  msgId: string | null;
  text: string;
}
export interface SnapshotQuestion extends SnapshotItem {
  msgId: string;
  text: string;
}
export interface SnapshotAnsweredQuestion extends SnapshotQuestion {
  answer: SnapshotItem & { by: string; text: string };
}
export interface SnapshotDecision extends SnapshotItem {
  basis: "owner" | "decider" | "endorsed";
  by: string;
  text: string;
  /** The message it answers, when the log holds it. */
  question: string | null;
}
export interface SnapshotClaim extends SnapshotItem {
  /** Null for the worktree the session runs in. */
  worktreePath: string | null;
  /** Empty for a claim on the whole worktree. */
  patterns: string[];
}
export interface SnapshotTouch extends SnapshotItem {
  id: string;
}
export interface SnapshotCursor extends SnapshotItem {
  /** The newest inbox message a read receipt names. */
  msgId: string;
  /** Inbox messages that arrived after it, which no receipt names. */
  later: number;
}

/** Each section is oldest first. */
export interface SnapshotSections {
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
export interface StateSnapshot {
  agentName: string;
  cutAt: string;
  sections: SnapshotSections;
}
