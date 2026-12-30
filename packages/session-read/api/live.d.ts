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

export { type LiveClaudeSession, type ProcessProbes, type ReadLiveClaudeSessionsOptions, UnreadablePidFileError, readLiveClaudeSessions };
