import { latencyStats, type LatencyStats } from "@titan-design/media-replay";
import type { SetRow } from "../../replay/score.js";
import type { ReplyMetrics } from "./measure.js";
import type { TtsRun } from "./run.js";

export interface TtsRunMeta {
  machine: string;
  gitSha: string;
  /** sha256 of the replies rule file: the bench's manifest. */
  repliesSha256: string;
  hostRole?: string;
}

export interface TtsResources {
  cpuPct: LatencyStats;
  rssPeakMb: number | undefined;
}

/**
 * The set names `bench table` keys the section 7.2 rows on. Its columns are the replay ones, so each TTS metric
 * rides in the latency column of its own set: first audio in ms, underrun ms per reply, and synthesis ms per
 * second of audio (RTF x 1000).
 */
export const TTS_SETS = { firstAudio: "replies-first-audio", underrun: "replies-underrun", speed: "replies-rtf" } as const;

const measured = (run: TtsRun): ReplyMetrics[] => run.replies.flatMap((r) => (r.status === "ok" ? [r.metrics] : []));

function setRow(set: string, clips: number, values: readonly number[]): SetRow {
  return { set, origin: "generated", clips, earlyCloses: 0, pauses: 0, latencyMs: latencyStats(values), wakesPerHour: 0, latenessP99Ms: undefined };
}

function tableRows(run: TtsRun, resources: TtsResources): SetRow[] {
  const metrics = measured(run);
  return [
    { ...setRow(TTS_SETS.firstAudio, metrics.length, metrics.map((m) => m.firstAudioMs)), resources: { ...resources, loadMs: run.coldLoadMs } },
    setRow(TTS_SETS.underrun, metrics.length, metrics.map((m) => m.underrunMs)),
    setRow(TTS_SETS.speed, metrics.length, metrics.map((m) => m.rtf * 1000)),
  ];
}

/** A report `bench table` reads like a replay run's, plus the per-reply detail under `tts`. */
export function ttsReport(run: TtsRun, meta: TtsRunMeta, resources: TtsResources): Record<string, unknown> {
  const label = `${run.engine.device}, ${run.engine.threads} threads`;
  return {
    pipeline: `tts-${run.engine.name}`,
    mode: "realtime",
    machine: meta.machine,
    gitSha: meta.gitSha,
    manifestSha256: meta.repliesSha256,
    params: { id: `${run.engine.name}-${run.engine.device}-${run.engine.threads}`, label },
    ...(meta.hostRole ? { hostRole: meta.hostRole } : {}),
    rows: tableRows(run, resources),
    tts: run,
  };
}

const fixed = (value: number | undefined, digits = 0): string => (value === undefined ? "-" : value.toFixed(digits));

/** One line in the shape of the PX-11 plan's section 7.2, covering T1 to T3 for one engine. */
export function ttsMarkdown(run: TtsRun): string {
  const metrics = measured(run);
  const first = latencyStats(metrics.map((m) => m.firstAudioMs));
  const rtf = latencyStats(metrics.map((m) => m.rtf));
  const underruns = metrics.reduce((n, m) => n + m.underruns, 0);
  const underrunMs = metrics.reduce((n, m) => n + m.underrunMs, 0);
  const failed = run.replies.flatMap((r) => (r.status === "failed" ? [`${r.id} (${r.reason})`] : []));
  const header = "| engine | device, threads | replies ok / failed | first audio p50 / p90 ms | underruns (count, total ms) | RTF p50 / p90 | cold load ms |";
  const cells = [run.engine.name, `${run.engine.device}, ${run.engine.threads}`, `${metrics.length} / ${failed.length}`, `${fixed(first.p50)} / ${fixed(first.p90)}`,
    `${underruns}, ${fixed(underrunMs)}`, `${fixed(rtf.p50, 3)} / ${fixed(rtf.p90, 3)}`, fixed(run.coldLoadMs)];
  const failures = failed.length > 0 ? ["", `Failed: ${failed.join("; ")}`] : [];
  return [header, "| --- | --- | --- | --- | --- | --- | --- |", `| ${cells.join(" | ")} |`, ...failures, ""].join("\n");
}
