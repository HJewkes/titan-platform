import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWritingCheck, WRITING_BUCKETS, WRITING_CHECK_FILE, WRITING_METRICS, type WritingStatus } from "@titan-design/prose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runEvalCli } from "./eval-cli.js";
import { scriptWith } from "./script-fixtures.test-helpers.js";
import { useReportOnlyGate } from "./writing-gate-fixtures.test-helpers.js";

// The calibrated rows alone: the prose package tests the writing gate rows (TP-5721).
useReportOnlyGate();

const SHIPPED = readFileSync(WRITING_CHECK_FILE, "utf8");
/** The writing gate's rows in every report: five gate rows and seven text hallmarks. */
const GATE_ROWS = 12;
const CLEAN_LINE = "The parser reads each record and hands it to the queue for the next worker.";

/** The shipped table with one row's status forced at every length, so a recalibration cannot move these tests. */
function tableWith(statuses: Partial<Record<(typeof WRITING_METRICS)[number], WritingStatus>>) {
  const table = parseWritingCheck(SHIPPED);
  for (const metric of WRITING_METRICS) {
    for (const { name } of WRITING_BUCKETS) table.statusByBucket[metric][name] = statuses[metric] ?? "report-only";
  }
  return table;
}

const cleanLines = (count: number): string[] => Array.from({ length: count }, () => CLEAN_LINE);

describe("explainer eval writing", () => {
  let dir: string;
  let printed: string[];
  const write = (name: string, value: string): string => {
    const path = join(dir, name);
    writeFileSync(path, value);
    return path;
  };
  const tableFile = (statuses: Parameters<typeof tableWith>[0]): string => write("table.json", JSON.stringify(tableWith(statuses)));
  const failing = (): string => write("script.txt", [...cleanLines(16), "The loader stops here with no file on disk."].join("\n"));
  const output = (): string => printed.join("\n");

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "writing-check-"));
    printed = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void printed.push(line));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("exits 1 only when a gate row fails: the same breach on a warning or report-only row exits 0", async () => {
    const script = failing();
    const run = (status: WritingStatus) => runEvalCli(["eval", "writing", script, "--format", "text", "--table", tableFile({ "neg-synthetic": status })]);

    expect(await run("gate")).toBe(1);
    expect(await run("warning")).toBe(0);
    expect(await run("report-only")).toBe(0);
    expect(await run("drop")).toBe(0);
  });

  it("reports a 120-word script and never fails it, and says why", async () => {
    const script = write("short.txt", [...cleanLines(8), "It has no cache."].join("\n"));

    const code = await runEvalCli(["eval", "writing", script, "--format", "text", "--table", tableFile({ "neg-synthetic": "gate" })]);

    expect(code).toBe(0);
    expect(output()).toContain("under 150 words: every row is reported only and none can fail");
    expect(output()).not.toContain("FAIL");
  });

  it("reads text format as one beat per line, naming each beat by its line", async () => {
    const script = write("script.txt", `${cleanLines(16).join("\n")}\n\nThe loader stops here with no file on disk.\n`);

    await runEvalCli(["eval", "writing", script, "--format", "text", "--json", "--table", tableFile({ "neg-synthetic": "gate" })]);

    const report = JSON.parse(output());
    expect(report.rows.find((candidate: { metric: string }) => candidate.metric === "neg-synthetic").spans).toEqual([{ beat: "line-18", text: "no file" }]);
  });

  it("states in the header that the human reference is speech transcripts, and prints the verdict with its exit code", async () => {
    await runEvalCli(["eval", "writing", failing(), "--format", "text", "--table", tableFile({ "neg-synthetic": "gate", triads: "warning", lets: "drop" })]);

    const [header] = output().split("\n");
    expect(header).toContain("human reference: speech transcripts, not written scripts");
    expect(output()).toContain("verdict: FAIL (1 gate row), 0 warnings, 24 report-only; exit 1");
    expect(output()).toMatch(/lets\s+dropped$/m);
    expect(output()).toMatch(/adjacent-delta\s+0\.\d\d\s+0\.55-3\s/);
  });

  it("prints a percentile, with its n only when under 20 held-out windows stand behind it", async () => {
    await runEvalCli(["eval", "writing", write("clean.txt", cleanLines(14).join("\n")), "--format", "text", "--table", tableFile({})]);

    expect(output()).toMatch(/^\s*\S*\s*triads\s+\S+\s+\S+\s+p\d+ n=15\s/m);
    expect(output()).toMatch(/^\s*\S*\s*phrases\s+\S+\s+\S+\s+p\d+\s+report/m);
  });

  it("reads a script/v1 file by default", async () => {
    const code = await runEvalCli(["eval", "writing", write("script.json", JSON.stringify(scriptWith())), "--table", tableFile({})]);

    expect(code).toBe(0);
    expect(output()).toContain("verdict: report only, under 150 words; exit 0");
  });

  it("writes nothing without --bench", async () => {
    const script = failing();
    const table = tableFile({});

    await runEvalCli(["eval", "writing", script, "--format", "text", "--table", table]);

    expect(readdirSync(dir).sort()).toEqual(["script.txt", "table.json"]);
  });

  it("appends one row per metric and a run record under --bench, keyed to the table", async () => {
    const times = [new Date("2026-10-13T10:00:00.000Z"), new Date("2026-10-13T10:00:02.000Z")];
    const bench = join(dir, "bench");

    await runEvalCli(["eval", "writing", failing(), "--format", "text", "--table", tableFile({ "neg-synthetic": "gate" }), "--bench", bench, "--config", "tour/writing"], { now: () => times.shift() ?? new Date(0) });

    const rows = readFileSync(join(bench, "evals/structure.tsv"), "utf8").trimEnd().split("\n").slice(1);
    expect(rows).toHaveLength(WRITING_METRICS.length + GATE_ROWS);
    expect(rows).toContainEqual(expect.stringMatching(/\twriting:neg-synthetic\theuristic\terror\t[\d.]+\t2\.5\tfalse\tline-17$/));
    expect(JSON.parse(readFileSync(join(bench, "evals/runs.jsonl"), "utf8"))).toMatchObject({ config_id: "tour/writing", eval_id: "writing-check", usd: 0, wall_s: 2 });
  });

  it.each([
    ["an unknown format", ["--format", "docx"]],
    ["--bench without --config", ["--format", "text", "--bench", "bench"]],
  ])("exits 2 on %s", async (_name, extra) => {
    expect(await runEvalCli(["eval", "writing", failing(), ...extra])).toBe(2);
  });

  it("exits 2 on a missing script and writes nothing", async () => {
    const code = await runEvalCli(["eval", "writing", join(dir, "absent.json"), "--bench", join(dir, "bench"), "--config", "c"]);

    expect(code).toBe(2);
    expect(existsSync(join(dir, "bench"))).toBe(false);
  });
});
