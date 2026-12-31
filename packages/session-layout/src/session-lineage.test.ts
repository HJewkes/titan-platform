import { describe, expect, it } from "vitest";
import { derivedFrom, SESSION_A, SESSION_B, SESSION_C } from "./fixture.js";
import { sessionPredecessors } from "./session-lineage.js";

const reader = (transcripts: Record<string, string[]>) => (id: string): string[] | null => transcripts[id] ?? null;

describe("sessionPredecessors", () => {
  it.each(["branch", "fork", "clear"])("names the session a %s came from", (via) => {
    expect(sessionPredecessors(SESSION_B, reader({ [SESSION_B]: [derivedFrom(SESSION_B, [SESSION_A, via])] }))).toEqual([SESSION_A]);
  });

  it.each(["subprocess", "launch", "resume", "a-value-nobody-has-seen"])("does not name a session related by %s", (via) => {
    expect(sessionPredecessors(SESSION_B, reader({ [SESSION_B]: [derivedFrom(SESSION_B, [SESSION_A, via])] }))).toEqual([]);
  });

  it("ignores a compaction, which names the session itself", () => {
    expect(sessionPredecessors(SESSION_B, reader({ [SESSION_B]: [derivedFrom(SESSION_B, [SESSION_B, "compact"])] }))).toEqual([]);
  });

  it("puts the nearest first when a record lists the whole chain", () => {
    const transcript = [derivedFrom(SESSION_C, [SESSION_A, "fork"], [SESSION_B, "branch"], [SESSION_B, "fork"])];

    expect(sessionPredecessors(SESSION_C, reader({ [SESSION_C]: transcript }))).toEqual([SESSION_B, SESSION_A]);
  });

  it("follows a chain through a session's own predecessors", () => {
    const transcripts = {
      [SESSION_C]: [derivedFrom(SESSION_C, [SESSION_B, "clear"])],
      [SESSION_B]: [derivedFrom(SESSION_B, [SESSION_A, "clear"])],
      [SESSION_A]: [derivedFrom(SESSION_A, [SESSION_C, "clear"])],
    };

    expect(sessionPredecessors(SESSION_C, reader(transcripts))).toEqual([SESSION_B, SESSION_A]);
  });

  it("ignores a record copied from another session, quoted text and a half-written line", () => {
    const record = derivedFrom(SESSION_B, [SESSION_A, "clear"]);
    const transcript = [
      derivedFrom(SESSION_C, [SESSION_A, "clear"]),
      JSON.stringify({ type: "user", sessionId: SESSION_B, message: { content: record } }),
      record.slice(0, -5),
    ];

    expect(sessionPredecessors(SESSION_B, reader({ [SESSION_B]: transcript }))).toEqual([]);
  });

  it("is empty while the transcript does not exist", () => {
    expect(sessionPredecessors(SESSION_B, () => null)).toEqual([]);
  });
});
