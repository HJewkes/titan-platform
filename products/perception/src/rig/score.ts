import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { bargeInScore, clipPath, latencyStats, type BargeInScore, type EchoPart, type LatencyStats } from "@titan-design/media-replay";
import { resample } from "@titan-design/speech-stt";
import { decodeWav } from "@titan-design/speech-tts";
import { createSileroVad, VAD_FRAME_SAMPLES } from "@titan-design/speech-vad";
import type { Command } from "commander";
import { z } from "zod";
import { readManifest } from "../corpus/manifest.js";
import { corpusRoot, defaultManifestPath } from "../paths.js";
import { benchModelPath } from "../replay/pipelines/silero.js";
import { readBargeRule, vadRow, type BargeRule } from "./barge.js";
import { PROBE_RATE } from "./probe.js";
import { scoreTake, type TakeScore, type TakeScoreDeps } from "./score-take.js";
import { readTakesRule } from "./takes.js";

type Env = Readonly<Record<string, string | undefined>>;

export interface ScoreDeps extends Partial<TakeScoreDeps> {
  write: (line: string) => void;
  env?: Env;
}

interface ScoreOptions {
  run: string;
  out: string;
  vad: string;
  rule?: string;
  takesRule?: string;
}

const RunTakes = z.looseObject({
  seed: z.number(),
  row: z.string(),
  volume: z.looseObject({ id: z.string(), volume: z.number() }),
  condition: z.string(),
  takes: z.array(z.looseObject({ id: z.string() })),
});

const VAD_RATE = 16_000;

function corpusClip(env: Env): TakeScoreDeps["clip"] {
  let manifest: ReturnType<typeof readManifest> | undefined;
  return async (id) => {
    manifest ??= readManifest(defaultManifestPath());
    const clip = manifest.clips.find((c) => c.id === id && c.kind === "audio");
    if (!clip) throw new Error(`no audio clip ${id} in the corpus manifest`);
    const audio = decodeWav(await readFile(clipPath(corpusRoot({ env }), clip.sha256, clip.ext)));
    return audio.sampleRate === PROBE_RATE ? audio.samples : resample(audio, PROBE_RATE).samples;
  };
}

/** Silero over a whole 48 kHz stream, one probability per 32 ms frame at 16 kHz. */
function sileroSpeech(row: ReturnType<typeof vadRow>, env: Env): NonNullable<TakeScoreDeps["speech"]> {
  const vad = createSileroVad({ modelPath: benchModelPath(row.model, env), version: row.version === "v4" ? "v4" : "v6" });
  return async (pcm) => {
    vad.reset();
    const samples = resample({ samples: pcm, sampleRate: PROBE_RATE }, VAD_RATE).samples;
    const p: number[] = [];
    for (let at = 0; at + VAD_FRAME_SAMPLES <= samples.length; at += VAD_FRAME_SAMPLES) {
      p.push(await vad.process(Int16Array.from(samples.subarray(at, at + VAD_FRAME_SAMPLES), (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767))));
    }
    return { p, frameUs: (VAD_FRAME_SAMPLES * 1e6) / VAD_RATE };
  };
}

interface PartSummary {
  windows: number;
  erleDb: LatencyStats;
  residualDbfs: LatencyStats;
  speechShare: number | undefined;
}

interface EchoSummary {
  takes: number;
  main: PartSummary;
  warmup: PartSummary;
  nearEndDb: LatencyStats;
}

function partSummary(parts: readonly EchoPart[]): PartSummary {
  const vadFrames = parts.reduce((sum, p) => sum + p.vadFrames, 0);
  const speechFrames = parts.reduce((sum, p) => sum + p.speechFrames, 0);
  return {
    windows: parts.reduce((sum, p) => sum + p.windows, 0),
    erleDb: latencyStats(parts.flatMap((p) => p.erleDb)),
    residualDbfs: latencyStats(parts.flatMap((p) => p.residualDbfs)),
    speechShare: vadFrames === 0 ? undefined : speechFrames / vadFrames,
  };
}

function echoSummary(streams: readonly (TakeScore["mic"] | undefined)[]): EchoSummary | undefined {
  const present = streams.filter((s) => s !== undefined);
  if (present.length === 0) return undefined;
  return {
    takes: present.length,
    main: partSummary(present.map((s) => s.echo.main)),
    warmup: partSummary(present.map((s) => s.echo.warmup)),
    nearEndDb: latencyStats(present.flatMap((s) => (s.nearEndDb === undefined ? [] : [s.nearEndDb]))),
  };
}

