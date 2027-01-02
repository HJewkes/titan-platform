import { appendFileSync, mkdtempSync, promises, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DiscoveredTranscript } from "@titan-design/session-read";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSessionGraph, type SessionGraph } from "./graph.js";
import { syncPrices, type PriceInput } from "./prices.js";
import { indexTranscript, refreshCorpus } from "./refresh.js";

const EXCHANGES = 400;

function exchange(sessionId: string, n: number): unknown[] {
  const ts = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n * 3 + s)).toISOString();
  const common = { sessionId, cwd: "/synthetic", gitBranch: "main" };
  const toolUse = { type: "tool_use", id: `t-${sessionId}-${n}`, name: "Edit", input: { file_path: `/synthetic/f${n % 7}.ts` } };
  return [
    { ...common, type: "user", uuid: `u-${sessionId}-${n}`, timestamp: ts(0), message: { role: "user", content: `prompt ${n}` } },
    { ...common, type: "assistant", uuid: `a-${sessionId}-${n}`, timestamp: ts(1), requestId: `req-${sessionId}-${n}`, message: { id: `m-${sessionId}-${n}`, role: "assistant", model: "m", usage: { input_tokens: 3, output_tokens: 2 }, content: [toolUse] } },
    { ...common, type: "user", timestamp: ts(2), message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUse.id, content: "ok" }] } },
  ];
}

let dir: string;
let graphs: SessionGraph[];

function writeTranscript(sessionId: string, exchanges: number): DiscoveredTranscript {
  const absolutePath = path.join(dir, `${sessionId}.jsonl`);
  const lines = Array.from({ length: exchanges }, (_, n) => exchange(sessionId, n)).flat();
  writeFileSync(absolutePath, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  return { projectDir: "p", absolutePath, displayPath: absolutePath, subagentId: null, account: null };
}

function openGraph(): SessionGraph {
  const graph = openSessionGraph(":memory:");
  graphs.push(graph);
  return graph;
}

const CLOCK_COLUMNS = new Set(["t_indexed", "t_created", "applied_at", "last_indexed_at", "created_at"]);

/** Every table, rows in rowid order, minus the wall-clock audit columns that differ between passes by construction. */
function dumpAll(graph: SessionGraph): Record<string, string> {
  const tables = graph.db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
  const strip = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([key]) => !CLOCK_COLUMNS.has(key)));
  const rows = (name: string) => graph.db.prepare<[], Record<string, unknown>>(`SELECT * FROM "${name}"`).all();
  return Object.fromEntries(tables.map(({ name }) => [name, JSON.stringify(rows(name).map(strip))]));
}

const count = (graph: SessionGraph, sql: string): number => graph.db.prepare<[], { n: number }>(sql).get()?.n ?? 0;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "titan-session-graph-yield-"));
  graphs = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const graph of graphs) graph.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("refreshCorpus with a yieldPoint (TP-4175)", () => {
  it("leaves the same graph as a pass that never yields", async () => {
    const transcripts = [writeTranscript("big", EXCHANGES), writeTranscript("small", 3)];
    const plain = openGraph();
    const yielding = openGraph();
    let yields = 0;

    await refreshCorpus(plain, transcripts, { full: true });
    await refreshCorpus(yielding, transcripts, { full: true, yieldPoint: async () => void (yields += 1) });

    expect(dumpAll(yielding)).toEqual(dumpAll(plain));
    expect(count(plain, "SELECT COUNT(*) AS n FROM fact")).toBeGreaterThan(1_000);
    expect(yields).toBeGreaterThan(0);
  });

  it("yields between bounded steps inside one transcript's delta", async () => {
    const graph = openGraph();
    const factsAtYield: number[] = [];

    await indexTranscript(graph, writeTranscript("big", EXCHANGES), {
      yieldPoint: async () => void factsAtYield.push(count(graph, "SELECT COUNT(*) AS n FROM fact")),
    });

    const total = count(graph, "SELECT COUNT(*) AS n FROM fact");
    expect(new Set(factsAtYield.filter((n) => n < total)).size).toBeGreaterThanOrEqual(2);
  });

  it("rolls a delta back whole when its yield throws, leaving the watermark where it was", async () => {
    const graph = openGraph();
    const transcript = writeTranscript("big", EXCHANGES);
    let calls = 0;
    const abort = async () => {
      calls += 1;
      if (calls === 2) throw new Error("shutdown");
    };

    const outcome = await indexTranscript(graph, transcript, { yieldPoint: abort }).catch((err: unknown) => err);

    expect(outcome).toEqual(new Error("shutdown"));

    expect(graph.db.inTransaction).toBe(false);
    expect(count(graph, "SELECT COUNT(*) AS n FROM fact")).toBe(0);
    expect(graph.transcripts.get(transcript.displayPath)?.lastOffset).toBe(0);
  });

  it("yields between sessions of the rollup and finishes every session when that yield throws", async () => {
    const graph = openGraph();
    const transcripts = ["a", "b", "c"].map((id) => writeTranscript(id, 2));
    const ended = () => count(graph, "SELECT COUNT(*) AS n FROM turn WHERE ended_at IS NOT NULL");
    const abortMidRollup = async () => {
      const n = ended();
      if (n > 0 && n < 6) throw new Error("shutdown");
    };

    const outcome = await refreshCorpus(graph, transcripts, { yieldPoint: abortMidRollup }).catch((err: unknown) => err);

    expect(outcome).toEqual(new Error("shutdown"));

    expect(count(graph, "SELECT COUNT(*) AS n FROM turn WHERE ended_at IS NULL")).toBe(0);
    expect(ended()).toBe(6);
  });
});

