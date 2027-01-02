import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SessionEvent } from "./events.js";
import { DEFAULT_EMIT_POLICY, LineReader, type EmitPolicy } from "./line-reader.js";
import { asObject } from "./text.js";

/**
 * Hand-written transcript fixture: one line of every event type the reader
 * branches on. Repo attribution resolves against the real filesystem, so the
 * fixture's cwd is a directory with a `.git/config` naming an origin remote.
 */
export const SESSION = "sess-1";
export const FIXTURE_CWD = path.join(os.tmpdir(), "titan-session-read-fixture-repo");

mkdirSync(path.join(FIXTURE_CWD, ".git"), { recursive: true });
writeFileSync(path.join(FIXTURE_CWD, ".git", "HEAD"), "ref: refs/heads/main\n");
writeFileSync(path.join(FIXTURE_CWD, ".git", "config"), '[remote "origin"]\n\turl = git@github.com:acme/demo.git\n', "utf8");

const CWD = FIXTURE_CWD;

function line(fields: Record<string, unknown>): Record<string, unknown> {
  return { sessionId: SESSION, cwd: CWD, gitBranch: "feat/x", ...fields };
}

function userPrompt(uuid: string, ts: string, text: string): Record<string, unknown> {
  return line({ type: "user", uuid, timestamp: ts, message: { role: "user", content: text } });
}

interface AssistantOverrides {
  requestId?: string;
  usage?: Record<string, unknown>;
}

function assistant(ts: string, content: unknown[], overrides: AssistantOverrides = {}): Record<string, unknown> {
  return line({
    type: "assistant",
    timestamp: ts,
    ...(overrides.requestId ? { requestId: overrides.requestId } : {}),
    message: {
      role: "assistant",
      id: `msg-${ts}`,
      model: "claude-opus-5",
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 2, ...overrides.usage },
      content,
    },
  });
}

/** One API response the harness wrote as two lines: same `requestId`, usage repeated verbatim. */
const TWO_BLOCK = { requestId: "req_two_block", usage: { cache_creation: { ephemeral_5m_input_tokens: 1, ephemeral_1h_input_tokens: 1 } } };

export const QUEUED_CHANNEL_TEXT = '<channel source="plugin:demo:demo" from="peer-1" msg_id="q1">ping</channel>';

function queueOperation(ts: string, operation: string, content: string | null): Record<string, unknown> {
  return { type: "queue-operation", operation, timestamp: ts, sessionId: SESSION, ...(content ? { content } : {}) };
}

function toolUse(id: string, name: string, input: unknown): Record<string, unknown> {
  return { type: "tool_use", id, name, input };
}

export const CHANNEL_PROMPT = '<channel source="plugin:agent-chat:agent-chat" from="peer-1" msg_id="m1">hello</channel>';
export const SKILL_LISTING = `- active-work: durable per-initiative state\n${"- demo-skill: a listed skill\n".repeat(10)}`;

