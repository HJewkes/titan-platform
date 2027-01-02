import { appendFileSync, mkdtempSync, promises, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DiscoveredTranscript } from "@titan-design/session-read";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSessionGraph, type SessionGraph } from "./graph.js";
import { indexTranscript, refreshCorpus } from "./refresh.js";

/** One prompt, one Bash call and its result, as transcript lines. */
function exchange(n: number, command: string): string {
  const common = { sessionId: "a", cwd: "/synthetic", gitBranch: "main" };
  const ts = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, n, s)).toISOString();
  const toolUse = { type: "tool_use", id: `t-${n}`, name: "Bash", input: { command } };
  const result = { type: "tool_result", tool_use_id: toolUse.id, content: "ok" };
  const lines = [
    { ...common, type: "user", uuid: `u-${n}`, timestamp: ts(0), message: { role: "user", content: `prompt ${n}` } },
    { ...common, type: "assistant", uuid: `a-${n}`, timestamp: ts(1), requestId: `req-${n}`, message: { id: `m-${n}`, role: "assistant", model: "m", usage: { input_tokens: 3, output_tokens: 2 }, content: [toolUse] } },
    { ...common, type: "user", timestamp: ts(2), message: { role: "user", content: [result] } },
  ];
  return lines.map((line) => `${JSON.stringify(line)}\n`).join("");
}

const FIRST = [0, 1, 2, 3].map((n) => exchange(n, "ls")).join("");
const PUBLISH = exchange(4, "git commit -m synthetic") + exchange(5, "git push origin main");
const COUNTERS = "SELECT turn_count, commit_count, push_count, (SELECT COUNT(*) FROM fact) AS facts FROM session";

let dir: string;
let graphs: SessionGraph[];

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "titan-session-graph-interrupt-"));
  graphs = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const graph of graphs) graph.db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Aborts at the `abortAt`th await it sees: a finished `fs.stat`, or a yield. */
function abortAtAwait(abortAt: number) {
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
  return { signal: controller.signal, reach, restore: () => spy.mockRestore() };
}

type Change = "appended" | "rewritten";

/** Index a file, change it, index it again with an abort, then run a clean pass. */
async function countersAfterInterruption(change: Change, yields: boolean, abortAt: number) {
  const graph = openSessionGraph(":memory:");
  graphs.push(graph);
  const absolutePath = path.join(dir, "a.jsonl");
  const transcript: DiscoveredTranscript = { projectDir: "p", absolutePath, displayPath: absolutePath, subagentId: null, account: null };
  writeFileSync(absolutePath, FIRST);
  await refreshCorpus(graph, [transcript]);
  if (change === "appended") appendFileSync(absolutePath, PUBLISH);
  else writeFileSync(absolutePath, PUBLISH);

  const { signal, reach, restore } = abortAtAwait(abortAt);
  const yieldPoint = yields ? async () => reach() : undefined;
  await indexTranscript(graph, transcript, { signal, yieldPoint }).catch((err: unknown) => {
    if (err !== signal.reason) throw err;
  });
  restore();
  await refreshCorpus(graph, [transcript]);
  return { counters: graph.db.prepare(COUNTERS).all(), aborted: signal.aborted };
}

const EXPECTED = {
  appended: [{ turn_count: 6, commit_count: 1, push_count: 1, facts: 18 }],
  rewritten: [{ turn_count: 2, commit_count: 1, push_count: 1, facts: 6 }],
};

describe("indexTranscript interrupted at an await (TP-7240)", () => {
  it.each([
    ["appended", "without yielding", false],
    ["appended", "while yielding", true],
    ["rewritten", "without yielding", false],
    ["rewritten", "while yielding", true],
  ] as const)("a clean second pass over a transcript %s %s counts the session once, whichever await the abort hit", async (change, _label, yields) => {
    let abortAt = 1;
    for (let aborted = true; aborted; abortAt += 1) {
      const outcome = await countersAfterInterruption(change, yields, abortAt);
      expect(outcome.counters).toEqual(EXPECTED[change]);
      aborted = outcome.aborted;
    }
    expect(abortAt).toBeGreaterThan(yields ? 5 : 3);
  });
});