describe("refreshCorpus with a signal (TP-7240)", () => {
  const RESOLVERS = {
    resolveOrigins: () => ({ origins: { a: { originSystem: "synthetic" } } }),
    resolvePrs: () => new Map([["pr:acme/demo#7", { state: "closed" }]]),
    resolveTasks: () => new Map([["AL-1", { title: "synthetic" }]]),
  };

  it.each(["resolveOrigins", "resolvePrs", "resolveTasks"] as const)("writes nothing after the signal aborts inside %s", async (name) => {
    const graph = openGraph();
    graph.db.exec("INSERT INTO pr (pr_ref, number, repo) VALUES ('pr:acme/demo#7', 7, 'acme/demo')");
    const controller = new AbortController();
    const lost = new Error("lock lost");
    const changes = () => count(graph, "SELECT total_changes() AS n");
    let changesAtAbort = -1;
    const abortInside = async () => {
      changesAtAbort = changes();
      controller.abort(lost);
      return RESOLVERS[name]();
    };

    const outcome = await refreshCorpus(graph, [writeTranscript("a", 2)], { ...RESOLVERS, [name]: abortInside, signal: controller.signal }).catch((err: unknown) => err);

    expect(changes()).toBe(changesAtAbort);
    expect(outcome).toBe(lost);
  });
});

function publishExchange(sessionId: string, command: string, n: number): unknown[] {
  const common = { sessionId, cwd: "/synthetic", gitBranch: "main" };
  const toolUse = { type: "tool_use", id: `p-${n}`, name: "Bash", input: { command } };
  const result = { type: "tool_result", tool_use_id: toolUse.id, content: "[main abc1234] synthetic" };
  return [
    { ...common, type: "user", uuid: `pu-${n}`, timestamp: `2026-01-02T00:0${n}:00.000Z`, message: { role: "user", content: `publish ${n}` } },
    { ...common, type: "assistant", uuid: `pa-${n}`, timestamp: `2026-01-02T00:0${n}:01.000Z`, requestId: `preq-${n}`, message: { id: `pm-${n}`, role: "assistant", model: "m", usage: { input_tokens: 3, output_tokens: 2 }, content: [toolUse] } },
    { ...common, type: "user", timestamp: `2026-01-02T00:0${n}:02.000Z`, message: { role: "user", content: [result] } },
  ];
}

const PUBLISHED = [publishExchange("a", "git commit -m synthetic", 1), publishExchange("a", "git push origin main", 2)]
  .flat().map((line) => `${JSON.stringify(line)}\n`).join("");

