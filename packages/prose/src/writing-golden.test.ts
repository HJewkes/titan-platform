import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { WRITING_METRICS, type WritingMetric } from "./lint-writing.js";
import { parseWritingCheck, type BucketName } from "./writing-calibrate.js";
import { scoreWriting, type WritingBeat, type WritingReport } from "./writing-check.js";
import { useReportOnlyGate } from "./writing-gate-fixtures.test-helpers.js";
import { applySeededEdit, SEEDED_DOSES, SEEDED_EDIT_NAMES, SEEDED_ROW, type SeededDose, type SeededEdit } from "./writing-seeded-edits.js";
import { WRITING_CHECK_FILE } from "./writing-statuses.js";

interface RowGolden {
  value: number | null;
  outOfBand: boolean;
}
interface ScriptGolden {
  words: number;
  bucket: BucketName;
  rows: Record<WritingMetric, RowGolden>;
}
interface Golden {
  clean: ScriptGolden;
  seeded: Record<SeededEdit, { row: WritingMetric; doses: Record<string, { words: number; value: number | null; outOfBand: boolean }> }>;
}

// The calibrated rows alone: the writing gate rows (TP-5721) have tests of their own in writing-gate.test.ts.
useReportOnlyGate();

const fixture = (path: string): string => readFileSync(new URL(`./fixtures/writing-check/${path}`, import.meta.url), "utf8");
const golden: Golden = JSON.parse(fixture("golden.json"));
const table = parseWritingCheck(readFileSync(WRITING_CHECK_FILE, "utf8"));
const cleanScript: { beats: WritingBeat[] } = JSON.parse(fixture("clean.script.json"));
const cleanBeats = cleanScript.beats;

const row = (report: WritingReport, metric: WritingMetric) => report.rows.find((candidate) => candidate.metric === metric)!;
const round2 = (value: number | null): number | null => (value === null ? null : Math.round(value * 100) / 100);
const judged = (status: string): boolean => status === "gate" || status === "warning";
/** What a row's verdict must be, given only its status from the table and whether its value left the band. */
const expectedVerdict = (status: string, outOfBand: boolean): string => (judged(status) ? (outOfBand ? "fail" : "pass") : "not-judged");
const outOfBand = (report: WritingReport, metric: WritingMetric): boolean => {
  const { value, band } = row(report, metric);
  return value !== null && ((band.min !== undefined && value < band.min) || value > band.max);
};

describe("the clean synthetic script", () => {
  it("passes every gate and warning row and reports the golden values", () => {
    const report = scoreWriting(cleanBeats, table);

    expect(report.bucket).toBe(golden.clean.bucket);
    expect(report.words).toBe(golden.clean.words);
    for (const { metric, status, verdict, value } of report.rows) {
      expect(round2(value), metric).toBe(golden.clean.rows[metric].value);
      expect(verdict, metric).toBe(expectedVerdict(status, golden.clean.rows[metric].outOfBand));
      if (judged(status)) expect(verdict, `${metric} is ${status}`).toBe("pass");
    }
    expect(report.verdict).toMatchObject({ pass: true, gateFails: 0, warnings: 0 });
  });
});

describe("seeded edits on the clean script", () => {
  const cases = SEEDED_EDIT_NAMES.flatMap((edit) => SEEDED_DOSES.map((dose): [SeededEdit, SeededDose] => [edit, dose]));

  it.each(cases)("%s at %i per 1k moves its own row to the golden value", (edit, dose) => {
    const expected = golden.seeded[edit].doses[String(dose)]!;

    const report = scoreWriting(applySeededEdit(cleanBeats, edit, dose), table);

    expect(SEEDED_ROW[edit]).toBe(golden.seeded[edit].row);
    expect(round2(row(report, SEEDED_ROW[edit]).value)).toBe(expected.value);
    expect(outOfBand(report, SEEDED_ROW[edit])).toBe(expected.outOfBand);
  });

  it.each(SEEDED_EDIT_NAMES)("%s at 4 per 1k flips its row on the row's own status", (edit) => {
    const report = scoreWriting(applySeededEdit(cleanBeats, edit, 4), table);

    const { status, verdict } = row(report, SEEDED_ROW[edit]);
    expect(verdict).toBe(expectedVerdict(status, true));
  });

  it("flips the verdict of a script in the gate bucket for each gate row's seed, and no other seed", () => {
    const gateMetrics = WRITING_METRICS.filter((metric) => table.statusByBucket[metric][golden.clean.bucket] === "gate");
    expect(gateMetrics.length).toBeGreaterThan(0);

    for (const edit of SEEDED_EDIT_NAMES) {
      const report = scoreWriting(applySeededEdit(cleanBeats, edit, 4), table);
      const seedsGate = gateMetrics.includes(SEEDED_ROW[edit]);
      expect(report.verdict.pass, edit).toBe(!seedsGate);
    }
  });
});
