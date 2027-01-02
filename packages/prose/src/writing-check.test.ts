import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WRITING_METRICS } from "./lint-writing.js";
import { formatWritingReport } from "./writing-check-format.js";
import { overrideWritingGatePolicy } from "./writing-gate-policy.js";
import { parseWritingCheck, type BucketName } from "./writing-calibrate.js";
import { scoreWriting, type WritingBeat } from "./writing-check.js";
import type { WritingStatus } from "./writing-status.js";
import { WRITING_CHECK_FILE } from "./writing-statuses.js";
import { shippedGatePolicy, useReportOnlyGate } from "./writing-gate-fixtures.test-helpers.js";

// The calibrated rows alone: the writing gate rows (TP-5721) have tests of their own in writing-gate.test.ts.
useReportOnlyGate();

const SHIPPED = readFileSync(WRITING_CHECK_FILE, "utf8");
const BUCKETS: readonly BucketName[] = ["150-299", "300-599", "600-1199", "1200+", "full"];
const CLEAN_LINE = "The parser reads each record and hands it to the queue for the next worker.";

/** The shipped table with one row's status forced at every length, so a recalibration cannot move these tests. */
function tableWith(statuses: Partial<Record<(typeof WRITING_METRICS)[number], WritingStatus>>) {
  const table = parseWritingCheck(SHIPPED);
  for (const metric of WRITING_METRICS) {
    for (const bucket of BUCKETS) table.statusByBucket[metric][bucket] = statuses[metric] ?? "report-only";
  }
  return table;
}

const beatsOf = (lines: readonly string[]): WritingBeat[] => lines.map((spoken, i) => ({ id: `b${i + 1}`, spoken }));
const cleanLines = (count: number): string[] => Array.from({ length: count }, () => CLEAN_LINE);
const row = (report: ReturnType<typeof scoreWriting>, metric: (typeof WRITING_METRICS)[number]) => report.rows.find((candidate) => candidate.metric === metric)!;

describe("scoreWriting", () => {
  it("reports neg-synthetic FAIL with its span when a 250-word script says \"no file\"", () => {
    const beats = beatsOf([...cleanLines(16), "The loader stops here with no file on disk."]);

    const report = scoreWriting(beats, tableWith({ "neg-synthetic": "gate" }));

    expect(row(report, "neg-synthetic")).toMatchObject({ status: "gate", verdict: "fail", spans: [{ beat: "b17", text: "no file" }] });
  });

  it("finds up to three separate spans, one per hit, across beats", () => {
    const hits = ["It has no cache and no queue.", "It reads only the log.", "Nor does it retry and neither does the proxy."];
    const beats = beatsOf([...cleanLines(16), ...hits]);

    const report = scoreWriting(beats, tableWith({ "neg-synthetic": "warning" }));

    expect(row(report, "neg-synthetic").spans).toEqual([{ beat: "b17", text: "no cache" }, { beat: "b17", text: "no queue" }, { beat: "b19", text: "Nor" }]);
  });

  it("picks the row's status from the script's own length bucket", () => {
    const table = tableWith({});
    table.statusByBucket.triads["150-299"] = "gate";
    table.statusByBucket.triads["300-599"] = "drop";

    const short = scoreWriting(beatsOf(cleanLines(14)), table);
    const longer = scoreWriting(beatsOf(cleanLines(30)), table);

    expect(short.bucket).toBe("150-299");
    expect(row(short, "triads").status).toBe("gate");
    expect(longer.bucket).toBe("300-599");
    expect(row(longer, "triads").status).toBe("drop");
  });

  it("does not fail a gate row the text cannot carry, and counts it as unmeasured", () => {
    const unpunctuated = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");

    const report = scoreWriting(beatsOf([unpunctuated]), tableWith({ triads: "gate" }));

    expect(row(report, "triads").verdict).toBe("unmeasured");
    expect(report.verdict).toMatchObject({ pass: true, gatesUnmeasured: 1 });
  });

  it("fails a flat script on adjacent-delta in the rhythm group, as a shape with no span to quote", () => {
    const report = scoreWriting(beatsOf(cleanLines(14)), tableWith({ "adjacent-delta": "warning" }));

    expect(row(report, "adjacent-delta")).toMatchObject({ dimension: "rhythm", value: 0, status: "warning", verdict: "fail", spans: [] });
    expect(report.verdict).toMatchObject({ pass: true, warnings: 1 });
  });

  it("passes adjacent-delta on a script whose sentence lengths step around", () => {
    const steps = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? CLEAN_LINE : "It stops."));

    const report = scoreWriting(beatsOf([...steps, ...steps]), tableWith({ "adjacent-delta": "warning" }));

    expect(row(report, "adjacent-delta").verdict).toBe("pass");
  });

  it("places every writing metric in a dimension exactly once", () => {
    const report = scoreWriting(beatsOf(cleanLines(14)), tableWith({}));

    expect(report.rows.map((candidate) => candidate.metric).sort()).toEqual([...WRITING_METRICS].sort());
  });
});

