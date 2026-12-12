import { cpus, platform, arch, totalmem } from "node:os";
import { latencyStats, type LatencyStats, type ReplayEvent } from "@titan-design/media-replay";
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
  /** The `bench/pipelines.json` row the run used, with its free-form label. */
  params?: { id: string; label: string };
  /** `mac` or `server`, from the environment; never the hostname. */
  hostRole?: string;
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

const p50p90 = (stats: LatencyStats | undefined, digits: number): string => (stats ? `${fixed(stats.p50, digits)} / ${fixed(stats.p90, digits)}` : "-");
const p50p95 = (stats: LatencyStats | undefined): string => (stats ? `${fixed(stats.p50, 1)} / ${fixed(stats.p95, 1)}` : "-");

interface OptionalColumn {
  header: string;
  has: (row: SetRow) => boolean;
  cell: (row: SetRow) => string;
}

/** Shown only when some row has the score, so a report from a run without it reads as before. */
const OPTIONAL_COLUMNS: readonly OptionalColumn[] = [
  { header: "EOT classifier accuracy (95% CI), n", has: (r) => r.endpointClassifier !== undefined, cell: classifierCell },
  { header: "EOT classifier precision / recall", has: (r) => r.endpointClassifier !== undefined, cell: precisionRecallCell },
  { header: "first partial p50/p95 ms", has: (r) => r.transcript !== undefined, cell: (r) => p50p95(r.transcript?.firstPartialMs) },
  { header: "final p50/p95 ms", has: (r) => r.transcript !== undefined, cell: (r) => p50p95(r.transcript?.finalMs) },
  { header: "segment false onsets (per h)", has: (r) => r.vad?.segments !== undefined, cell: segmentOnsetsCell },
  { header: "segment recall (turns hit/turns), speech frames covered", has: (r) => r.vad?.segments !== undefined, cell: segmentRecallCell },
  { header: "per-frame VAD recall / false speech", has: (r) => r.vad !== undefined, cell: (r) => (r.vad ? `${pct(r.vad.speechRecall)} / ${pct(r.vad.falseSpeechRate)}` : "-") },
  { header: "per-frame false onsets (per h)", has: (r) => r.vad !== undefined, cell: (r) => (r.vad ? `${r.vad.falseOnsets} (${fixed(r.vad.falseOnsetsPerHour, 1)})` : "-") },
  { header: "end-of-speech delay p50/p95 ms", has: (r) => r.vad !== undefined, cell: (r) => p50p95(r.vad?.endDelayMs) },
  { header: "keyword hits", has: (r) => r.keyword !== undefined, cell: (r) => (r.keyword ? `${r.keyword.hits}/${r.keyword.spoken}` : "-") },
  { header: "false accepts in h (per h, 95% upper)", has: (r) => r.keyword !== undefined, cell: keywordCell },
  { header: "wakes on other phrases", has: (r) => r.keyword?.otherPhraseWakes !== undefined, cell: (r) => String(r.keyword?.otherPhraseWakes ?? "-") },
  { header: "keyword recall per phrase", has: (r) => (r.keyword?.phrases.length ?? 0) > 0, cell: phraseCell },
  { header: "no-phrase false accepts in h (per h, 95% upper)", has: (r) => r.keyword?.noPhrase !== undefined, cell: noPhraseCell },
  { header: "TTS replies failed / n", has: (r) => r.tts !== undefined, cell: (r) => (r.tts ? `${r.tts.failed} / ${r.tts.replies}` : "-") },
  { header: "first audio p50/p90 ms", has: (r) => r.tts !== undefined, cell: (r) => p50p90(r.tts?.firstAudioMs, 0) },
  { header: "RTF p50/p90", has: (r) => r.tts !== undefined, cell: (r) => p50p90(r.tts?.rtf, 3) },
  { header: "underruns (count, total ms)", has: (r) => r.tts !== undefined, cell: (r) => (r.tts ? `${r.tts.underruns}, ${r.tts.underrunMs.toFixed(0)}` : "-") },
  { header: "speakers enrolled", has: (r) => r.speaker !== undefined, cell: speakersCell },
  { header: "others rejected at owner acceptance (impostor trials)", has: (r) => r.speaker !== undefined, cell: rejectionCell },
  { header: "mean EER", has: (r) => r.speaker !== undefined, cell: (r) => (r.speaker?.meanEer === undefined ? NOT_MEASURED : pct(r.speaker.meanEer)) },
  { header: "CPU % p50/p95", has: (r) => r.resources !== undefined, cell: (r) => p50p95(r.resources?.cpuPct) },
  { header: "RSS peak MiB", has: (r) => r.resources !== undefined, cell: (r) => fixed(r.resources?.rssPeakMb, 0) },
  { header: "child CPU % p50/p95", has: (r) => r.resources?.childCpuPct !== undefined, cell: (r) => p50p95(r.resources?.childCpuPct) },
  { header: "cold load ms", has: (r) => r.resources?.loadMs !== undefined, cell: (r) => fixed(r.resources?.loadMs, 1) },
];

function segmentOnsetsCell(row: SetRow): string {
  const s = row.vad?.segments;
  return s ? `${s.falseOnsets} of ${s.kept} kept (${fixed(s.falseOnsetsPerHour, 1)})` : "-";
}

