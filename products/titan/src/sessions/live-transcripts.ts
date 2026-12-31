import { sessionPredecessors } from "@titan-design/session-layout";
import type { LiveClaudeSession, LiveSessionReading } from "@titan-design/session-read/live";
import { namesPredecessor, TranscriptTail } from "./transcript-tail.js";
import { transcriptLines, type TranscriptOwner } from "./transcripts.js";

/** A new process starts a new tail, because the classifier skips what the process before it wrote. */
const tailKey = ({ configDir, sessionId, pid, startedAt }: LiveClaudeSession): string => JSON.stringify([configDir, sessionId, pid, startedAt]);

const sessionKey = ({ configDir, sessionId }: TranscriptOwner): string => JSON.stringify([configDir, sessionId]);

/** The transcripts of every running session, for a caller that asks again and again. */
export class LiveTranscripts {
  #tails = new Map<string, TranscriptTail>();
  /** A closed session writes nothing more, so its transcript is read once. */
  readonly #closed = new Map<string, readonly string[]>();

  /** Reads what each running session has written since the last call, and forgets the ones that ended. */
  async advance(live: readonly LiveClaudeSession[]): Promise<void> {
    this.#tails = new Map(live.map((session) => [tailKey(session), this.#tails.get(tailKey(session)) ?? new TranscriptTail(session)]));
    for (const session of live) await this.#tailOf(session).advance(session);
  }

  read(session: LiveClaudeSession, now: Date): LiveSessionReading {
    return this.#tailOf(session).read(session, now);
  }

  /** Nearest first. Empty also means that the transcript does not name them yet. */
  predecessorsOf(session: LiveClaudeSession, live: readonly LiveClaudeSession[]): string[] {
    return sessionPredecessors(session.sessionId, (sessionId) => {
      const running = live.find((other) => other.sessionId === sessionId && other.configDir === session.configDir);
      return running === undefined ? this.#closedLines({ ...session, sessionId }) : this.#tailOf(running).derivedFrom;
    });
  }

  #tailOf(session: LiveClaudeSession): TranscriptTail {
    const tail = this.#tails.get(tailKey(session));
    if (tail === undefined) throw new Error("a session was read before its transcript was followed");
    return tail;
  }

  #closedLines(owner: TranscriptOwner): readonly string[] | null {
    const known = this.#closed.get(sessionKey(owner));
    if (known !== undefined) return known;
    const lines = transcriptLines(owner)?.filter(namesPredecessor) ?? null;
    if (lines !== null) this.#closed.set(sessionKey(owner), lines);
    return lines;
  }
}
