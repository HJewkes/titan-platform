/** How the live-session reader looks at a pid; injectable so a test needs no real process. */
interface ProcessProbes {
    isAlive: (pid: number) => boolean;
    /** The executable running at `pid`, or null when it cannot be read. */
    getCommand: (pid: number) => string | null;
}

/** One running `claude` process and the session it is on, as its pid file describes it. */
interface LiveClaudeSession {
    sessionId: string;
    pid: number;
    cwd: string | null;
    /** The config dir whose `sessions/` held the pid file, as the caller passed it. */
    configDir: string;
    name: string | null;
    /** Claude Code's own word for where the name came from, unchecked. */
    nameSource: string | null;
    /** Claude Code's own word, undocumented and unchecked: do not read an unfamiliar value as idle. */
    status: string | null;
    /** Epoch milliseconds. */
    statusUpdatedAt: number | null;
    /** Claude Code's own words for what a `waiting` session waits on, unchecked. */
    waitingFor: string | null;
    /** When the process started, in epoch milliseconds; a resumed session gets a new one. */
    startedAt: number | null;
}
interface ReadLiveClaudeSessionsOptions {
    /**
     * `throw` (the default) rejects with `UnreadablePidFileError`, for a caller that acts on a
     * session being dead. `skip` leaves the bad file out, for a listing.
     */
    onUnreadable?: "throw" | "skip";
    probes?: ProcessProbes;
}
/** A pid file, or a `sessions` directory, that exists but cannot say which session is live. */
declare class UnreadablePidFileError extends Error {
    readonly file: string;
    readonly reason: string;
    constructor(file: string, reason: string);
}
/**
 * The sessions running `claude` processes hold right now, from `<configDir>/sessions/<pid>.json`.
 *
 * Claude Code leaves that file behind when a process dies hard, so a file alone proves
 * nothing: its pid must be alive and, since pids are recycled, still look like Claude.
 */
declare function readLiveClaudeSessions(configDirs: readonly string[], { onUnreadable, probes }?: ReadLiveClaudeSessionsOptions): Promise<LiveClaudeSession[]>;

/** Work a session left running. */
interface BackgroundWork {
    agents: number;
    /** Background commands and monitors. */
    shells: number;
    /** Cron jobs still to fire, plus a pending self-scheduled wakeup. */
    loops: number;
}

/**
 * `done` is at rest after a finished turn, `error` at rest after a turn an API error ended, and
 * `idle` at rest after an interrupted turn or with no turn seen from this process.
 * `unknown` is a status nobody has captured from a real session.
 */
type LiveSessionState = "needs-you" | "working" | "done" | "error" | "idle" | "unknown";
interface LiveSessionClass {
    state: LiveSessionState;
    background: BackgroundWork;
}
interface LiveSessionReading extends LiveSessionClass {
    /**
     * Epoch milliseconds of the transcript record that put the session at rest, or null when it is not
     * at rest or no turn was seen. Unlike `statusUpdatedAt`, it does not move when background work ends.
     */
    restedAt: number | null;
}
interface ClassifyLiveSessionOptions {
    /**
     * The session's raw transcript JSONL lines. The pid file says `idle` after a finished turn, an API
     * error and no turn alike, so without these a session at rest reads `idle`.
     */
    transcript?: Iterable<string>;
    /** Epoch milliseconds, to tell a pending wakeup or monitor from a past one. */
    now?: number;
}
/**
 * Classifies one live process's session from transcript lines handed over as they are appended, so a
 * poller parses each line once. The caller owns the read offset and must hold back a partial last
 * line: a line that does not parse is dropped for good.
 *
 * One classifier serves one `startedAt`. When the pid file shows another, make a new one and feed it
 * the transcript from the top; it skips what the old process wrote.
 */
declare class LiveSessionClassifier {
    readonly startedAt: number | null;
    private readonly tracker;
    private atRest;
    private restedAt;
    constructor(startedAt: number | null);
    /** Takes only lines not handed over before, in transcript order. */
    observe(lines: Iterable<string>): void;
    /** Classifies from the lines so far and the pid file as it reads now. */
    read(session: Pick<LiveClaudeSession, "status" | "waitingFor">, now?: number): LiveSessionReading;
    private observeRest;
}
/** Classifies one live session from its pid file and, when given, its whole transcript. */
declare function classifyLiveSession(session: Pick<LiveClaudeSession, "status" | "waitingFor" | "startedAt">, { transcript, now }?: ClassifyLiveSessionOptions): LiveSessionClass;

export { type BackgroundWork, type ClassifyLiveSessionOptions, type LiveClaudeSession, type LiveSessionClass, LiveSessionClassifier, type LiveSessionReading, type LiveSessionState, type ProcessProbes, type ReadLiveClaudeSessionsOptions, UnreadablePidFileError, classifyLiveSession, readLiveClaudeSessions };