describe("human standing", () => {
  const LINEAR = Array.from({ length: 21 }, (_, i) => i);
  const standing = (curve: number[], lines: readonly string[] = cleanLines(14)) => {
    const table = tableWith({});
    table.humanQuantiles["neg-synthetic"]["150-299"] = { n: 40, clusters: 9, values: curve };
    return row(scoreWriting(beatsOf(lines), table), "neg-synthetic");
  };

  it("reads a value back through the quantile curve", () => {
    const { value, human } = standing(LINEAR, [...cleanLines(13), "The loader stops here with no file on disk."]);

    expect(human?.percentile).toBe(Math.round(5 * (value ?? 0)));
  });

  it("gives a two-sided row a percentile too, and keeps its band's flag rate beside it", () => {
    const table = tableWith({});
    table.rows.numbers["150-299"].fpr_heldout = { ...table.rows.numbers["150-299"].fpr_heldout, point: 0.6, n: 100 };
    table.humanQuantiles.numbers["150-299"] = { n: 100, clusters: 9, values: LINEAR.map((n) => n - 100) };

    expect(row(scoreWriting(beatsOf(cleanLines(14)), table), "numbers").human).toEqual({ flaggedShare: 0.6, windows: 100, percentile: 100 });
  });

  it("puts a value above every human window at p100 and one below them all at p0", () => {
    expect(standing(LINEAR.map((n) => n - 100)).human?.percentile).toBe(100);
    expect(standing(LINEAR.map((n) => n + 1)).human?.percentile).toBe(0);
  });

  it("gives a 0 on a row most humans score 0 on the share of humans at 0, not p0", () => {
    const mostlyZero = [...Array.from({ length: 18 }, () => 0), 1, 2, 3];

    expect(standing(mostlyZero).human?.percentile).toBe(85);
  });
});

describe("hallmark quotes in the report", () => {
  const withLine = (line: string): WritingBeat[] => beatsOf([CLEAN_LINE, CLEAN_LINE, line, ...cleanLines(14)]);
  const report = (line: string) => scoreWriting(withLine(line), tableWith({}));
  const gateRow = (scored: ReturnType<typeof scoreWriting>, id: string) => scored.gate.find((candidate) => candidate.id === id)!;
  const printed = (scored: ReturnType<typeof scoreWriting>): string => formatWritingReport(scored, { script: "script.txt", tableSha: "abc" });
  const lineOf = (text: string, id: string): string => text.split("\n").find((line) => line.startsWith(id))!;

  beforeAll(() => overrideWritingGatePolicy(shippedGatePolicy()));
  afterAll(() => {
    const policy = shippedGatePolicy();
    for (const rows of [policy.gate, policy.hallmarks]) for (const rule of Object.values(rows)) rule.severity = "report-only";
    overrideWritingGatePolicy(policy);
  });

  it("prints a failing label-first row with the sentence and its beat", () => {
    const scored = report("The fix is a smaller batch.");

    expect(gateRow(scored, "hallmark:label-first").spans).toEqual([{ beat: "b3", text: "The fix is a smaller batch." }]);
    expect(lineOf(printed(scored), "hallmark:label-first")).toContain(`"The fix is a smaller batch." (b3)`);
  });

  it("prints a failing colon-tricolon row with its sentence", () => {
    const scored = report("The record carries three fields: the key, the value, and the tag.");

    expect(lineOf(printed(scored), "hallmark:colon-tricolon")).toContain(`"The record carries three fields: the key, the value, and the tag." (b3)`);
  });

  it("prints no sentences on a passing row", () => {
    const scored = report(CLEAN_LINE);

    expect(gateRow(scored, "hallmark:label-first")).toMatchObject({ pass: true, spans: [] });
    expect(lineOf(printed(scored), "hallmark:label-first")).not.toContain('"');
  });

  it("keeps at most three sentences per row", () => {
    const line = "The fix is one. The key is two. The answer is three. The trick is four.";

    expect(gateRow(report(line), "hallmark:label-first").spans).toHaveLength(3);
  });

  it("carries the spans in the JSON report", () => {
    const scored = report("The fix is a smaller batch.");

    const json = JSON.parse(JSON.stringify(scored));

    expect(json.gate.find((candidate: { id: string }) => candidate.id === "hallmark:label-first").spans).toEqual([{ beat: "b3", text: "The fix is a smaller batch." }]);
  });

  it("clears the spans under the minimum words", () => {
    const scored = scoreWriting(beatsOf(["The fix is a smaller batch."]), tableWith({}));

    expect(gateRow(scored, "hallmark:label-first")).toMatchObject({ pass: true, spans: [] });
  });
});
