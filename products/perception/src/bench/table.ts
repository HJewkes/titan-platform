import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { z } from "zod";
import { rowMetrics } from "../replay/report.js";
import type { SetRow } from "../replay/score.js";
import type { TableRule } from "./rules.js";

const ReportRow = z.looseObject({ set: z.string(), origin: z.enum(["generated", "human"]), clips: z.number().int() });

const RunReportFile = z.object({
  pipeline: z.string(),
  mode: z.string(),
  machine: z.string(),
  gitSha: z.string(),
  manifestSha256: z.string(),
  params: z.object({ id: z.string(), label: z.string() }).optional(),
  hostRole: z.string().optional(),
  latenessP99Ms: z.number().optional(),
  rows: z.array(ReportRow),
});

type RunReportFile = z.infer<typeof RunReportFile>;

export interface BenchRun {
  dir: string;
  report: RunReportFile;
}

/** Reads a run directory; a run without `clips.txt` cannot name its clips, so it is refused. */
export function readRun(dir: string): BenchRun {
  if (!existsSync(join(dir, "clips.txt"))) throw new Error(`${dir} has no clips.txt; re-run it, or re-score its log with replay score --out`);
  return { dir, report: RunReportFile.parse(JSON.parse(readFileSync(join(dir, "report.json"), "utf8"))) };
}

const COLUMNS = ["measurement", "pipeline", "params", "set", "origin", "clips", "results", "clips file", "host", "machine", "git", "manifest sha256", "mode", "lateness p99 ms"];

/** The table row naming this run's pipeline and set; one that names the params row wins over one that does not. */
function measurement(rule: TableRule, report: RunReportFile, set: string): string {
  const matches = rule.rows.filter((t) => t.pipeline === report.pipeline && t.sets.includes(set) && (t.params === undefined || t.params === report.params?.id));
  const best = matches.find((t) => t.params !== undefined) ?? matches[0];
  return best ? `${best.id} ${best.measurement}` : "-";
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
    const results = rowMetrics(row as unknown as SetRow).map(([header, value]) => `${header} ${value}`).join("; ");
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
