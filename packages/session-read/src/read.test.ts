import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { prefixHash } from "@titan-design/locator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CWD, FIXTURE_LINES, SESSION, eventsForLines, offsetAfterLine, renderTranscript } from "./fixture.js";
import type { TranscriptDelta } from "./fold.js";
import { TranscriptParseError, extractTranscript, lastTimestampBefore, readTranscriptEvents } from "./read.js";
import { SPAN_TEXT_CAP } from "./text.js";

let dir: string;
let transcript: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "titan-session-read-"));
  transcript = path.join(dir, `${SESSION}.jsonl`);
  writeFileSync(transcript, renderTranscript(FIXTURE_LINES), "utf8");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** `last-prompt` repeats a prompt its own line already recorded, so it emits no fact. */
const FACT_LINE_COUNT = FIXTURE_LINES.filter((l) => l.type !== "last-prompt").length;

const relationsOf =(delta: TranscriptDelta) => delta.edges.map((e) => `${e.sourceRef} ${e.relation} ${e.targetRef}`);

describe("extractTranscript", () => {
  it("emits one fact per non-blank line except last-prompt, tagged by event type", async () => {
    const result = await extractTranscript(transcript);
    expect(result.facts).toHaveLength(FACT_LINE_COUNT);
    const types = new Set(result.facts.map((f) => f.eventType));
    for (const t of ["user_prompt", "tool_decision", "assistant_response", "tool_result_error", "pr_link", "system_compact_boundary"]) {
      expect(types, t).toContain(t);
    }
  });

  it("keeps tool spans and context blocks when no emit policy is passed", async () => {
    const result = await extractTranscript(transcript);
    expect(result.spans.map((s) => s.field)).toEqual(expect.arrayContaining(["tool_input", "tool_result"]));
    expect(result.contextBlocks.length).toBeGreaterThan(0);
  });

  it("drops tool spans and context blocks when the read options turn them off", async () => {
    const result = await extractTranscript(transcript, { toolSpans: false, contextBlocks: false });
    expect(result.spans.map((s) => s.field)).not.toContain("tool_result");
    expect(result.contextBlocks).toEqual([]);
  });

  it("caps a span at SPAN_TEXT_CAP by default and reads it whole when spanTextCap is Infinity", async () => {
    const long = "x".repeat(SPAN_TEXT_CAP + 500);
    const line = { type: "assistant", sessionId: SESSION, timestamp: "2026-10-29T00:00:00Z", message: { role: "assistant", id: "msg-long", content: [{ type: "text", text: long }] } };
    writeFileSync(transcript, renderTranscript([...FIXTURE_LINES, line]), "utf8");
    const lastResponse = (delta: TranscriptDelta) => delta.spans.filter((span) => span.field === "assistant_response").at(-1)?.text;

    expect(lastResponse(await extractTranscript(transcript))).toHaveLength(SPAN_TEXT_CAP);
    expect(lastResponse(await extractTranscript(transcript, { spanTextCap: Infinity }))).toBe(long);
  });

  it("folds session metadata and turns", async () => {
    const result = await extractTranscript(transcript);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]).toMatchObject({
      sessionId: "sess-1",
      aiTitle: "Demo session",
      seedPrompt: "seed the demo",
      cwd: FIXTURE_CWD,
      gitBranch: "feat/x",
      startedAt: "2026-07-01T00:00:00Z",
      endedAt: "2026-07-01T00:00:19Z",
      turnDelta: 9,
      commitDelta: 1,
    });
    expect(result.turns.map((t) => t.promptId)).toEqual(["p1", "p2"]);
  });

  it("counts a response written over two lines as one request after the store's key dedupe", async () => {
    const result = await extractTranscript(transcript);
    const twoBlock = result.requests.filter((r) => r.requestId === "req_two_block");
    expect(twoBlock).toHaveLength(2);
    const stored = dedupe(result.requests, (r) => r.requestId);
    // 'hmm' (3 chars) against 8 chars of generated content on the first line: round(20 * 3/8).
    expect(stored.filter((r) => r.requestId === "req_two_block")).toEqual([expect.objectContaining({ outputTokens: 20, thinkingTokens: 8 })]);
    expect(stored).toHaveLength(result.requests.length - 1);
  });

  it("extracts assets and relations while skipping ignored paths", async () => {
    const result = await extractTranscript(transcript);
    expect(result.files.map((f) => f.fileRef)).toEqual(["file:demo/src/app.ts"]);
    expect(result.prs[0]).toMatchObject({ prRef: "pr:acme/demo#42", number: 42, repo: "acme/demo" });
    expect(result.prMerges).toEqual([expect.objectContaining({ number: 42, repoHint: "demo", ts: "2026-07-01T00:00:16Z" })]);
    expect(result.branches.map((b) => b.branchRef).sort()).toEqual(["branch:demo/feat/x", "branch:demo/feat/y"]);
    expect(result.branches.find((b) => b.name === "feat/y")?.createdAt).toBe("2026-07-01T00:00:12Z");
    expect(result.tasks.map((t) => t.taskRef)).toEqual(["task:AW-23"]);
    expect(result.subagents[0]).toMatchObject({ agentRef: "agent:t3", agentType: "Explore" });
    expect(result.artifacts.map((a) => a.artifactRef).sort()).toEqual(["artifact:https://frames/1", "artifact:t5"]);
    expect(result.humanEdits).toHaveLength(1);
    expect(result.fileCheckpoints).toEqual([
      expect.objectContaining({ sessionId: "sess-1", filePath: "src/app.ts", backupFileName: "abc123@v1", version: 1 }),
    ]);

    const relations = relationsOf(result);
    expect(relations).toContain("session:sess-1 touched file:demo/src/app.ts");
    expect(relations).toContain("session:sess-1 linked pr:acme/demo#42");
    expect(relations).toContain("session:sess-1 worked branch:demo/feat/y");
    expect(relations).toContain("session:sess-1 ran task:AW-23");
    expect(relations).toContain("session:sess-1 spawned agent:t3");
    expect(relations).toContain("session:sess-1 edited_by_human file:demo/src/app.ts");
    expect(relations.filter((r) => r.includes("pr:acme/demo#42"))).toEqual(["session:sess-1 linked pr:acme/demo#42"]);
  });

  it("records a file for a NotebookEdit call and a subagent for a Task call", async () => {
    const line = {
      type: "assistant",
      sessionId: SESSION,
      cwd: FIXTURE_CWD,
      timestamp: "2026-07-01T00:03:00Z",
      message: {
        role: "assistant",
        id: "msg-notebook-task",
        content: [
          { type: "tool_use", id: "nb1", name: "NotebookEdit", input: { notebook_path: `${FIXTURE_CWD}/src/notes.ipynb` } },
          { type: "tool_use", id: "task1", name: "Task", input: { subagent_type: "Explore", description: "look around" } },
        ],
      },
    };
    writeFileSync(transcript, renderTranscript([line]), "utf8");

    const result = await extractTranscript(transcript);

    expect.soft(result.files.map((f) => f.fileRef)).toEqual(["file:demo/src/notes.ipynb"]);
    expect.soft(relationsOf(result)).toContain("session:sess-1 touched file:demo/src/notes.ipynb");
    expect.soft(result.subagents).toEqual([expect.objectContaining({ agentRef: "agent:task1", agentType: "Explore" })]);
    expect.soft(relationsOf(result)).toContain("session:sess-1 spawned agent:task1");
  });

  it("records both mode and permission-mode phase candidates", async () => {
    const result = await extractTranscript(transcript);
    expect(result.phases).toEqual([
      expect.objectContaining({ trigger: "mode", toMode: "plan" }),
      expect.objectContaining({ trigger: "permission-mode", toMode: "acceptEdits" }),
    ]);
  });

  it("resumes from a watermark and re-reads from zero when the prefix hash mismatches", async () => {
    const watermark = offsetAfterLine(FIXTURE_LINES, 5);
    const hash = await prefixHash(transcript, watermark);
    const delta = await extractTranscript(transcript, { fromByteOffset: watermark, priorPrefixHash: hash });
    expect(delta).toMatchObject({ restartedFromZero: false, startByteOffset: watermark });
    expect(delta.facts).toHaveLength(FIXTURE_LINES.length - 5);
    expect(delta.facts.every((f) => f.byteOffset >= watermark)).toBe(true);
    expect(delta.turns.map((t) => t.promptId)).toEqual(["p2"]);

    const rewound = await extractTranscript(transcript, { fromByteOffset: watermark, priorPrefixHash: "stale" });
    expect(rewound).toMatchObject({ restartedFromZero: true, startByteOffset: 0 });
    expect(rewound.facts).toHaveLength(FACT_LINE_COUNT);
  });

  it("throws a locating error for a malformed line", async () => {
    writeFileSync(transcript, '{"sessionId":"s"}\nnot json\n', "utf8");
    await expect(extractTranscript(transcript)).rejects.toBeInstanceOf(TranscriptParseError);
  });

  it("produces the same rows chunked as in one full pass", async () => {
    // FIXTURE_LINES[24] is the cost-state line, which carries no timestamp of its own;
    // splitting right before it resumes with that line first, the case a from-zero read never hits.
    const split = offsetAfterLine(FIXTURE_LINES, 24);
    const full = await extractTranscript(transcript);
    const first = await extractTranscript(transcript, { untilByteOffset: split });
    const second = await extractTranscript(transcript, { fromByteOffset: first.lastByteOffset, priorPrefixHash: first.prefixHash });
    expect(first.lastByteOffset).toBe(split);
    expect(second.restartedFromZero).toBe(false);

    const keys = ["facts", "spans", "phases", "humanEdits", "fileCheckpoints", "prMerges", "prCreates", "costStates"] as const;
    for (const kind of keys) {
      expect(sortedJson([...first[kind], ...second[kind]]), kind).toEqual(sortedJson(full[kind]));
    }
    expect(dedupe([...first.edges, ...second.edges], (e) => `${e.sourceRef} ${e.relation} ${e.targetRef}`)).toHaveLength(full.edges.length);
    expect(dedupe([...first.files, ...second.files], (f) => f.fileRef).map((f) => f.fileRef)).toEqual(full.files.map((f) => f.fileRef));
    expect(sortedJson([...first.requests, ...second.requests])).toEqual(sortedJson(full.requests));
  });

  it("gives a subagent sidechain its own identity and links it to the parent", async () => {
    const sidechain = path.join(dir, "agent-abc.jsonl");
    writeFileSync(sidechain, renderTranscript(FIXTURE_LINES.slice(4, 7)), "utf8");
    const events = [];
    for await (const e of readTranscriptEvents(sidechain, { subagentId: "abc" })) events.push(e);
    expect(new Set(events.map((e) => e.sessionId))).toEqual(new Set(["abc"]));
    const spawned = events.filter((e) => e.kind === "edge" && e.relation === "spawned");
    expect(spawned[0]).toMatchObject({ sourceRef: "session:sess-1", targetRef: "session:abc" });
  });
});

