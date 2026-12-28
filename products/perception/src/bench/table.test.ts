import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defaultBenchDir, readRule, TableRule } from "./rules.js";
import { benchTable, readRun } from "./table.js";

const RULE: TableRule = { rows: [{ id: "E1", measurement: "End-of-turn recall", pipeline: "energy-endpointer", sets: ["turns"] }] };

function row(origin: "generated" | "human", clips: number) {
  return { set: "turns", origin, clips, endOfTurnRecall: 0.5, earlyCloses: 1, pauses: 2, latencyMs: { n: 1, p10: 10, p50: 20, p90: 30, p95: 31 }, wakesPerHour: 0 };
}

function writeRun(root: string, name: string, rows: unknown[], ids: string[], pipeline = "energy-endpointer", mode = "fast"): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const report = { pipeline, mode, machine: "linux-x64", gitSha: "a".repeat(40), manifestSha256: "b".repeat(64), hostRole: "server", rows };
  writeFileSync(join(dir, "report.json"), JSON.stringify(report));
  writeFileSync(join(dir, "clips.txt"), ids.map((id) => `${id}\n`).join(""));
  return dir;
}

const bodyRows = (markdown: string): string[] => markdown.split("\n").filter((l) => l.startsWith("| E1"));

describe("bench table", () => {
  it("gives a generated run and a human run over the same set two rows, each naming its own clips file", () => {
    const root = mkdtempSync(join(tmpdir(), "table-"));
    const generated = writeRun(root, "gen", [row("generated", 3)], ["turns/g1", "turns/g2", "turns/g3"]);
    const human = writeRun(root, "human", [row("human", 2)], ["turns/h1", "turns/h2"]);

    const lines = bodyRows(benchTable([readRun(generated), readRun(human)], RULE, join(root, "results.md")));

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/\| generated \| 3 \|.*\| gen\/clips\.txt \| server \|/);
    expect(lines[1]).toMatch(/\| human \| 2 \|.*\| human\/clips\.txt \| server \|/);
  });

  it("keeps the two origins of one run on separate rows", () => {
    const root = mkdtempSync(join(tmpdir(), "table-"));
    const both = writeRun(root, "both", [row("generated", 3), row("human", 2)], ["turns/g1", "turns/h1"]);

    const lines = bodyRows(benchTable([readRun(both)], RULE, join(root, "results.md")));

    expect(lines.map((l) => l.split(" | ").slice(4, 6))).toEqual([["generated", "3"], ["human", "2"]]);
  });

  it("refuses a run directory with no clips.txt", () => {
    const root = mkdtempSync(join(tmpdir(), "table-"));
    mkdirSync(join(root, "old"));

    expect(() => readRun(join(root, "old"))).toThrow(/has no clips\.txt/);
  });

  it("names a run row after every table row for its pipeline and set", () => {
    const root = mkdtempSync(join(tmpdir(), "table-"));
    const run = writeRun(root, "run", [row("generated", 3)], ["turns/g1"]);
    const rule: TableRule = { rows: [RULE.rows[0]!, { id: "E4", measurement: "Signed latency", pipeline: "energy-endpointer", sets: ["turns"] }] };

    const [line] = bodyRows(benchTable([readRun(run)], rule, join(root, "results.md")));

    expect(line).toMatch(/^\| E1 End-of-turn recall; E4 Signed latency \| energy-endpointer \|/);
  });

  it("names a dropped engine's reason beside its measurement, and none for an engine still in the running", () => {
    const root = mkdtempSync(join(tmpdir(), "table-"));
    const run = writeRun(root, "run", [row("generated", 3)], ["turns/g1"]);
    const dropped: TableRule = { rows: [{ ...RULE.rows[0]!, dropped: "fails half the replies" }] };

    const [line] = bodyRows(benchTable([readRun(run)], dropped, join(root, "results.md")));
    const [kept] = bodyRows(benchTable([readRun(run)], RULE, join(root, "results.md")));

    expect(line).toMatch(/^\| E1 End-of-turn recall \(dropped: fails half the replies\) \|/);
    expect(kept).not.toContain("dropped");
  });
});

const NONE = { n: 0, p10: undefined, p50: undefined, p90: undefined, p95: undefined };
const bare = (set: string, origin: "generated" | "human", clips: number) => ({ set, origin, clips, earlyCloses: 0, pauses: 0, latencyMs: NONE, wakesPerHour: 0 });

function renderOne(pipeline: string, id: string, rowFields: Record<string, unknown>, mode = "fast"): string {
  const root = mkdtempSync(join(tmpdir(), "table-"));
  const set = String(rowFields.set);
  const run = writeRun(root, "run", [rowFields], [`${set}/1`], pipeline, mode);
  const rule: TableRule = { rows: [{ id, measurement: "m", pipeline, sets: [set] }] };
  return benchTable([readRun(run)], rule, join(root, "results.md")).split("\n").find((l) => l.startsWith(`| ${id}`))!;
}

