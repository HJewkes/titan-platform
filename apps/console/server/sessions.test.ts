import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, invokeCommand } from "@titan-design/registry";
import { openSessionGraph, type SessionGraph } from "@titan-design/session-graph";
import { clearRepoCache } from "@titan-design/session-read";
import { sessionsCommands, sessionsForTask, type SessionsListResult, type SessionsSource, type SessionTimelineResult } from "./sessions.js";
import { dataWith } from "./test-support.js";

const FINISHED = "0a1b2c3d-0000-4000-8000-000000000001";
const OLDER = "0a1b2c3d-0000-4000-8000-000000000002";
const GONE = "0a1b2c3d-0000-4000-8000-000000000003";
const LIVE = "0a1b2c3d-0000-4000-8000-000000000004";
const PROJECT = "-work-example";
const CODEWATCH = "http://codewatch.test:7433";

let dir: string;
let home: string;
let graphPath: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "console-sessions-"));
  home = path.join(dir, "home");
  graphPath = path.join(dir, "graph.sqlite3");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A touched path is edited unless the entry names another file tool. */
type Touch = string | { tool: "Read" | "Edit"; file: string };

/** Invented lines in Claude Code's transcript format: one prompt, one reply with a Bash call and a call per touch, their results. */
function transcriptLines(sessionId: string, touched: readonly Touch[] = []): string {
  const line = (fields: Record<string, unknown>) => JSON.stringify({ sessionId, ...fields });
  const calls = [
    { type: "tool_use", id: "call-1", name: "Bash", input: { command: "ls" } },
    ...touched.map((touch, i) => {
      const { tool, file } = typeof touch === "string" ? { tool: "Edit", file: touch } : touch;
      return { type: "tool_use", id: `touch-${i}`, name: tool, input: { file_path: file } };
    }),
  ];
  const results = calls.map((call) => ({ type: "tool_result", tool_use_id: call.id, content: "ok" }));
  return [
    line({ type: "user", uuid: "u1", timestamp: "2026-09-01T10:00:00Z", message: { role: "user", content: "list the files" } }),
    line({
      type: "assistant", uuid: "a1", timestamp: "2026-09-01T10:00:05Z",
      message: { role: "assistant", id: "msg-1", model: "claude-opus-5", usage: { input_tokens: 10, output_tokens: 5 }, content: calls },
    }),
    line({ type: "user", uuid: "u2", timestamp: "2026-09-01T10:00:07Z", message: { role: "user", content: results } }),
  ].join("\n") + "\n";
}

/** A transcript under `<home>/<configDir>/projects/<project>/`; returns its `~`-relative key as the graph stores it. */
async function writeTranscript(sessionId: string, configDir = ".claude", touched: readonly Touch[] = []): Promise<string> {
  const projectDir = path.join(home, configDir, "projects", PROJECT);
  await mkdir(projectDir, { recursive: true });
  await writeFile(path.join(projectDir, `${sessionId}.jsonl`), transcriptLines(sessionId, touched));
  return `~/${configDir}/projects/${PROJECT}/${sessionId}.jsonl`;
}

interface IndexedSession {
  sessionId: string;
  startedAt: string;
  sourceKey: string;
  agentName?: string;
  taskIds?: string[];
  missing?: boolean;
}

function indexSession(graph: SessionGraph, session: IndexedSession): void {
  const { sourceId } = graph.transcripts.ensure(session.sourceKey);
  if (session.missing) graph.transcripts.markStatus(session.sourceKey, "missing");
  graph.db
    .prepare("INSERT INTO session (session_id, transcript_id, started_at, ended_at, cwd, ai_title, turn_count) VALUES (?, ?, ?, ?, '/work/example', 'Example', 1)")
    .run(session.sessionId, sourceId, session.startedAt, session.startedAt);
  graph.db
    .prepare("INSERT INTO session_model_usage (session_id, model, input_tokens, output_tokens, request_count) VALUES (?, 'claude-opus-5', 1000000, 0, 2)")
    .run(session.sessionId);
  if (session.agentName === undefined) return;
  graph.db
    .prepare("INSERT INTO session_origin (session_id, origin_system, agent_name, task_ids, resolved_at) VALUES (?, 'agent-chat', ?, ?, '2026-09-01T00:00:00Z')")
    .run(session.sessionId, session.agentName, JSON.stringify(session.taskIds ?? []));
}