const defined = (values: readonly (number | undefined)[]): number[] => values.filter((v) => v !== undefined);

/** The first instant answering the onset, in ms after it, as `bargeInScore` would take it. */
function latencyMs(instantsUs: readonly number[], onsetUs: number | undefined, preOnsetUs: number): number | undefined {
  if (onsetUs === undefined) return undefined;
  const hit = instantsUs.filter((t) => t >= onsetUs - preOnsetUs).sort((a, b) => a - b)[0];
  return hit === undefined ? undefined : (hit - onsetUs) / 1000;
}

function perTake(score: TakeScore, rule: BargeRule["score"]): Record<string, unknown> {
  const pre = rule.preOnsetMs * 1000;
  return {
    id: score.id,
    type: score.type,
    void: score.void,
    duckLatencyMs: score.barge && latencyMs(score.barge.ducksUs, score.barge.onsetUs, pre),
    stopLatencyMs: score.barge && latencyMs(score.barge.stopsUs, score.barge.onsetUs, pre),
    detectionMs: score.detectionMs,
    actuationMs: score.actuationMs,
    replyCheckMs: score.replyCheckMs,
    chirpSecondPeak: score.chirpSecondPeak,
    onsetSecondPeak: score.onsetSecondPeak,
    nearEndDbMic: score.mic?.nearEndDb,
    nearEndDbAec3: score.aec3?.nearEndDb,
    aec3LagSamples: score.aec3?.lagSamples,
    aec3LagMeasured: score.aec3?.lagMeasured,
  };
}

interface RunReport {
  run: string;
  condition: string;
  volume: { id: string; volume: number };
  row: string;
  seed: number;
  vad: string | null;
  takes: { listed: number; scored: number; void: { id: string; reasons: string[] }[]; missing: string[] };
  barge: BargeInScore;
  decomposition: { detectionMs: LatencyStats; actuationMs: LatencyStats };
  echo: { mic?: EchoSummary; aec3?: EchoSummary };
  perTake: Record<string, unknown>[];
}

function buildReport(meta: z.infer<typeof RunTakes>, run: string, vad: string | null, scores: TakeScore[], missing: string[], rule: BargeRule["score"]): RunReport {
  const live = scores.filter((s) => s.void.length === 0);
  return {
    run,
    condition: meta.condition,
    volume: { id: meta.volume.id, volume: meta.volume.volume },
    row: meta.row,
    seed: meta.seed,
    vad,
    takes: { listed: meta.takes.length, scored: live.length, void: scores.filter((s) => s.void.length > 0).map((s) => ({ id: s.id, reasons: s.void })), missing },
    barge: bargeInScore(live.flatMap((s) => (s.barge ? [s.barge] : [])), { duckWindowUs: rule.duckWindowMs * 1000, stopWindowUs: rule.stopWindowMs * 1000, preOnsetUs: rule.preOnsetMs * 1000 }),
    decomposition: { detectionMs: latencyStats(defined(live.map((s) => s.detectionMs))), actuationMs: latencyStats(defined(live.map((s) => s.actuationMs))) },
    echo: { mic: echoSummary(live.map((s) => s.mic)), aec3: echoSummary(live.map((s) => s.aec3)) },
    perTake: scores.map((s) => perTake(s, rule)),
  };
}

const fmt = (value: number | undefined, digits = 1): string => (value === undefined || !Number.isFinite(value) ? "–" : value.toFixed(digits));
const stats = (s: LatencyStats): string => `${fmt(s.p50)} / ${fmt(s.p90)} / ${fmt(s.p95)} (n ${s.n})`;
const share = (p: { count: number; trials: number; lower: number; upper: number } | undefined): string =>
  p ? `${p.count} / ${p.trials} (95% ${fmt(p.lower * 100)}–${fmt(p.upper * 100)}%)` : "–";
const rate = (r: { count: number; minutes: number; upperPerMinute: number } | undefined): string =>
  r ? `${r.count} in ${fmt(r.minutes, 2)} min (95% upper ${fmt(r.upperPerMinute, 3)}/min)` : "–";