describe("bench table result cells", () => {
  it("shows an end-of-turn classifier row as accuracy with its interval and n, and no empty wake rate", () => {
    const classifier = { n: 200, correct: 180, accuracy: 0.9, accuracyLow95: 0.851, accuracyHigh95: 0.934, precision: 0.92, recall: 0.88 };

    const line = renderOne("smart-turn", "E3", { ...bare("st-eot", "human", 200), endpointClassifier: classifier });

    expect(line).toContain("EOT classifier accuracy (95% CI), n 90.0% (85.1%-93.4%), n 200; EOT classifier precision / recall 92.0% / 88.0%");
    expect(line).not.toMatch(/wakes\/h|EOT recall|early closes/);
  });

  it("shows the classifier figures of a pipeline with no classifier as not applicable", () => {
    const line = renderOne("silence-timer", "E3", { ...bare("st-eot", "human", 200), endpointClassifier: { n: 200, notApplicable: true } });

    expect(line).toContain("EOT classifier accuracy (95% CI), n not applicable; EOT classifier precision / recall not applicable");
  });

  it("prints end-of-turn latency for a realtime run and none for a fast one, whose timings are compute time", () => {
    const turns = { ...bare("turns", "generated", 3), endOfTurnRecall: 1, latencyMs: { n: 3, p10: 0.1, p50: 0.1, p90: 0.2, p95: 0.2 } };

    const fast = renderOne("energy-endpointer", "E4", turns, "fast");
    const realtime = renderOne("energy-endpointer", "E4", turns, "realtime");

    expect(fast).not.toContain("latency p10/p50/p90");
    expect(realtime).toContain("latency p10/p50/p90 ms 0.1 / 0.1 / 0.2");
  });

  it("shows segment false onsets and segment recall beside the per-frame VAD figures, and reads a report without segments", () => {
    const perFrame = { speechRecall: 0.9, falseSpeechRate: 0.05, falseOnsets: 168, nonSpeechHours: 0.127, falseOnsetsPerHour: 1322.8, endDelayMs: NONE };
    const segments = { kept: 131, falseOnsets: 41, turns: 120, turnsHit: 120, speechFrames: 1000, coveredSpeechFrames: 962, falseOnsetsPerHour: 322.8, recall: 1, frameCoverage: 0.962 };

    const line = renderOne("silero", "V1", { ...bare("gen-noise", "generated", 120), vad: { ...perFrame, segments } });
    const old = renderOne("silero", "V1", { ...bare("gen-noise", "generated", 120), vad: perFrame });

    expect(line).toContain("segment false onsets (per h) 41 of 131 kept (322.8); segment recall (turns hit/turns), speech frames covered 100.0% (120/120), 96.2%");
    expect(line).toContain("per-frame false onsets (per h) 168 (1322.8)");
    expect(old).toContain("per-frame false onsets (per h) 168 (1322.8)");
    expect(old).not.toContain("segment false onsets");
  });

  it("shows a single-phrase row's wakes inside other spoken phrases in their own column", () => {
    const keyword = {
      spoken: 1, hits: 1, falseAccepts: 0, otherPhraseWakes: 4, hours: 1, falseAcceptsPerHour: 0, falseAcceptsPerHourUpper95: 3,
      phrases: [{ phrase: "claude", spoken: 1, hits: 1 }],
    };

    const line = renderOne("kws", "K4", { ...bare("gen-keyword", "generated", 2), wakesPerHour: 5, keyword });

    expect(line).toContain("keyword hits 1/1; false accepts in h (per h, 95% upper) 0 in 1.00 (0.00, 3.00); wakes on other phrases 4");
  });

  it("shows a keyword row's recall per phrase and its no-phrase false accepts with hours and upper bound", () => {
    const keyword = {
      spoken: 3, hits: 2, falseAccepts: 1, hours: 2, falseAcceptsPerHour: 0.5, falseAcceptsPerHourUpper95: 2.37,
      phrases: [{ phrase: "hey coach", spoken: 2, hits: 2 }, { phrase: "coach", spoken: 1, hits: 0 }],
      noPhrase: { clips: 4, falseAccepts: 0, hours: 1.5, perHour: 0, perHourUpper95: 2 },
    };

    const line = renderOne("kws", "K4", { ...bare("gen-keyword", "generated", 7), wakesPerHour: 1.5, keyword });

    expect(line).toContain("keyword recall per phrase hey coach 2/2, coach 0/1");
    expect(line).toContain("no-phrase false accepts in h (per h, 95% upper) 0 in 1.50 (0.00, 2.00)");
  });

  it("shows a speaker with no impostor clip as not measured, never a number", () => {
    const speaker = { speakers: 2, unmeasured: ["b"], targetTrials: 4, impostorTrials: 3, acceptance: 0.95, rejection: 1, meanEer: 0 };

    const line = renderOne("speaker", "P3", { ...bare("generated-x", "generated", 17), speaker });

    expect(line).toContain("speakers enrolled 2; b not measured (0 impostor clips); others rejected at owner acceptance (impostor trials) 100.0% at 95.0% (3)");
  });
});

describe("the product's table rules", () => {
  const rule = readRule(join(defaultBenchDir(), "table.json"), TableRule);

  it("puts ls-read, which has no turn labels, in no VAD or end-of-turn row", () => {
    const turnRows = rule.rows.filter((r) => /^[VE]\d/.test(r.id));

    expect(turnRows.length).toBeGreaterThan(0);
    expect(turnRows.filter((r) => r.sets.includes("ls-read"))).toEqual([]);
  });

  it("names only pipelines that a replay, tts or speaker run reports", () => {
    const PipelineNames = z.object({ rows: z.array(z.object({ pipeline: z.string() })) });
    const pipelines = new Set(readRule(join(defaultBenchDir(), "pipelines.json"), PipelineNames).rows.map((r) => r.pipeline));
    const known = new Set([...pipelines, "batch-whisper", "tts-kokoro", "tts-sherpa-kokoro", "tts-pocket", "speaker"]);

    expect(rule.rows.map((r) => r.pipeline).filter((p) => !known.has(p))).toEqual([]);
  });
});