/** The graph a finished-session indexer would leave: two indexed sessions with transcripts, one whose transcript is gone. */
async function seedGraph(): Promise<void> {
  const graph = openSessionGraph(graphPath);
  try {
    indexSession(graph, { sessionId: FINISHED, startedAt: "2026-09-01T10:00:00Z", sourceKey: await writeTranscript(FINISHED), agentName: "impl-a", taskIds: ["XY-1"] });
    indexSession(graph, { sessionId: OLDER, startedAt: "2026-08-31T10:00:00Z", sourceKey: await writeTranscript(OLDER, ".claude-profiles/work"), agentName: "impl-b" });
    indexSession(graph, { sessionId: GONE, startedAt: "2026-08-30T10:00:00Z", sourceKey: `~/.claude/projects/${PROJECT}/${GONE}.jsonl`, missing: true });
    graph.edges.assert({ sourceRef: `session:${FINISHED}`, relation: "linked", targetRef: "pr:example/repo#7" });
  } finally {
    graph.db.close();
  }
}

function source(): SessionsSource {
  return {
    graphPath,
    home,
    codewatchUrl: CODEWATCH,
    roots: () => [
      { root: path.join(home, ".claude", "projects"), account: "default" },
      { root: path.join(home, ".claude-profiles", "work", "projects"), account: "work" },
    ],
    now: () => Date.parse("2026-09-02T00:00:00Z"),
  };
}

async function invoke(name: "sessions.list" | "sessions.timeline", args: Record<string, unknown>) {
  const command = sessionsCommands(source())[name];
  return invokeCommand(command, args, { warnings: [], format: "json" });
}

async function list(args: Record<string, unknown> = {}): Promise<SessionsListResult> {
  const { envelope } = await invoke("sessions.list", args);
  expect(envelope.ok).toBe(true);
  return dataWith<SessionsListResult>(envelope, "sessions", "nextBefore");
}

async function timeline(sessionId: string): Promise<SessionTimelineResult> {
  const { envelope } = await invoke("sessions.timeline", { sessionId });
  expect(envelope.ok).toBe(true);
  return dataWith<SessionTimelineResult>(envelope, "status", "sessionId");
}

describe("sessions.list", () => {
  it("lists indexed sessions newest first with agent, tasks, linked PRs and priced usage", async () => {
    await seedGraph();

    const result = await list();

    expect(result.degraded).toBeNull();
    expect(result.sessions.map((s) => s.sessionId)).toEqual([FINISHED, OLDER, GONE]);
    expect(result.sessions[0]).toMatchObject({ agentName: "impl-a", taskIds: ["XY-1"], prs: ["pr:example/repo#7"], transcript: { status: "ok" } });
    expect(result.sessions[0]?.usage).toEqual([expect.objectContaining({ model: "claude-opus-5", inputTokens: 1_000_000, requests: 2, priced: true })]);
    expect(result.sessions[0]?.costUsd).toBeGreaterThan(0);
  });

  it("pages with the before cursor", async () => {
    await seedGraph();

    const first = await list({ limit: 2 });
    const second = await list({ limit: 2, before: first.nextBefore });

    expect(first.nextBefore).toBe("2026-08-31T10:00:00Z");
    expect(second.sessions.map((s) => s.sessionId)).toEqual([GONE]);
    expect(second.nextBefore).toBeNull();
  });

  it("keeps only one agent's sessions when asked", async () => {
    await seedGraph();

    const result = await list({ agent: "impl-b" });

    expect(result.sessions.map((s) => s.sessionId)).toEqual([OLDER]);
  });

  it("returns a degraded empty page when the graph file does not exist", async () => {
    const result = await list();

    expect(result).toMatchObject({ sessions: [], nextBefore: null, degraded: { reason: "graph-missing" } });
  });

  it("returns a degraded empty page when the graph lacks a migration the console expects", async () => {
    await seedGraph();
    const graph = openSessionGraph(graphPath);
    graph.db.exec("DELETE FROM _migration WHERE version = (SELECT MAX(version) FROM _migration)");
    graph.db.close();

    const result = await list();

    expect(result).toMatchObject({ sessions: [], degraded: { reason: "graph-not-migrated", missing: [expect.stringMatching(/^\d+ \(.+\)$/)], fix: expect.stringContaining("active miner refresh") } });
  });
});