function segmentRecallCell(row: SetRow): string {
  const s = row.vad?.segments;
  return s ? `${pct(s.recall)} (${s.turnsHit}/${s.turns}), ${pct(s.frameCoverage)}` : "-";
}

const falseAcceptCell = (count: number, hours: number, perHour: number, upper95: number): string =>
  `${count} in ${hours.toFixed(2)} (${perHour.toFixed(2)}, ${upper95.toFixed(2)})`;

function keywordCell(row: SetRow): string {
  const k = row.keyword;
  return k ? falseAcceptCell(k.falseAccepts, k.hours, k.falseAcceptsPerHour, k.falseAcceptsPerHourUpper95) : "-";
}

function noPhraseCell(row: SetRow): string {
  const q = row.keyword?.noPhrase;
  return q ? falseAcceptCell(q.falseAccepts, q.hours, q.perHour, q.perHourUpper95) : "-";
}

function phraseCell(row: SetRow): string {
  return (row.keyword?.phrases ?? []).map((p) => `${p.phrase} ${p.hits}/${p.spoken}`).join(", ") || "-";
}

const NOT_MEASURED = "not measured (0 impostor clips)";

function speakersCell(row: SetRow): string {
  const s = row.speaker;
  if (!s) return "-";
  return s.unmeasured.length === 0 ? String(s.speakers) : `${s.speakers}; ${s.unmeasured.join(", ")} ${NOT_MEASURED}`;
}

function rejectionCell(row: SetRow): string {
  const s = row.speaker;
  if (!s) return "-";
  return s.rejection === undefined ? NOT_MEASURED : `${pct(s.rejection)} at ${pct(s.acceptance)} (${s.impostorTrials})`;
}

/** A pipeline with no classifier of its own has no classifier figure: its endpoints come from a timer. */
const NOT_APPLICABLE = "not applicable";

function classifierCell(row: SetRow): string {
  const c = row.endpointClassifier;
  if (!c) return "-";
  return "notApplicable" in c ? NOT_APPLICABLE : `${pct(c.accuracy)} (${pct(c.accuracyLow95)}-${pct(c.accuracyHigh95)}), n ${c.n}`;
}

function precisionRecallCell(row: SetRow): string {
  const c = row.endpointClassifier;
  if (!c) return "-";
  return "notApplicable" in c ? NOT_APPLICABLE : `${pct(c.precision)} / ${pct(c.recall)}`;
}

const optionalColumnsFor = (rows: readonly SetRow[]): OptionalColumn[] => OPTIONAL_COLUMNS.filter((c) => rows.some(c.has));

/** A fast run pushes frames as fast as the pipeline takes them, so its endpoint timings are compute time, not latency. */
function rowCells(row: SetRow, mode: RunMeta["mode"]): string[] {
  const { p10, p50, p90 } = mode === "fast" ? latencyStats([]) : row.latencyMs;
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

/** Every metric the row has a value for, as (column, value) pairs, for one-cell summaries. */
export function rowMetrics(row: SetRow, mode: RunMeta["mode"]): [string, string][] {
  const cells = rowCells(row, mode);
  const core = COLUMNS.map((header, i): [string, string] => [header, cells[i]!]).slice(3);
  const extra = OPTIONAL_COLUMNS.filter((c) => c.has(row)).map((c): [string, string] => [c.header, c.cell(row)]);
  const empty = new Set(["-", "- / - / -", "- / -", "0/0"]);
  // Only a wake pipeline has a wake rate; elsewhere a 0.0 would read as a measured zero.
  const stray = (header: string): boolean => header === "wakes/h" && row.wakesPerHour === 0;
  return [...core, ...extra].filter(([header, value]) => !empty.has(value) && !stray(header));
}

/** Generated and human rows are listed apart and never summed into one line. */
export function reportMarkdown(report: RunReport): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  const extra = optionalColumnsFor(report.rows);
  const columns = [...COLUMNS, ...extra.map((c) => c.header)];
  const byOrigin = (origin: SetRow["origin"]) => report.rows.filter((r) => r.origin === origin).map((r) => line([...rowCells(r, report.mode), ...extra.map((c) => c.cell(r))]));
  const flag = report.realtimeOk ? "" : `\n**not real-time**: frame lateness p99 ${fixed(report.latenessP99Ms, 2)} ms is over ${REALTIME_LATENESS_P99_MS} ms, so latencies are inflated.\n`;
  return [
    `# Replay: ${report.pipeline} (${report.mode})`,
    "",
    `- machine: ${report.machine}`,
    `- git: ${report.gitSha}`,
    `- manifest sha256: ${report.manifestSha256}`,
    `- frame lateness p99: ${fixed(report.latenessP99Ms, 2)} ms`,
    ...(report.params ? [`- params: ${report.params.id} (${report.params.label})`] : []),
    ...(report.hostRole ? [`- host: ${report.hostRole}`] : []),
    flag,
    line(columns),
    line(columns.map(() => "---")),
    ...byOrigin("generated"),
    ...byOrigin("human"),
    "",
  ].join("\n");
}
