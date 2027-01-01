/** Shared so the graph events, audit signals and recovery record classify a tool call the same way. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** `Task` is the legacy name of `Agent`, still present in older transcripts. */
export const SPAWN_TOOLS: ReadonlySet<string> = new Set(["Agent", "Task"]);