describe("sessions.timeline", () => {
  it("builds a finished session's timeline from the transcript the graph points at", async () => {
    await seedGraph();

    const result = await timeline(OLDER);

    expect(result).toMatchObject({ status: "ok", source: "graph", session: { sessionId: OLDER, agentName: "impl-b" } });
    if (result.status !== "ok") throw new Error("expected a timeline");
    expect(result.timeline).toMatchObject({ sessionId: OLDER, harness: "claude-code", durationMs: 7_000 });
    expect(result.timeline.turns.flatMap((turn) => turn.toolCalls).map((call) => [call.name, call.outcome])).toEqual([["Bash", "unknown"]]);
  });

  it("returns a degraded entry with the graph's rollups when the indexed transcript is gone", async () => {
    await seedGraph();

    const result = await timeline(GONE);

    expect(result).toMatchObject({ status: "degraded", degraded: { reason: "transcript-missing" }, session: { sessionId: GONE, turnCount: 1 } });
    if (result.status !== "degraded") throw new Error("expected a degraded entry");
    expect(result.session?.usage[0]).toMatchObject({ inputTokens: 1_000_000, requests: 2 });
  });

  it("finds a live session the graph has not indexed yet under a Claude config root", async () => {
    await seedGraph();
    await writeTranscript(LIVE, ".claude-profiles/work");

    const result = await timeline(LIVE);

    expect(result).toMatchObject({ status: "ok", source: "filesystem", session: null, timeline: { sessionId: LIVE } });
  });

  it("still reads a live transcript when the graph file does not exist", async () => {
    await writeTranscript(LIVE);

    const result = await timeline(LIVE);

    expect(result).toMatchObject({ status: "ok", source: "filesystem", timeline: { sessionId: LIVE } });
  });

  it("returns a degraded entry when neither the graph nor any root has the session", async () => {
    const result = await timeline(LIVE);

    expect(result).toMatchObject({ status: "degraded", sessionId: LIVE, degraded: { reason: "graph-missing" }, session: null });
  });

  it("reports not found when the graph is readable and no root has the transcript", async () => {
    await seedGraph();

    const { envelope, exitCode } = await invoke("sessions.timeline", { sessionId: LIVE });

    expect(envelope.ok).toBe(false);
    expect(exitCode).toBe(EXIT.NOINPUT);
  });

  it("refuses an id that is not one filename component", async () => {
    const { envelope } = await invoke("sessions.timeline", { sessionId: "../escape" });

    expect(envelope.ok).toBe(false);
  });
});