describe("indexTranscript interrupted at an await (TP-7240)", () => {
  const SESSION = "SELECT turn_count, commit_count, push_count, (SELECT COUNT(*) FROM fact) AS facts FROM session";

  /** Index, change the file, then index again, aborting at the `abortAt`th file stat or yield. */
  async function interruptedGraph(change: "appended" | "rewritten", yields: boolean, abortAt: number) {
    const graph = openGraph();
    const transcript = writeTranscript("a", 4);
    await refreshCorpus(graph, [transcript]);
    if (change === "rewritten") writeTranscript("a", 1);
    appendFileSync(transcript.absolutePath, PUBLISHED);
    const controller = new AbortController();
    let awaits = 0;
    const reach = () => {
      awaits += 1;
      if (awaits === abortAt) controller.abort(new Error("lock lost"));
    };
    const stat = promises.stat.bind(promises);
    const spy = vi.spyOn(promises, "stat").mockImplementation(async (...args: Parameters<typeof stat>) => {
      const found = await stat(...args);
      reach();
      return found;
    });
    const yieldPoint = yields ? async () => reach() : undefined;
    await indexTranscript(graph, transcript, { signal: controller.signal, yieldPoint }).catch((err: unknown) => {
      if (err !== controller.signal.reason) throw err;
    });
    spy.mockRestore();
    await refreshCorpus(graph, [transcript]);
    return { graph, aborted: controller.signal.aborted };
  }

  it.each([
    ["appended", "without yielding", false],
    ["appended", "while yielding", true],
    ["rewritten", "without yielding", false],
    ["rewritten", "while yielding", true],
  ] as const)("a clean second pass over a transcript %s %s counts the session once, whichever await the abort hit", async (change, _label, yields) => {
    const { graph: uninterrupted } = await interruptedGraph(change, yields, Infinity);
    const expected = uninterrupted.db.prepare(SESSION).all();
    expect(expected).toEqual([change === "appended" ? { turn_count: 6, commit_count: 1, push_count: 1, facts: 18 } : { turn_count: 3, commit_count: 1, push_count: 1, facts: 9 }]);

    let abortAt = 1;
    for (; ; abortAt += 1) {
      const { graph, aborted } = await interruptedGraph(change, yields, abortAt);
      expect(graph.db.prepare(SESSION).all()).toEqual(expected);
      if (!aborted) break;
    }
    expect(abortAt).toBeGreaterThan(yields ? 4 : 2);
  });
});

const PRICE: PriceInput = { modelPrefix: "m", effectiveFrom: "2025-01-01", input: 5, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10, output: 25 };

/** One more response in the turn already open: no new prompt, so a rolled-up turn keeps its `ended_at`. */
function continueTurn(transcript: DiscoveredTranscript, sessionId: string): void {
  const line = {
    sessionId, cwd: "/synthetic", gitBranch: "main", type: "assistant", uuid: `a-${sessionId}-more`, timestamp: "2026-01-02T00:00:00.000Z",
    requestId: `req-${sessionId}-more`, message: { id: `m-${sessionId}-more`, role: "assistant", model: "m", usage: { input_tokens: 1000, output_tokens: 1000 }, content: [] },
  };
  appendFileSync(transcript.absolutePath, `${JSON.stringify(line)}\n`);
}

describe("session_cost after a pass stopped before its rollup (TP-6949)", () => {
  const usd = (graph: SessionGraph, table: "session_cost" | "request_cost"): number =>
    count(graph, `SELECT SUM(${table === "session_cost" ? "usd" : "cost_usd"}) AS n FROM ${table}`);

  async function rolledUpThenContinued() {
    const graph = openGraph();
    syncPrices(graph, [PRICE], { tableVersion: 1 });
    const transcript = writeTranscript("long", 2);
    await refreshCorpus(graph, [transcript]);
    continueTurn(transcript, "long");
    return { graph, transcript };
  }

  async function expectCurrentAfterCleanPass(graph: SessionGraph, transcript: DiscoveredTranscript) {
    syncPrices(graph, [PRICE], { tableVersion: 1 });
    await refreshCorpus(graph, [transcript]);

    expect(count(graph, "SELECT COUNT(*) AS n FROM request")).toBe(3);
    expect(usd(graph, "session_cost")).toBeCloseTo(usd(graph, "request_cost"), 12);
  }

  it("is current when a yield throws after the transcript committed", async () => {
    const { graph, transcript } = await rolledUpThenContinued();
    const abort = new Error("shutting down");
    const abortOnceCommitted = async () => {
      if (!graph.db.inTransaction) throw abort;
    };

    await expect(refreshCorpus(graph, [transcript], { yieldPoint: abortOnceCommitted })).rejects.toBe(abort);

    await expectCurrentAfterCleanPass(graph, transcript);
  });

  it("is current when the process dies after the transcript committed", async () => {
    const { graph, transcript } = await rolledUpThenContinued();

    await indexTranscript(graph, transcript);

    await expectCurrentAfterCleanPass(graph, transcript);
  });
});
