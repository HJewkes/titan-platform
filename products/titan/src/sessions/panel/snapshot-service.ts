import type { ClosedSession, MarksStore, SessionKey } from "@titan-design/session-layout";
import { UnreadablePidFileError, type LiveClaudeSession } from "@titan-design/session-read/live";
import { forkSession, jumpToSession } from "../actions.js";
import { SessionsRefused } from "../find-session.js";
import { LiveTranscripts } from "../live-transcripts.js";
import { withStore } from "../on-mac.js";
import { repoLabel } from "../repo-label.js";
import { sessionRow } from "../rows.js";
import { observeLive, type SessionsHost } from "../snapshot.js";
import type { PanelClosed, PanelSession, PanelState } from "./contract.js";
import { PaneWatch } from "./pane-watch.js";
import { panelSession } from "./view-model.js";

const REUSE_MS = 1_000;

const isSame = (target: SessionKey) => (session: SessionKey): boolean =>
  session.sessionId === target.sessionId && session.configDir === target.configDir;

function closedSession({ configDir, sessionId, name, cwd, closedAt }: ClosedSession, store: MarksStore): PanelClosed {
  return { configDir, sessionId, name, cwd, repo: repoLabel(cwd), marks: store.get({ configDir, sessionId }), closedAt: closedAt.getTime() };
}

/** Goes to the page, so it names no file and quotes no error. */
const problemOf = (error: unknown): string =>
  error instanceof UnreadablePidFileError
    ? "A session file could not be read, so this list may be out of date."
    : "The sessions could not be read, so this list may be out of date.";

/**
 * What the panel shows, read when a caller asks and never on a timer. Reads and actions run one at a
 * time, so a caller that asks after an action sees its result.
 */
export class SnapshotService {
  readonly #host: SessionsHost;
  readonly #onError: (error: unknown) => void;
  readonly #panes: PaneWatch;
  readonly #transcripts = new LiveTranscripts();
  #queue: Promise<unknown> = Promise.resolve();
  #pending: Promise<PanelState> | null = null;
  #answer: { state: PanelState; at: number } | null = null;
  #lastGood: PanelState | null = null;
  #failure: string | null = null;

  constructor(host: SessionsHost, onError: (error: unknown) => void) {
    this.#host = host;
    this.#onError = onError;
    this.#panes = new PaneWatch(host);
  }

  /** Never rejects: after a failed read it returns the last good state with a `problem`. */
  read(): Promise<PanelState> {
    if (this.#pending !== null) return this.#pending;
    const pending = this.#inTurn(() => this.#freshState()).finally(() => {
      if (this.#pending === pending) this.#pending = null;
    });
    this.#pending = pending;
    return pending;
  }

  /** Brings a running session's pane to the front. */
  jump(target: SessionKey): Promise<void> {
    return this.#act(async (store) => {
      const { live } = await observeLive(store, this.#host);
      const [first, ...rest] = live.filter(isSame(target));
      if (first === undefined) throw new SessionsRefused("that session is no longer running");
      await jumpToSession([first, ...rest], store, this.#host);
    });
  }

  /** Opens a copy of a running or recently closed session in a new window. */
  fork(target: SessionKey): Promise<void> {
    return this.#act(async (store) => {
      const { live } = await observeLive(store, this.#host);
      const session = live.find(isSame(target)) ?? store.recentlyClosed(Number.MAX_SAFE_INTEGER).find(isSame(target));
      if (session === undefined) throw new SessionsRefused("that session is neither running nor recently closed");
      await forkSession(session, this.#host);
    });
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(work);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  #act(action: (store: MarksStore) => Promise<void>): Promise<void> {
    // A read already waiting comes before the action, so a later caller must not share it.
    this.#pending = null;
    return this.#inTurn(async () => {
      try {
        await withStore(this.#host, action);
      } finally {
        this.#answer = null;
        this.#panes.expire();
      }
    });
  }

  async #freshState(): Promise<PanelState> {
    const at = this.#host.ports.now().getTime();
    const age = this.#answer === null ? Infinity : at - this.#answer.at;
    if (this.#answer !== null && age >= 0 && age < REUSE_MS) return this.#answer.state;
    const state = await this.#readOrKeep(at);
    this.#answer = { state, at };
    return state;
  }

  async #readOrKeep(at: number): Promise<PanelState> {
    try {
      this.#lastGood = await withStore(this.#host, (store) => this.#snapshot(store));
      this.#failure = null;
      return this.#lastGood;
    } catch (error) {
      this.#report(error);
      return { ...(this.#lastGood ?? { sessions: [], closed: [], readAt: at }), problem: problemOf(error) };
    }
  }

  /** The page polls every second, so a failure that persists is passed on only once. */
  #report(error: unknown): void {
    const failure = String(error);
    if (failure === this.#failure) return;
    this.#failure = failure;
    this.#onError(error);
  }

  async #snapshot(store: MarksStore): Promise<PanelState> {
    const { live, unsettled, readAt } = await observeLive(store, this.#host);
    const { paneOf, focused, askedAt } = await this.#panes.look(live);
    for (const session of focused) store.markLookedAt(session, askedAt);
    await this.#transcripts.advance(live);
    for (const session of unsettled) store.carry(session, this.#transcripts.predecessorsOf(session, live));
    const now = this.#host.ports.now();
    const wireSession = (session: LiveClaudeSession): PanelSession => {
      const reading = this.#transcripts.read(session, now);
      const row = sessionRow(session, { reading, marks: store.get(session), pane: paneOf(session) });
      const predecessors = this.#transcripts.predecessorsOf(session, live);
      return panelSession(row, { restedAt: reading.restedAt, lookedAt: store.lookedAt(session)?.getTime() ?? null, predecessors });
    };
    return { sessions: live.map(wireSession), closed: store.recentlyClosed().map((session) => closedSession(session, store)), readAt: readAt.getTime() };
  }
}