/** A clone named by its origin remote, with one live linked worktree at `.worktrees/live`. */
async function fakeRepo(): Promise<string> {
  const root = path.join(dir, "checkout");
  const worktreeGitDir = path.join(root, ".git", "worktrees", "live");
  await mkdir(worktreeGitDir, { recursive: true });
  await writeFile(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  await writeFile(path.join(root, ".git", "config"), '[remote "origin"]\n\turl = https://example.com/acme/widget.git\n');
  await writeFile(path.join(worktreeGitDir, "commondir"), "../..\n");
  await mkdir(path.join(root, ".worktrees", "live", "packages", "core"), { recursive: true });
  await writeFile(path.join(root, ".worktrees", "live", ".git"), `gitdir: ${worktreeGitDir}\n`);
  return root;
}

describe("sessions.timeline touched files", () => {
  beforeEach(() => clearRepoCache());

  async function touchedFiles(touched: readonly Touch[]) {
    await writeTranscript(LIVE, ".claude", touched);
    const result = await timeline(LIVE);
    if (result.status !== "ok") throw new Error("expected a timeline");
    return result.touchedFiles;
  }

  it("maps a live worktree's path to its repo-relative node id and codewatch link", async () => {
    const repo = await fakeRepo();
    const live = path.join(repo, ".worktrees", "live", "packages", "core", "index.ts");

    const [file] = await touchedFiles([live]);

    expect(file).toEqual({
      touchPath: live,
      ref: "file:widget/packages/core/index.ts",
      repo: "widget",
      path: "packages/core/index.ts",
      nodeId: "packages/core/index.ts",
      href: `${CODEWATCH}#/node/packages%2Fcore%2Findex.ts`,
    });
  });

  it("strips the worktree prefix from a deleted worktree's path", async () => {
    const repo = await fakeRepo();

    const [file] = await touchedFiles([path.join(repo, ".worktrees", "gone", "scripts", "gen.mjs")]);

    expect(file).toMatchObject({ repo: "widget", nodeId: "scripts/gen.mjs", href: `${CODEWATCH}#/node/scripts%2Fgen.mjs` });
  });

  it("strips a leaked worktree prefix from a stored file ref", async () => {
    const [file] = await touchedFiles(["file:widget/.worktrees/old/src/b.ts"]);

    expect(file).toMatchObject({ ref: "file:widget/src/b.ts", repo: "widget", nodeId: "src/b.ts" });
  });

  it("leaves a path outside any repo unmapped, as plain text", async () => {
    // Not under the temp dir: a real repo there or above it would rightly claim the path.
    const outside = "/outside-any-repo/notes/plan.md";

    const [file] = await touchedFiles([outside]);

    expect(file).toEqual({ touchPath: outside, ref: `file:${outside}`, repo: null, path: outside, nodeId: null, href: null });
  });

  it("lists a path read and edited in one session once", async () => {
    const repo = await fakeRepo();
    const live = path.join(repo, ".worktrees", "live", "packages", "core", "index.ts");

    const files = await touchedFiles([{ tool: "Read", file: live }, live]);

    expect(files.map((file) => file.nodeId)).toEqual(["packages/core/index.ts"]);
  });
});

describe("task links through ran edges", () => {
  async function seedRan(edges: { sessionId: string; taskId: string; expired?: boolean }[]): Promise<void> {
    await seedGraph();
    const graph = openSessionGraph(graphPath);
    try {
      for (const { sessionId, taskId, expired } of edges) {
        graph.edges.assert({ sourceRef: `session:${sessionId}`, relation: "ran", targetRef: `task:${taskId}` });
        if (expired) graph.edges.expire(`session:${sessionId}`, "ran", `task:${taskId}`);
      }
    } finally {
      graph.db.close();
    }
  }

  const forTask = async (taskId: string) => (await sessionsForTask(source(), taskId, 50)).sessions.map((s) => s.sessionId);

  it("finds a session linked to the task only by a ran edge", async () => {
    await seedRan([{ sessionId: OLDER, taskId: "XY-2" }]);

    expect(await forTask("XY-2")).toEqual([OLDER]);
  });

  it("ignores an expired ran edge", async () => {
    await seedRan([{ sessionId: OLDER, taskId: "XY-2", expired: true }]);

    expect(await forTask("XY-2")).toEqual([]);
  });

  it("lists a session with both an origin id and a ran edge once, newest first", async () => {
    await seedRan([{ sessionId: FINISHED, taskId: "XY-1" }, { sessionId: OLDER, taskId: "XY-1" }]);

    expect(await forTask("XY-1")).toEqual([FINISHED, OLDER]);
  });

  it("adds an edge-only task to the sessions.list row taskIds", async () => {
    await seedRan([{ sessionId: FINISHED, taskId: "XY-2" }]);

    const row = (await list()).sessions.find((s) => s.sessionId === FINISHED);

    expect(row?.taskIds).toEqual(["XY-1", "XY-2"]);
  });
});
