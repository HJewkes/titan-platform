import { readFileSync } from "node:fs";
import { findClaudeSessionSource } from "@titan-design/session-read";
import type { ClosedSession } from "@titan-design/session-layout";

export type TranscriptOwner = Pick<ClosedSession, "configDir" | "sessionId" | "cwd">;

/** Reads the start of the file to check that it is this session's. */
export const findTranscript = ({ configDir, sessionId, cwd }: TranscriptOwner): ReturnType<typeof findClaudeSessionSource> =>
  findClaudeSessionSource({
    // An unknown cwd names no project directory, which makes the lookup search them all.
    cwd: cwd ?? "/",
    configDir,
    conversation: { harness: "claude-code", namespace: "default", nativeId: sessionId },
  });

/** Whether there is a readable conversation to resume. */
export const hasTranscript = (owner: TranscriptOwner): boolean => findTranscript(owner).status === "found";

/** The raw JSONL lines, `[]` before the first turn, or null when a transcript may exist but cannot be read. */
export function transcriptLines(owner: TranscriptOwner): string[] | null {
  const lookup = findTranscript(owner);
  if (lookup.status === "not_written") return [];
  if (lookup.status === "unavailable") return null;
  try {
    return readFileSync(lookup.source.path, "utf8").split("\n");
  } catch {
    return null;
  }
}