function echoRows(name: string, e: EchoSummary | undefined): string[] {
  if (!e) return [];
  return [
    `| ${name} ERLE dB p50 / p10, after warm-up | ${fmt(e.main.erleDb.p50)} / ${fmt(e.main.erleDb.p10)} (warm-up ${fmt(e.warmup.erleDb.p50)}) |`,
    `| ${name} residual dBFS p50 / p95 | ${fmt(e.main.residualDbfs.p50)} / ${fmt(e.main.residualDbfs.p95)} |`,
    `| ${name} speech-like residual share | ${fmt(e.main.speechShare === undefined ? undefined : e.main.speechShare * 100)}% |`,
    `| ${name} owner level against the clean clip dB p50 | ${fmt(e.nearEndDb.p50)} (n ${e.nearEndDb.n}) |`,
  ];
}

function markdown(r: RunReport): string {
  const b = r.barge;
  return [
    `# rig score: ${r.run}`,
    "",
    `Condition ${r.condition}, volume ${r.volume.id} (${r.volume.volume}), takes row ${r.row}, seed ${r.seed}, VAD ${r.vad ?? "none"}.`,
    `Takes: ${r.takes.listed} listed, ${r.takes.scored} scored, ${r.takes.void.length} void, ${r.takes.missing.length} missing.`,
    "",
    "| Measurement | Value |",
    "| --- | --- |",
    `| Missed ducks / interruption takes | ${share(b.interruption.missedDuck)} |`,
    `| Missed stops / interruption takes | ${share(b.interruption.missedStop)} |`,
    `| Duck latency ms p50 / p90 / p95 | ${stats(b.interruption.duckLatencyMs)} |`,
    `| Stop latency ms p50 / p90 / p95 | ${stats(b.interruption.stopLatencyMs)} |`,
    `| Stop-word stop latency ms, misses | ${stats(b.stopWord.stopLatencyMs)}, ${share(b.stopWord.missedStop)} |`,
    `| False ducks | ${rate(b.falseDucks)} |`,
    `| False stops | ${rate(b.falseStops)} |`,
    `| Pre-empted interruption takes | ${b.interruption.preEmpted} |`,
    `| Backchannels ducked / stopped / ignored | ${b.backchannel.ducked} / ${b.backchannel.stopped} / ${b.backchannel.ignored} |`,
    `| Detection ms p50, actuation ms p50 | ${fmt(r.decomposition.detectionMs.p50)}, ${fmt(r.decomposition.actuationMs.p50)} |`,
    ...echoRows("mic", r.echo.mic),
    ...echoRows("aec3", r.echo.aec3),
    "",
  ].join("\n");
}

function speechFor(opts: ScoreOptions, rule: BargeRule, deps: ScoreDeps, env: Env): TakeScoreDeps["speech"] {
  if (opts.vad === "none") return undefined;
  return deps.speech ?? sileroSpeech(vadRow(rule, opts.vad), env);
}

async function rigScore(opts: ScoreOptions, deps: ScoreDeps): Promise<void> {
  const env = deps.env ?? process.env;
  const rule = readBargeRule(opts.rule);
  const duckDb = readTakesRule(opts.takesRule).actuation.duck.db;
  const meta = RunTakes.parse(JSON.parse(await readFile(join(opts.run, "takes.json"), "utf8")));
  const takeDeps: TakeScoreDeps = { clip: deps.clip ?? corpusClip(env), speech: speechFor(opts, rule, deps, env) };
  const scores: TakeScore[] = [];
  const missing: string[] = [];
  for (const { id } of meta.takes) {
    if (existsSync(join(opts.run, id, "take.json"))) scores.push(await scoreTake(join(opts.run, id), rule, duckDb, takeDeps));
    else missing.push(id);
  }
  const run = basename(opts.run);
  const report = buildReport(meta, run, opts.vad === "none" ? null : opts.vad, scores, missing, rule.score);
  const out = join(opts.out, run);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(out, "report.md"), markdown(report));
  deps.write(`rig score ${run}: ${report.takes.scored} takes scored, ${report.takes.void.length} void, ${missing.length} missing`);
}

export function addScoreCommand(rig: Command, deps: ScoreDeps): void {
  rig
    .command("score")
    .description("Score a rig run: barge-in latency and misses, residual echo and near-end level, as numbers and take ids only")
    .requiredOption("--run <dir>", "a run directory written by rig run")
    .requiredOption("--out <dir>", "results folder; the report goes in a subfolder named after the run")
    .option("--vad <row>", "VAD row of rig/bargein.json for the speech-like residual, or none", readBargeRule().vad.default)
    .option("--rule <file>", "barge-in rule file")
    .option("--takes-rule <file>", "takes rule file, for the duck gain")
    .action((opts: ScoreOptions) => rigScore(opts, deps));
}