const AUDIT_LINES: Record<string, unknown>[] = [
  line({ type: "user", uuid: "p3", isMeta: true, timestamp: "2026-07-01T00:00:20Z", message: { role: "user", content: CHANNEL_PROMPT } }),
  assistant("2026-07-01T00:00:21Z", [toolUse("t9", "mcp__plugin_agent-chat_agent-chat__chat_send", { to: "coordinator", text: "Status: DONE\nPR opened." })]),
  line({
    type: "attachment",
    timestamp: "2026-07-01T00:00:22Z",
    attachment: { type: "queued_command", prompt: QUEUED_CHANNEL_TEXT, commandMode: "prompt", origin: { kind: "channel", server: "plugin:demo:demo" }, isMeta: true },
  }),
  line({ type: "attachment", timestamp: "2026-07-01T00:00:23Z", attachment: { type: "skill_listing", content: SKILL_LISTING, isInitial: true } }),
  assistant("2026-07-01T00:00:24Z", [
    toolUse("t10", "Write", { file_path: `${CWD}/docs/notes.md`, content: "# Notes" }),
    toolUse("t11", "Bash", { command: `cd ${CWD} && git commit -m y && git push && gh pr create --title "Demo"` }),
  ]),
  line({
    type: "user",
    timestamp: "2026-07-01T00:00:25Z",
    message: {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t10", content: "written" },
        { type: "tool_result", tool_use_id: "t11", content: [{ type: "text", text: "https://github.com/acme/demo/pull/43" }] },
      ],
    },
  }),
  assistant("2026-07-01T00:00:26Z", [
    toolUse("t12", "Bash", { command: "active-work wrap demo --summary done" }),
    toolUse("t13", "Skill", { skill: "active-work", args: "wrap" }),
  ]),
  line({
    type: "user",
    uuid: "p4",
    timestamp: "2026-07-01T00:00:27Z",
    message: { role: "user", content: [{ type: "text", text: "see this" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" } }] },
  }),
];

export const FIXTURE_LINES: Record<string, unknown>[] = [
  line({ type: "ai-title", aiTitle: "Demo session", timestamp: "2026-07-01T00:00:00Z" }),
  line({ type: "last-prompt", lastPrompt: "seed the demo", timestamp: "2026-07-01T00:00:01Z" }),
  line({ type: "mode", mode: "plan", timestamp: "2026-07-01T00:00:02Z" }),
  line({ type: "permission-mode", permissionMode: "acceptEdits", timestamp: "2026-07-01T00:00:03Z" }),
  userPrompt("p1", "2026-07-01T00:00:04Z", "please build it"),
  assistant("2026-07-01T00:00:05Z", [
    { type: "thinking", thinking: "hmm" },
    { type: "text", text: "on it" },
  ], TWO_BLOCK),
  assistant("2026-07-01T00:00:06Z", [toolUse("t1", "Edit", { file_path: `${CWD}/src/app.ts`, old_string: "a", new_string: "ab" })], TWO_BLOCK),
  assistant("2026-07-01T00:00:07Z", [toolUse("t2", "Read", { file_path: `${CWD}/node_modules/x.js` })]),
  line({
    type: "user",
    timestamp: "2026-07-01T00:00:08Z",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", is_error: true, content: "boom" }] },
  }),
  assistant("2026-07-01T00:00:09Z", [toolUse("t3", "Agent", { description: "do research", subagent_type: "Explore" })]),
  assistant("2026-07-01T00:00:10Z", [toolUse("t4", "AskUserQuestion", { questions: [] })]),
  assistant("2026-07-01T00:00:11Z", [toolUse("t5", "Artifact", { description: "a chart", file_path: "chart.html" })]),
  assistant("2026-07-01T00:00:12Z", [toolUse("t6", "Bash", { command: `cd ${CWD} && git checkout -b feat/y && git commit -m x` })]),
  assistant("2026-07-01T00:00:13Z", [toolUse("t7", "Bash", { command: "aw task done demo AW-23" })]),
  line({ type: "attachment", timestamp: "2026-07-01T00:00:14Z", attachment: { type: "edited_text_file", filename: `${CWD}/src/app.ts` } }),
  // Real `file-history-snapshot` records carry no sessionId/cwd/gitBranch/timestamp at all.
  {
    type: "file-history-snapshot",
    messageId: "msg-fh-1",
    isSnapshotUpdate: false,
    snapshot: {
      messageId: "msg-fh-1",
      timestamp: "2026-07-01T00:00:14Z",
      trackedFileBackups: {
        [`${CWD}/src/app.ts`]: { backupFileName: "abc123@v1", version: 1, backupTime: "2026-07-01T00:00:14Z" },
        [`${CWD}/node_modules/x.js`]: { backupFileName: "ignored@v1", version: 1, backupTime: "2026-07-01T00:00:14Z" },
      },
    },
  },
  // A real `pr-link` carries exactly these six fields and no cwd/gitBranch.
  { sessionId: SESSION, type: "pr-link", timestamp: "2026-07-01T00:00:15Z", prNumber: 42, prRepository: "acme/demo", prUrl: "https://github.com/acme/demo/pull/42" },
  assistant("2026-07-01T00:00:16Z", [toolUse("t8", "Bash", { command: "gh pr merge 42 --squash" })]),
  line({ type: "frame-link", timestamp: "2026-07-01T00:00:17Z", frameUrl: "https://frames/1", title: "F" }),
  line({
    type: "system",
    subtype: "compact_boundary",
    timestamp: "2026-07-01T00:00:18Z",
    compactMetadata: { trigger: "manual", preTokens: 596595, postTokens: 13907, cumulativeDroppedTokens: 582688, durationMs: 119243 },
  }),
  queueOperation("2026-07-01T00:00:18.100Z", "enqueue", QUEUED_CHANNEL_TEXT),
  queueOperation("2026-07-01T00:00:18.200Z", "remove", QUEUED_CHANNEL_TEXT),
  queueOperation("2026-07-01T00:00:18.300Z", "dequeue", null),
  queueOperation("2026-07-01T00:00:18.400Z", "popAll", "a queued note"),
  // A real `cost-state` record carries no timestamp, cwd or gitBranch.
  {
    type: "cost-state",
    sessionId: SESSION,
    totalCostUSD: 25.5,
    modelUsage: { "claude-opus-5": { inputTokens: 90, outputTokens: 180, costUSD: 25.5 } },
  },
  userPrompt("p2", "2026-07-01T00:00:19Z", "ship it"),
];

/** The base fixture plus the lines the inbound, context-block and signal emitters branch on. */
export const AUDIT_FIXTURE_LINES: Record<string, unknown>[] = [...FIXTURE_LINES, ...AUDIT_LINES];

export function renderTranscript(lines: Record<string, unknown>[]): string {
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

/** Byte offset just past the Nth line: a valid resume watermark. */
export function offsetAfterLine(lines: Record<string, unknown>[], count: number): number {
  return Buffer.byteLength(renderTranscript(lines.slice(0, count)), "utf8");
}

/** Every event the reader emits for `lines`, without folding, so a test can see one line's rows. */
export function eventsForLines(lines: Record<string, unknown>[], policy: EmitPolicy = DEFAULT_EMIT_POLICY): SessionEvent[] {
  const events: SessionEvent[] = [];
  const reader = new LineReader((event) => events.push(event), null, null, "", policy);
  let byteOffset = 0;
  for (const line of lines) {
    const byteLength = Buffer.byteLength(JSON.stringify(line), "utf8");
    reader.handle(line, { byteOffset, byteLength });
    byteOffset += byteLength + 1;
  }
  return events;
}

/** Walks `path` from `root` and returns the object found there; a fixture that drifted fails loudly. */
export function objectAt(root: unknown, ...path: (string | number)[]): Record<string, unknown> {
  let current = root;
  for (const part of path) {
    current = typeof part === "number" ? (Array.isArray(current) ? current[part] : undefined) : asObject(current)?.[part];
  }
  const object = asObject(current);
  if (!object) throw new Error(`fixture has no object at ${path.join(".")}`);
  return object;
}

/** Narrows a lookup a test has already arranged to succeed. */
export function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("fixture lookup came back empty");
  return value;
}
