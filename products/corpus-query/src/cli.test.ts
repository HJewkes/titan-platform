import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase } from "@titan-design/store-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./cli.js";
import { parseNumberFlag, RULES } from "./workflow/commands.js";
import { fakeJudges, fixture, SPEC, verdictData, WINS, type Behave } from "./workflow/fake-judges.test-helpers.js";
import { ask } from "./workflow/host.js";
import { runPaths } from "./workflow/run-dir.js";
import { writeCorpus } from "./synthetic-corpus.test-helpers.js";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

describe("corpus-query index", () => {
  it("indexes a corpus into the named database and prints counts", async () => {
    const corpus = writeCorpus([{ relPath: "solo/book_01/chapter_01.txt", title: "SO 1.1 - Hi", published: "2026-01-01", body: "One.\n\nTwo.\n" }]);
    cleanup = corpus.cleanup;
    const db = path.join(corpus.root, "..", `${path.basename(corpus.root)}.sqlite3`);
    const lines: string[] = [];

    const code = await runCli(["index", corpus.root, "--db", db], (l) => lines.push(l));

    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("documents 1, indexed 1");
    const opened = openDatabase(db, { readonly: true });
    expect(opened.prepare("SELECT paragraph_count AS n FROM chapter").get()).toEqual({ n: 2 });
    opened.close();
  });

  it("rejects an unknown layout with a usage exit code", async () => {
    const code = await runCli(["index", ".", "--layout", "nope"], () => undefined);

    expect(code).toBe(2);
  });
});

describe("corpus-query cost", () => {
  const costOf = async (runId: string, dataDir: string) => {
    const lines: string[] = [];
    const code = await runCli(["cost", runId, "--data-dir", dataDir], (l) => lines.push(l));
    return { code, out: lines.join("\n") };
  };

  function dataDirWith(rows?: object[]): string {
    const dir = mkdtempSync(path.join(tmpdir(), "cq-cost-"));
    cleanup = () => rmSync(dir, { recursive: true, force: true });
    const file = runPaths(dir, "run1").cost;
    mkdirSync(path.dirname(file), { recursive: true });
    if (rows) writeFileSync(file, JSON.stringify(rows));
    return dir;
  }

  const metered: Behave = (call, input) => {
    const { judged, candidates, rows } = verdictData(call.stage, input.prompt);
    const output = call.stage === "screen" ? { judged, candidates } : { judged, rows };
    const usage = { costUsd: 0.01, model: `claude-${call.model}-5-5`, inputTokens: 1000, cacheWrite1hTokens: 500 };
    return { ok: true, output: JSON.stringify(output), usage };
  };

  it("reports on a run the answer workflow wrote, against the baseline", async () => {
    const fx = fixture(WINS);
    cleanup = fx.cleanup;
    const { runnerFor } = fakeJudges({ behave: metered });
    const { runId } = await ask({ question: "List every trophy", corpus: fx.root, index: fx.index, spec: SPEC, batchTokens: 1, concurrency: 1 }, { dataDir: fx.dataDir, runnerFor });

    const { code, out } = await costOf(runId, fx.dataDir);

    expect(code).toBe(0);
    expect(out).toContain("screen (claude-haiku-5-5): 5 calls | input 5,000 | cache read - | cache write 5m - | cache write 1h 2,500");
    expect(out).toContain("confirm (claude-sonnet-5-5): 2 calls | input 2,000");
    expect(out).toContain("of $19.10 baseline");
  });

  it.each([
    ["an unknown stage", { stage: "grow", model: "claude-haiku-5-5", cliCostUsd: 0.01 }],
    ["no cliCostUsd", { stage: "screen", model: "claude-haiku-5-5", inputTokens: 1000 }],
  ])("fails instead of reporting on a row with %s", async (_, row) => {
    const dir = dataDirWith([row]);

    await expect(costOf("run1", dir)).rejects.toThrow(row.stage === "grow" ? "stage" : "cliCostUsd");
  });

  it("fails on a run with no cost.json instead of printing an empty report", async () => {
    const dir = dataDirWith();

    await expect(costOf("run1", dir)).rejects.toThrow("cost.json");
  });
});

describe("corpus-query hits", () => {
  const files = [{ relPath: "solo/book_01/chapter_01.txt", title: "SO 1.1 - Hi", published: "2026-01-01", body: "Quiet.\n\nThe brass bell rang twice.\n\nQuiet again.\n\nQuiet still.\n\nQuiet more.\n" }];

  async function indexed(): Promise<{ root: string; db: string }> {
    const corpus = writeCorpus(files);
    cleanup = corpus.cleanup;
    const db = path.join(corpus.root, "..", `${path.basename(corpus.root)}.sqlite3`);
    await runCli(["index", corpus.root, "--db", db], () => undefined);
    return { root: corpus.root, db };
  }

  it("prints ref, locator and context for each passage without any model", async () => {
    const { root, db } = await indexed();
    const lines: string[] = [];

    const code = await runCli(["hits", root, "--db", db, "--phrase", "brass bell"], (l) => lines.push(l));

    expect(code).toBe(0);
    expect(lines).toEqual(["SO 1.1 | p0-3 | Quiet. ¶ The brass bell rang twice. ¶ Quiet again. ¶ Quiet still."]);
  });

  it("prints counts only with --summary", async () => {
    const { root, db } = await indexed();
    const lines: string[] = [];

    await runCli(["hits", root, "--db", db, "--phrase", "brass bell", "--window", "0", "--summary"], (l) => lines.push(l));

    expect(lines).toEqual(["hit paragraphs 1, passages 1, chapters 1"]);
  });

  it("requires exactly one of --spec and --phrase", async () => {
    const { root, db } = await indexed();

    expect(await runCli(["hits", root, "--db", db], () => undefined)).toBe(2);
  });
});

describe("corpus-query ask flags", () => {
  const ask = (...flags: string[]) => {
    const lines: string[] = [];
    return runCli(["ask", "List every cup", "--corpus", ".", ...flags], (l) => lines.push(l)).then((code) => ({ code, out: lines.join("\n") }));
  };

  it.each([
    ["--rounds", "abc"], ["--rounds", ""], ["--rounds", "-1"], ["--rounds", "1.5"], ["--rounds", "11"], ["--rounds", "Infinity"],
    ["--concurrency", "0"], ["--concurrency", "2.5"], ["--concurrency", "33"], ["--concurrency", "NaN"],
    ["--budget-usd", "0"], ["--budget-usd", "-3"], ["--budget-usd", "Infinity"], ["--budget-usd", "1001"], ["--budget-usd", "three"],
  ])("rejects %s %s before any run starts, naming the flag", async (flag, value) => {
    const { code, out } = await ask(flag, value);

    expect(code).not.toBe(0);
    expect(out).toContain(flag);
  });

  it("accepts a fractional budget and zero rounds", () => {
    expect(parseNumberFlag(RULES.budgetUsd, "0.5")).toBe(0.5);
    expect(parseNumberFlag(RULES.rounds, "0")).toBe(0);
  });
});