describe("lastTimestampBefore", () => {
  it("widens the window until it finds a timestamp more than one window before the resume offset", async () => {
    const lines = [{ type: "seed", timestamp: "2026-01-01T00:00:00Z" }, { type: "cost-state" }, { type: "cost-state" }, { type: "cost-state" }];
    const file = path.join(dir, "windowed.jsonl");
    writeFileSync(file, renderTranscript(lines), "utf8");
    const start = Buffer.byteLength(renderTranscript(lines), "utf8");
    expect(await lastTimestampBefore(file, start, 8)).toBe("2026-01-01T00:00:00Z");
  });

  it("returns an empty string when no earlier line carries a timestamp", async () => {
    const lines = [{ type: "cost-state" }, { type: "cost-state" }];
    const file = path.join(dir, "no-ts.jsonl");
    writeFileSync(file, renderTranscript(lines), "utf8");
    const start = Buffer.byteLength(renderTranscript(lines), "utf8");
    expect(await lastTimestampBefore(file, start, 8)).toBe("");
  });
});

describe("review_verdict dispatch", () => {
  it("a chat_send tool use emits review_verdict events; another MCP tool with a text field does not", () => {
    const line = {
      type: "assistant",
      sessionId: SESSION,
      cwd: FIXTURE_CWD,
      timestamp: "2026-07-01T00:02:00Z",
      message: {
        role: "assistant",
        id: "msg-verdicts",
        model: "claude-opus-5",
        usage: { input_tokens: 1, output_tokens: 1 },
        content: [
          { type: "tool_use", id: "cs1", name: "mcp__plugin_agent-chat_agent-chat__chat_send", input: { to: "coordinator", text: "Verdict: APPROVE — PR #501" } },
          { type: "tool_use", id: "cs2", name: "mcp__other_server__post_message", input: { text: "Verdict: APPROVE — PR #501" } },
        ],
      },
    };
    const events = eventsForLines([line]).filter((e) => e.kind === "review_verdict");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ toolUseId: "cs1", verdict: "approve", repo: null, repoHint: null, number: 501, cwdRepo: "demo" });
  });

  it("numbers each tool use's verdicts in parsed order", () => {
    const send = (id: string, text: string) => ({ type: "tool_use", id, name: "mcp__plugin_agent-chat_agent-chat__chat_send", input: { to: "coordinator", text } });
    const line = {
      type: "assistant",
      sessionId: SESSION,
      cwd: FIXTURE_CWD,
      timestamp: "2026-07-01T00:02:00Z",
      message: {
        role: "assistant",
        id: "msg-ordinals",
        model: "claude-opus-5",
        usage: { input_tokens: 1, output_tokens: 1 },
        content: [send("cs1", "PR #12 and #13 — Verdict: LGTM"), send("cs2", "Verdict: APPROVE — PR #14")],
      },
    };
    const events = eventsForLines([line]).filter((e) => e.kind === "review_verdict");
    expect(events.map((e) => [e.toolUseId, e.ordinal, e.number])).toEqual([["cs1", 0, 12], ["cs1", 1, 13], ["cs2", 0, 14]]);
  });
});

function sortedJson(rows: unknown[]): string[] {
  return rows.map((r) => JSON.stringify(r)).sort();
}

function dedupe<T>(rows: T[], keyOf: (row: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const row of rows) if (!seen.has(keyOf(row))) seen.set(keyOf(row), row);
  return [...seen.values()];
}
