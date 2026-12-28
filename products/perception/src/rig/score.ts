import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { bargeInScore, clipPath, latencyStats, type BargeInScore, type EchoPart, type LatencyStats } from "@titan-design/media-replay";
import { resample } from "@titan-design/speech-stt";
import { decodeWav } from "@titan-design/speech-tts";
import { createSileroVad, VAD_FRAME_SAMPLES } from "@titan-design/speech-vad";
import type { Command } from "commander";
import { readManifest } from "../corpus/manifest.js";
import { corpusRoot, defaultManifestPath } from "../paths.js";
import { benchModelPath } from "../replay/pipelines/silero.js";
import { readBargeRule, vadRow, type BargeRule } from "./barge.js";
import { PROBE_RATE } from "./probe.js";
import { readBypass, readRunTakes, scoringVad, type Bypass, type RunTakes, type ScoringVad } from "./score-inputs.js";
import { scoreTake, type TakeScore, type TakeScoreDeps } from "./score-take.js";
import { readTakesRule } from "./takes.js";

type Env = Readonly<Record<string, string | undefined>>;

interface ScoreDeps extends Partial<TakeScoreDeps> {
  write: (line: string) => void;
  env?: Env;
}

interface ScoreOptions {
  run: string;
  out: string;
  vad?: string;
  bypass?: string;
  rule?: string;
  takesRule?: string;
}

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

/** VP's ERLE from the witness scaled by the bypass gain: its own summary, never pooled with the sample-paired figure. */
function vpSummary(scores: readonly TakeScore[]): { derivation: string; takes: number; main: PartSummary; warmup: PartSummary } | undefined {
  const vp = scores.flatMap((s) => (s.vp ? [s.vp.echo] : []));
  if (vp.length === 0) return undefined;
  return { derivation: VP_DERIVATION, takes: vp.length, main: partSummary(vp.map((e) => e.main)), warmup: partSummary(vp.map((e) => e.warmup)) };
}

const VP_DERIVATION = "witness x bypass gain (level-based, approximate)";

interface NearEnd {
  bypassRun: string;
  referenceDb: LatencyStats;
  ownerOnlyDb: { mic: LatencyStats; aec3: LatencyStats };
  attenuationDb: { mic: LatencyStats; aec3: LatencyStats };
}

/** Near-end attenuation: the bypass run's owner-only level minus the owner's level in double talk, so positive is quieter. */
function nearEnd(scores: readonly TakeScore[], bypass: Bypass | undefined): NearEnd | undefined {
  if (!bypass) return undefined;
  const referenceDb = latencyStats(bypass.ownerOnlyDb);
  const ref = referenceDb.p50;
  const against = (levels: (number | undefined)[]) => latencyStats(ref === undefined ? [] : defined(levels).map((l) => ref - l));
  return {
    bypassRun: bypass.run,
    referenceDb,
    ownerOnlyDb: { mic: latencyStats(defined(scores.map((s) => s.ownerOnlyDb?.mic))), aec3: latencyStats(defined(scores.map((s) => s.ownerOnlyDb?.aec3))) },
    attenuationDb: { mic: against(scores.map((s) => s.mic?.nearEndDb)), aec3: against(scores.map((s) => s.aec3?.nearEndDb)) },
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
    ownerOnlyDbMic: score.ownerOnlyDb?.mic,
    ownerOnlyDbAec3: score.ownerOnlyDb?.aec3,
    vpBypassGainDb: score.vp?.bypassGainDb,
  };
}

interface RunReport {
  run: string;
  condition: string;
  volume: { id: string; volume: number };
  row: string;
  seed: number;
  vad: string | null;
  detectorVad: string | null;
  takes: { listed: number; scored: number; void: { id: string; reasons: string[] }[]; missing: string[] };
  barge: BargeInScore;
  decomposition: { detectionMs: LatencyStats; actuationMs: LatencyStats };
  echo: { mic?: EchoSummary; aec3?: EchoSummary; vpWitness?: ReturnType<typeof vpSummary> };
  nearEnd?: NearEnd;
  vpUnpaired: string[];
  perTake: Record<string, unknown>[];
}

interface ReportInputs {
  meta: RunTakes;
  run: string;
  vad: ScoringVad;
  bypass: Bypass | undefined;
}

