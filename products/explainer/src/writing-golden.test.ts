import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySeededEdit, parseWritingCheck, scoreWriting, WRITING_CHECK_FILE, type BucketName, type WritingBeat, type WritingMetric } from "@titan-design/prose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runEvalCli } from "./eval-cli.js";
import { migrateSpike } from "./migrate.js";
import { useReportOnlyGate } from "./writing-gate-fixtures.test-helpers.js";

interface ScriptGolden {
  words: number;
  bucket: BucketName;
  rows: Record<WritingMetric, { value: number | null; outOfBand: boolean }>;
}

// The calibrated rows alone: the prose package tests the writing gate rows (TP-5721), the clean script and its seeds.
useReportOnlyGate();

const fixture = (path: string): string => readFileSync(new URL(`../fixtures/${path}`, import.meta.url), "utf8");
const golden: { ours: Record<string, ScriptGolden> } = JSON.parse(fixture("writing-check/golden.json"));
const table = parseWritingCheck(readFileSync(WRITING_CHECK_FILE, "utf8"));
const cleanScript: { beats: WritingBeat[] } = JSON.parse(fixture("../../../packages/prose/src/fixtures/writing-check/clean.script.json"));
const cleanBeats = cleanScript.beats;
const oursBeats: Record<string, WritingBeat[]> = {
  "pipeline-explainer": migrateSpike(JSON.parse(fixture("spike/pipeline-explainer/script.json"))).beats,
  "redesign-explainer-v4": migrateSpike(JSON.parse(fixture("spike/redesign-explainer-v4/script-full.json"))).beats,
};

const round2 = (value: number | null): number | null => (value === null ? null : Math.round(value * 100) / 100);
const judged = (status: string): boolean => status === "gate" || status === "warning";
/** What a row's verdict must be, given only its status from the table and whether its value left the band. */
const expectedVerdict = (status: string, outOfBand: boolean): string => (judged(status) ? (outOfBand ? "fail" : "pass") : "not-judged");

describe("the in-repo ours fixtures", () => {
  it.each(Object.keys(oursBeats))("%s keeps its pinned values and the verdict its status table gives", (name) => {
    const expected = golden.ours[name]!;

    const report = scoreWriting(oursBeats[name]!, table);

    expect(report.bucket).toBe(expected.bucket);
    expect(report.words).toBe(expected.words);
    for (const { metric, status, verdict, value } of report.rows) {
      expect(round2(value), metric).toBe(expected.rows[metric].value);
      expect(verdict, metric).toBe(expectedVerdict(status, expected.rows[metric].outOfBand));
    }
    const gateBreach = report.rows.some((candidate) => candidate.status === "gate" && expected.rows[candidate.metric].outOfBand);
    expect(report.verdict.pass).toBe(!gateBreach);
  });
});

describe("explainer eval writing on a seeded script", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "writing-golden-"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });
  afterEach(() => vi.restoreAllMocks());

  const exitFor = (beats: readonly WritingBeat[]): Promise<number> => {
    const script = join(dir, "script.txt");
    writeFileSync(script, beats.map((beat) => beat.spoken).join("\n"));
    return runEvalCli(["eval", "writing", script, "--format", "text"]);
  };

  it("exits 0 for the clean script and 1 once the gate row's seed is added", async () => {
    const seeded = applySeededEdit(cleanBeats, "verbless-no", 4);

    expect(await exitFor(cleanBeats)).toBe(0);
    expect(await exitFor(seeded)).toBe(1);
  });
});
