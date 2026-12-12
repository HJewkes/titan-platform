import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { z } from "zod";
import { rowMetrics } from "../replay/report.js";
import type { SetRow } from "../replay/score.js";
import type { TableRule } from "./rules.js";

/** JSON drops an undefined field, so the key may be missing; the row type still names it. */
const Maybe = z.number().optional().transform((value) => value);
const Stats = z.object({ n: z.number(), p10: Maybe, p50: Maybe, p90: Maybe, p95: Maybe });

const NoPhrase = z.object({ clips: z.number(), falseAccepts: z.number(), hours: z.number(), perHour: z.number(), perHourUpper95: z.number() });

/** `phrases` defaults to none, so a report written before per-phrase recall still reads. */
const Keyword = z.object({
  spoken: z.number(),
  hits: z.number(),
  falseAccepts: z.number(),
  hours: z.number(),
  falseAcceptsPerHour: z.number(),
  falseAcceptsPerHourUpper95: z.number(),
  otherPhraseWakes: z.number().optional(),
  phrases: z.array(z.object({ phrase: z.string(), spoken: z.number(), hits: z.number() })).default([]),
  noPhrase: NoPhrase.optional(),
});

const Segments = z.object({
  kept: z.number(),
  falseOnsets: z.number(),
  turns: z.number(),
  turnsHit: z.number(),
  speechFrames: z.number(),
  coveredSpeechFrames: z.number(),
  falseOnsetsPerHour: Maybe,
  recall: Maybe,
  frameCoverage: Maybe,
});

/** The top-level onset figures are per frame; `segments` is missing from reports written before it existed. */
const Vad = z.object({
  speechRecall: Maybe,
  falseSpeechRate: Maybe,
  falseOnsets: z.number(),
  nonSpeechHours: z.number(),
  falseOnsetsPerHour: Maybe,
  endDelayMs: Stats,
  segments: Segments.optional(),
});

const Classifier = z.object({ n: z.number(), correct: z.number(), accuracy: z.number(), accuracyLow95: z.number(), accuracyHigh95: z.number(), precision: Maybe, recall: Maybe });

const Speaker = z.object({
  speakers: z.number(),
  unmeasured: z.array(z.string()),
  targetTrials: z.number(),
  impostorTrials: z.number(),
  acceptance: z.number(),
  rejection: Maybe,
  meanEer: Maybe,
});

const ReportRow: z.ZodType<SetRow> = z.object({
  set: z.string(),
  origin: z.enum(["generated", "human"]),
  clips: z.number().int(),
  wer: z.number().optional(),
  termRecall: z.number().optional(),
  endOfTurnRecall: z.number().optional(),
  endpointClassifier: z.union([Classifier, z.object({ n: z.number(), notApplicable: z.literal(true) })]).optional(),
  earlyCloses: z.number(),
  pauses: z.number(),
  latencyMs: Stats,
  wakesPerHour: z.number(),
  latenessP99Ms: Maybe,
  transcript: z.object({ firstPartialMs: Stats, finalMs: Stats }).optional(),
  vad: Vad.optional(),
  keyword: Keyword.optional(),
  resources: z.object({ cpuPct: Stats, rssPeakMb: Maybe, childCpuPct: Stats.optional(), childRssPeakMb: z.number().optional(), loadMs: z.number().optional() }).optional(),
  speaker: Speaker.optional(),
  tts: z.object({ replies: z.number(), failed: z.number(), firstAudioMs: Stats, rtf: Stats, underruns: z.number(), underrunMs: z.number() }).optional(),
});

const RunReportFile = z.object({
  pipeline: z.string(),
  mode: z.enum(["realtime", "fast", "external"]),
  machine: z.string(),
  gitSha: z.string(),
  manifestSha256: z.string(),
  params: z.object({ id: z.string(), label: z.string() }).optional(),
  hostRole: z.string().optional(),
  latenessP99Ms: z.number().optional(),
  rows: z.array(ReportRow),
});

type RunReportFile = z.infer<typeof RunReportFile>;

interface BenchRun {
  dir: string;
  report: RunReportFile;
}

/** Reads a run directory; a run without `clips.txt` cannot name its clips, so it is refused. */
export function readRun(dir: string): BenchRun {
  if (!existsSync(join(dir, "clips.txt"))) throw new Error(`${dir} has no clips.txt; re-run it, or re-score its log with replay score --out`);
  return { dir, report: RunReportFile.parse(JSON.parse(readFileSync(join(dir, "report.json"), "utf8"))) };
}

const COLUMNS = ["measurement", "pipeline", "params", "set", "origin", "clips", "results", "clips file", "host", "machine", "git", "manifest sha256", "mode", "lateness p99 ms"];

/**
 * Every table row naming this run's pipeline and set, joined: one run over gen-tech answers S1, S4, S6 and S7 at
 * once. Rows that name the run's params row win over rows that do not.
 */
function measurement(rule: TableRule, report: RunReportFile, set: string): string {
  const matches = rule.rows.filter((t) => t.pipeline === report.pipeline && t.sets.includes(set) && (t.params === undefined || t.params === report.params?.id));
  const specific = matches.filter((t) => t.params !== undefined);
  const chosen = specific.length > 0 ? specific : matches;
  return chosen.length > 0 ? chosen.map((t) => `${t.id} ${t.measurement}${t.dropped ? ` (dropped: ${t.dropped})` : ""}`).join("; ") : "-";
}

interface Line {
  sortKey: string;
  cells: string[];
}

function runLines(run: BenchRun, rule: TableRule, outDir: string): Line[] {
  const { report } = run;
  const params = report.params ? `${report.params.id} (${report.params.label})` : "-";
  const clipsFile = relative(outDir, join(run.dir, "clips.txt"));
  return report.rows.map((row) => {
    const name = measurement(rule, report, row.set);
    const results = rowMetrics(row, report.mode).map(([header, value]) => `${header} ${value}`).join("; ");
    const cells = [name, report.pipeline, params, row.set, row.origin, String(row.clips), results || "-", clipsFile, report.hostRole ?? "-", report.machine,
      report.gitSha.slice(0, 12), report.manifestSha256.slice(0, 12), report.mode, report.latenessP99Ms === undefined ? "-" : report.latenessP99Ms.toFixed(2)];
    return { sortKey: [name, row.origin, row.set, run.dir].join("\0"), cells };
  });
}

const escapeCell = (cell: string): string => cell.replaceAll("|", "\\|");

/**
 * One row per (run, set, origin): a run's report already splits generated from human clips, and the
 * table keeps that split, so the two are never pooled into one figure.
 */
export function benchTable(runs: readonly BenchRun[], rule: TableRule, outFile: string): string {
  const lines = runs.flatMap((run) => runLines(run, rule, dirname(outFile))).sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  const line = (cells: readonly string[]): string => `| ${cells.map(escapeCell).join(" | ")} |`;
  return [
    "# Bench results",
    "",
    "Clips files list every clip of their run; a row's clips are those of its set and origin. Latencies are ms.",
    "",
    line(COLUMNS),
    line(COLUMNS.map(() => "---")),
    ...lines.map((l) => line(l.cells)),
    "",
  ].join("\n");
}
