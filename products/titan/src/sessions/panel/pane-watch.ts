import { readFocusedItermSession } from "@titan-design/agent-surface";
import type { LiveClaudeSession } from "@titan-design/session-read/live";
import { itermAccess, locatePanes, type Pane } from "../panes.js";
import type { SessionsHost } from "../snapshot.js";

/** An iTerm2 answer costs several processes, where a transcript costs one file read. */
const REUSE_MS = 3_000;

interface PaneAnswer {
  /** Taken before asking, so a turn that ends meanwhile is not counted as seen. */
  askedAt: Date;
  pids: ReadonlySet<number>;
  paneOf: (session: LiveClaudeSession) => Pane;
  /** The running sessions in the pane the user was looking at. */
  focused: readonly LiveClaudeSession[];
}

/** Which pane shows each session, and which one has the user's focus, asked of iTerm2 at most every few seconds. */
export class PaneWatch {
  readonly #host: SessionsHost;
  #last: PaneAnswer | null = null;

  constructor(host: SessionsHost) {
    this.#host = host;
  }

  /** Makes the next look ask iTerm2 again. */
  expire(): void {
    this.#last = null;
  }

  async look(live: readonly LiveClaudeSession[]): Promise<PaneAnswer> {
    if (this.#last === null || !this.#covers(this.#last, live)) this.#last = await this.#ask(live);
    return this.#last;
  }

  /** A process that was not asked about would read as having no pane. */
  #covers({ askedAt, pids }: PaneAnswer, live: readonly LiveClaudeSession[]): boolean {
    const age = this.#host.ports.now().getTime() - askedAt.getTime();
    return age >= 0 && age < REUSE_MS && live.every(({ pid }) => pids.has(pid));
  }

  async #ask(live: readonly LiveClaudeSession[]): Promise<PaneAnswer> {
    const askedAt = this.#host.ports.now();
    const [paneOf, uuid] = await Promise.all([locatePanes(live, this.#host), live.length === 0 ? null : readFocusedItermSession(itermAccess(this.#host))]);
    const hasFocus = (session: LiveClaudeSession): boolean => {
      const pane = paneOf(session);
      return pane.state === "open" && pane.uuid === uuid;
    };
    return { askedAt, pids: new Set(live.map(({ pid }) => pid)), paneOf, focused: live.filter(hasFocus) };
  }
}