function buildReport({ meta, run, vad, bypass }: ReportInputs, scores: TakeScore[], missing: string[], rule: BargeRule["score"]): RunReport {
  const live = scores.filter((s) => s.void.length === 0);
  const unpaired = meta.condition === "vp" ? live.filter((s) => s.mic && !s.vp).map((s) => s.id) : [];
  return {
    run,
    condition: meta.condition,
    volume: { id: meta.volume.id, volume: meta.volume.volume },
    row: meta.row,
    seed: meta.seed,
    vad: vad.row,
    detectorVad: vad.recorded,
    takes: { listed: meta.takes.length, scored: live.length, void: scores.filter((s) => s.void.length > 0).map((s) => ({ id: s.id, reasons: s.void })), missing },
    barge: bargeInScore(live.flatMap((s) => (s.barge ? [s.barge] : [])), { duckWindowUs: rule.duckWindowMs * 1000, stopWindowUs: rule.stopWindowMs * 1000, preOnsetUs: rule.preOnsetMs * 1000 }),
    decomposition: { detectionMs: latencyStats(defined(live.map((s) => s.detectionMs))), actuationMs: latencyStats(defined(live.map((s) => s.actuationMs))) },
    echo: { mic: echoSummary(live.map((s) => s.mic)), aec3: echoSummary(live.map((s) => s.aec3)), vpWitness: vpSummary(live) },
    nearEnd: nearEnd(live, bypass),
    vpUnpaired: unpaired,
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

function vpRows(r: RunReport): string[] {
  const vp = r.echo.vpWitness;
  if (r.condition !== "vp") return [];
  if (!vp) return [`| vp ERLE dB, ${VP_DERIVATION} | – (no bypass twins: pass --bypass) |`];
  const counts = `${vp.takes} takes, ${r.vpUnpaired.length} unpaired`;
  return [`| vp ERLE dB p50 / p10 after warm-up, ${vp.derivation} | ${fmt(vp.main.erleDb.p50)} / ${fmt(vp.main.erleDb.p10)} (warm-up ${fmt(vp.warmup.erleDb.p50)}; ${counts}) |`];
}

function nearEndRows(n: NearEnd | undefined): string[] {
  if (!n) return [];
  const rows = [
    `| Owner-only level in the none run, dB against the clean clip p50 | ${fmt(n.referenceDb.p50)} (n ${n.referenceDb.n}) |`,
    `| Owner-only level in this run, mic / aec3 p50 | ${fmt(n.ownerOnlyDb.mic.p50)} / ${fmt(n.ownerOnlyDb.aec3.p50)} |`,
    `| Near-end attenuation dB in double talk against the none owner-only level, mic p50 | ${stats(n.attenuationDb.mic)} |`,
  ];
  return n.attenuationDb.aec3.n === 0 ? rows : [...rows, `| Near-end attenuation dB in double talk against the none owner-only level, aec3 p50 | ${stats(n.attenuationDb.aec3)} |`];
}

function markdown(r: RunReport): string {
  const b = r.barge;
  return [
    `# rig score: ${r.run}`,
    "",
    `Condition ${r.condition}, volume ${r.volume.id} (${r.volume.volume}), takes row ${r.row}, seed ${r.seed}, detector VAD ${r.detectorVad ?? "not recorded"}, speech share VAD ${r.vad ?? "none"}.`,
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
    ...vpRows(r),
    ...nearEndRows(r.nearEnd),
    "",
  ].join("\n");
}

function speechFor(row: string | null, rule: BargeRule, deps: ScoreDeps, env: Env): TakeScoreDeps["speech"] {
  if (row === null) return undefined;
  return deps.speech ?? sileroSpeech(vadRow(rule, row), env);
}

/** The bypass run: the one named, or the scored run itself when it is the `none` run. */
function bypassDir(opts: ScoreOptions, meta: RunTakes): string | undefined {
  return opts.bypass ?? (meta.condition === "none" ? opts.run : undefined);
}

async function rigScore(opts: ScoreOptions, deps: ScoreDeps): Promise<void> {
  const env = deps.env ?? process.env;
  const rule = readBargeRule(opts.rule);
  const duckDb = readTakesRule(opts.takesRule).actuation.duck.db;
  const meta = await readRunTakes(opts.run);
  const vad = await scoringVad(opts.run, meta, opts.vad, rule, deps.write);
  const clip = deps.clip ?? corpusClip(env);
  const from = bypassDir(opts, meta);
  const bypass = from === undefined ? undefined : await readBypass(from, meta, rule, clip);
  const takeDeps: TakeScoreDeps = { clip, speech: speechFor(vad.row, rule, deps, env), bypass: (id) => bypass?.twins.get(id) };
  const scores: TakeScore[] = [];
  const missing: string[] = [];
  for (const { id } of meta.takes) {
    if (existsSync(join(opts.run, id, "take.json"))) scores.push(await scoreTake(join(opts.run, id), rule, duckDb, takeDeps));
    else missing.push(id);
  }
  const run = basename(opts.run);
  const report = buildReport({ meta, run, vad, bypass }, scores, missing, rule.score);
  const out = join(opts.out, run);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(out, "report.md"), markdown(report));
  deps.write(`rig score ${run}: ${report.takes.scored} takes scored, ${report.takes.void.length} void, ${missing.length} missing`);
}

export function addScoreCommand(rig: Command, deps: ScoreDeps): void {
  rig
    .command("score")
    .description("Score a rig run: barge-in latency and misses, residual echo and near-end attenuation, as numbers and take ids only")
    .requiredOption("--run <dir>", "a run directory written by rig run")
    .requiredOption("--out <dir>", "results folder; the report goes in a subfolder named after the run")
    .option("--vad <row>", "VAD row for the speech-like residual: the takes' recorded row (default), the same id, or none")
    .option("--bypass <dir>", "the none run at the same volume: VP's witness-based ERLE and the near-end reference (default: the run itself when it is none)")
    .option("--rule <file>", "barge-in rule file")
    .option("--takes-rule <file>", "takes rule file, for the duck gain")
    .action((opts: ScoreOptions) => rigScore(opts, deps));
}
