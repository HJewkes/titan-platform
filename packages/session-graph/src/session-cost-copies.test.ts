import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXTRACT_VERSION, type DiscoveredTranscript } from "@titan-design/session-read";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backfillFacets } from "./facet.js";
import { openSessionGraph, type SessionGraph } from "./graph.js";
import { syncPrices } from "./prices.js";
import { purgeTranscript } from "./purge.js";
import { rollupSessions } from "./rollup.js";

let graph: SessionGraph;

function addRequest(sessionId: string, requestId: string, over: { transcript: number }): void {
  graph.db.prepare(
    `INSERT INTO request (transcript_id, request_id, byte_offset, session_id, ts, model, output_tokens)
     VALUES (?, ?, 0, ?, '2026-09-01T00:00:00Z', 'claude-opus-5', 4000)`,
  ).run(over.transcript, requestId, sessionId);
}

const addSession = (sessionId: string, transcriptId: number) =>
  graph.db.prepare("INSERT INTO session (session_id, transcript_id) VALUES (?, ?)").run(sessionId, transcriptId);

const stored = (sessionId: string) =>
  graph.db.prepare<[string], { requests: number; usd: number }>("SELECT requests, usd FROM session_cost WHERE session_id = ?").get(sessionId);

const everyStoredRow = () =>
  graph.db.prepare("SELECT session_id, requests, ROUND(usd, 9) AS usd FROM session_cost ORDER BY session_id").all();

const everyViewRow = () =>
  graph.db.prepare("SELECT session_id, COUNT(*) AS requests, ROUND(SUM(cost_usd), 9) AS usd FROM request_cost GROUP BY session_id ORDER BY session_id").all();

beforeEach(() => {
  graph = openSessionGraph(":memory:");
  syncPrices(graph, [{ modelPrefix: "claude-opus-5", effectiveFrom: "2026-01-01", input: 5, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10, output: 25 }], { tableVersion: 1 });
});
afterEach(() => graph.db.close());

describe("session_cost for a request copied into a forked session", () => {
  it("moves the cost off the fork when the original is rolled up after it", () => {
    addRequest("fork", "a", { transcript: 2 });
    rollupSessions(graph, ["fork"]);
    addRequest("original", "a", { transcript: 1 });

    rollupSessions(graph, ["original"]);

    expect(everyStoredRow()).toEqual(everyViewRow());
    expect(stored("fork")).toBeUndefined();
    expect(stored("original")?.requests).toBe(1);
  });

  it("moves the cost to the fork when the original's transcript is purged", () => {
    addSession("original", 1);
    addSession("fork", 2);
    addRequest("original", "a", { transcript: 1 });
    addRequest("fork", "a", { transcript: 2 });
    rollupSessions(graph, ["original", "fork"]);

    purgeTranscript(graph, 1);

    expect(everyStoredRow()).toEqual(everyViewRow());
    expect(stored("original")).toBeUndefined();
    expect(stored("fork")?.requests).toBe(1);
  });

  it("moves the cost to the fork when a facet backfill drops the original's copy", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "titan-session-cost-"));
    try {
      const file = path.join(dir, "original.jsonl");
      writeFileSync(file, `${JSON.stringify({ type: "user", sessionId: "original", cwd: "/scratch", uuid: "u1", timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: "go" } })}\n`);
      const transcript: DiscoveredTranscript = { projectDir: "p", absolutePath: file, displayPath: file, subagentId: null, account: null };
      const { sourceId } = graph.transcripts.ensure(file);
      addRequest("original", "a", { transcript: sourceId });
      addRequest("fork", "a", { transcript: sourceId + 1 });
      rollupSessions(graph, ["original", "fork"]);

      const summary = await backfillFacets(graph, [transcript], { version: EXTRACT_VERSION + 1 });

      expect(summary.backfilled).toBe(1);
      expect(everyStoredRow()).toEqual(everyViewRow());
      expect(stored("fork")?.requests).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("session_cost after a purge", () => {
  it("drops the row of a session whose only requests were in the purged transcript", () => {
    addSession("s1", 1);
    addRequest("s1", "a", { transcript: 1 });
    rollupSessions(graph, ["s1"]);

    purgeTranscript(graph, 1);

    expect(stored("s1")).toBeUndefined();
  });
});
