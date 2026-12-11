import { cpus, platform, arch, totalmem } from "node:os";
import type { ReplayEvent } from "@titan-design/media-replay";
import { latenessMs, percentile, type SetRow } from "./score.js";

/** Pacing above this p99 lateness means the latencies measured the machine, not the pipeline. */
const REALTIME_LATENESS_P99_MS = 5;

export interface RunMeta {
  pipeline: string;
  mode: "realtime" | "fast" | "external";
  /** Hardware class only: never the hostname. */
  machine: string;
  gitSha: string;
  manifestSha256: string;
}

export interface RunReport extends RunMeta {
  latenessP99Ms: number | undefined;
  /** False when a real-time run's frames went out more than 5 ms late at p99. */
  realtimeOk: boolean;
  rows: SetRow[];
}

export function machineClass(): string {
  const cpu = cpus();
  const model = cpu[0]?.model.trim() ?? "unknown cpu";
  return `${platform()}-${arch()}, ${cpu.length} x ${model}, ${Math.round(totalmem() / 2 ** 30)} GiB`;
}

export function buildReport(meta: RunMeta, rows: SetRow[], events: readonly ReplayEvent[]): RunReport {
  const latenessP99Ms = percentile(latenessMs(events), 0.99);
  const realtimeOk = latenessP99Ms === undefined || latenessP99Ms <= REALTIME_LATENESS_P99_MS;
  return { ...meta, latenessP99Ms, realtimeOk, rows };
}

const fixed = (value: number | undefined, digits: number): string => (value === undefined ? "-" : value.toFixed(digits));
const pct = (value: number | undefined): string => (value === undefined ? "-" : `${(value * 100).toFixed(1)}%`);

const COLUMNS = ["set", "origin", "clips", "WER", "term recall", "EOT recall", "early closes", "latency p10/p50/p90 ms", "wakes/h", "lateness p99 ms"];

function rowCells(row: SetRow): string[] {
  const { p10, p50, p90 } = row.latencyMs;
  return [
    row.set,
    row.origin,
    String(row.clips),
    pct(row.wer),
    pct(row.termRecall),
    pct(row.endOfTurnRecall),
    `${row.earlyCloses}/${row.pauses}`,
    `${fixed(p10, 1)} / ${fixed(p50, 1)} / ${fixed(p90, 1)}`,
    fixed(row.wakesPerHour, 1),
    fixed(row.latenessP99Ms, 2),
  ];
}

/** Generated and human rows are listed apart and never summed into one line. */
export function reportMarkdown(report: RunReport): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  const byOrigin = (origin: SetRow["origin"]) => report.rows.filter((r) => r.origin === origin).map((r) => line(rowCells(r)));
  const flag = report.realtimeOk ? "" : `\n**not real-time**: frame lateness p99 ${fixed(report.latenessP99Ms, 2)} ms is over ${REALTIME_LATENESS_P99_MS} ms, so latencies are inflated.\n`;
  return [
    `# Replay: ${report.pipeline} (${report.mode})`,
    "",
    `- machine: ${report.machine}`,
    `- git: ${report.gitSha}`,
    `- manifest sha256: ${report.manifestSha256}`,
    `- frame lateness p99: ${fixed(report.latenessP99Ms, 2)} ms`,
    flag,
    line(COLUMNS),
    line(COLUMNS.map(() => "---")),
    ...byOrigin("generated"),
    ...byOrigin("human"),
    "",
  ].join("\n");
}
