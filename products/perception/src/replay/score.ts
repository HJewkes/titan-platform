import { classifierDecisions, endpointClassifierScore, latencyStats, scoreClip, vadScore, type Clip, type ClipScore, type LatencyStats, type ReplayEvent, type ScoreClipOptions, type VadScore } from "@titan-design/media-replay";
import type { Term } from "@titan-design/speech-stt";
import type { SegmenterOpts } from "@titan-design/speech-vad";
import { poolKeyword, type PooledKeyword } from "./score-keyword.js";
import { poolSegments, segmentVadScore, type PooledSegments } from "./vad-segments.js";

/** Generated speech flatters STT and turn-end scores, so generated and human clips are never pooled. */
type Origin = "generated" | "human";

export interface SetRow {
  set: string;
  origin: Origin;
  clips: number;
  /** Pooled WER (all errors over all reference words); absent when the pipeline emitted no `final` text. */
  wer?: number;
  termRecall?: number;
  endOfTurnRecall?: number;
  /** Clip-level complete/incomplete labels (st-eot) against the pipeline's own last classifier decision per clip. */
  endpointClassifier?: PooledEndpoint | NoClassifier;
  earlyCloses: number;
  pauses: number;
  latencyMs: LatencyStats;
  wakesPerHour: number;
  latenessP99Ms: number | undefined;
  /** Each of these is present only when some clip in the row had what it scores. */
  transcript?: { firstPartialMs: LatencyStats; finalMs: LatencyStats };
  vad?: PooledVad;
  keyword?: PooledKeyword;
  resources?: PooledResources;
  /** Set by `bench tts` only: its rows are replies, not clips, and carry none of the replay scores. */
  tts?: TtsMetrics;
  /** Set by `bench speaker` only: one row per speaker rule row, its set named after that row. */
  speaker?: SpeakerMetrics;
}

interface SpeakerMetrics {
  speakers: number;
  /** Enrolled speakers with no impostor clip, left out of the pooled figures. */
  unmeasured: string[];
  targetTrials: number;
  impostorTrials: number;
  /** Held-out owner acceptance the thresholds were set at. */
  acceptance: number;
  rejection: number | undefined;
  meanEer: number | undefined;
}

interface TtsMetrics {
  replies: number;
  failed: number;
  firstAudioMs: LatencyStats;
  rtf: LatencyStats;
  underruns: number;
  underrunMs: number;
}

/** The top-level figures are per frame: each chunk's raw probability against `vadThreshold`. */
interface PooledVad {
  speechRecall: number | undefined;
  falseSpeechRate: number | undefined;
  falseOnsets: number;
  nonSpeechHours: number;
  falseOnsetsPerHour: number | undefined;
  endDelayMs: LatencyStats;
  /** The same probabilities through the row's own segmenter; absent from reports written before it existed. */
  segments?: PooledSegments;
}

/** Labelled clips scored by a pipeline with no end-of-turn classifier: an endpoint there is a timer, not a decision. */
interface NoClassifier {
  n: number;
  notApplicable: true;
}

interface PooledEndpoint {
  n: number;
  correct: number;
  accuracy: number;
  /** Wilson 95% interval on the accuracy. */
  accuracyLow95: number;
  accuracyHigh95: number;
  precision: number | undefined;
  recall: number | undefined;
}

interface PooledResources {
  cpuPct: LatencyStats;
  rssPeakMb: number | undefined;
  childCpuPct?: LatencyStats;
  childRssPeakMb?: number;
  loadMs?: number;
}

interface ScoreSetsOptions {
  vadThreshold?: number;
  /** The run's segmenter settings, replayed over its `vad` probabilities; the segmenter's defaults when unset. */
  segmenter?: SegmenterOpts;
  /** Set to score keywords on every clip, so clips with no wake still count their hours. */
  keywordWindowUs?: number;
  /** The wake phrases the run listens for, from its keywords row; recall is reported per phrase. */
  phrases?: readonly string[];
  /** From the pipeline's kind; when unset (a log from elsewhere), whether the log holds any `endpoint`. */
  endpointer?: boolean;
  /** From the pipeline's kind; when unset, whether the log holds any classifier decision. */
  classifier?: boolean;
}

/** media-replay's own default keyword window, used when a run has wakes but no params row set one. */
const KEYWORD_WINDOW_US = 1_500_000;
const DEFAULT_VAD_THRESHOLD = 0.5;
const Z_95 = 1.959964;

const originOf = (clip: Clip): Origin => (clip.source.type === "generated" ? "generated" : "human");

/** Linear-interpolated percentile, `undefined` for no values. */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = p * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (rank - lo);
}

/** How late each frame went out, in ms; zero throughout for a run that was not paced. */
export function latenessMs(events: readonly ReplayEvent[]): number[] {
  return events.flatMap((e) => {
    const ns = e.attrs?.lateness_ns;
    return e.kind === "frame" && typeof ns === "string" ? [Number(BigInt(ns)) / 1e6] : [];
  });
}

interface Scored {
  clip: Clip;
  score: ClipScore;
  events: readonly ReplayEvent[];
}

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);
const ratio = (n: number, d: number): number | undefined => (d === 0 ? undefined : n / d);

/** A pipeline that is no endpointer (kws on gen-keyword) has its turns left unscored rather than read as 0% recall. */
function poolTurns(scored: readonly Scored[], endpointer: boolean) {
  const turns = endpointer ? scored.flatMap((s) => (s.score.turnEnds ? [s.score.turnEnds] : [])) : [];
  return {
    endOfTurnRecall: ratio(sum(turns.map((t) => t.hits)), sum(turns.map((t) => t.completeTurns))),
    earlyCloses: sum(turns.map((t) => t.earlyCloses)),
    pauses: sum(turns.map((t) => t.pauses)),
    latencyMs: latencyStats(turns.flatMap((t) => t.latencyMs)),
  };
}

function poolText(scored: readonly Scored[]): Pick<SetRow, "wer" | "termRecall"> {
  const out: Pick<SetRow, "wer" | "termRecall"> = {};
  const transcribed = scored.some((s) => s.events.some((e) => e.kind === "final"));
  const wers = scored.flatMap((s) => (s.score.wer ? [s.score.wer] : []));
  const errors = sum(wers.map((w) => w.substitutions + w.deletions + w.insertions));
  const wer = transcribed ? ratio(errors, sum(wers.map((w) => w.refWords))) : undefined;
  if (wer !== undefined) out.wer = wer;
  const terms = scored.flatMap((s) => s.score.terms?.terms ?? []);
  const recall = transcribed ? ratio(terms.filter((t) => t.heard).length, terms.length) : undefined;
  if (recall !== undefined) out.termRecall = recall;
  return out;
}

function poolTranscript(scored: readonly Scored[]): SetRow["transcript"] {
  const all = scored.flatMap((s) => (s.score.transcript ? [s.score.transcript] : []));
  if (all.length === 0) return undefined;
  const stats = (pick: (t: (typeof all)[number]) => number | undefined) => latencyStats(all.flatMap((t) => (pick(t) === undefined ? [] : [pick(t)!])));
  return { firstPartialMs: stats((t) => t.firstPartialMs), finalMs: stats((t) => t.finalMs) };
}

/**
 * A noise bed has no `turns` label but still counts its false onsets, scored as all non-speech. A speech clip
 * with no `turns` label (ls-read, st-eot) is left out: scoring its speech as non-speech would invent false onsets.
 */
function clipVad(s: Scored, threshold: number): VadScore | undefined {
  const { turns, noise } = s.clip.labels;
  return s.score.vad ?? (turns === undefined && noise !== undefined ? vadScore([], s.events, { threshold }) : undefined);
}

/** The clips `clipVad` scores, with the same turns: none on a noise bed. */
function clipSegments(s: Scored, segmenter: SegmenterOpts) {
  const { turns, noise } = s.clip.labels;
  const scoredTurns = turns ?? (noise === undefined ? undefined : []);
  return scoredTurns && segmentVadScore(scoredTurns, s.events, segmenter);
}

function poolVad(scored: readonly Scored[], options: PoolOptions): PooledVad | undefined {
  const all = scored.flatMap((s) => clipVad(s, options.vadThreshold) ?? []);
  if (all.length === 0) return undefined;
  const total = (pick: (v: VadScore) => number) => sum(all.map(pick));
  const nonSpeechHours = total((v) => v.nonSpeechHours);
  const segments = poolSegments(scored.flatMap((s) => clipSegments(s, options.segmenter) ?? []), nonSpeechHours);
  return {
    ...(segments && { segments }),
    speechRecall: ratio(total((v) => v.speechHits), total((v) => v.speechFrames)),
    falseSpeechRate: ratio(total((v) => v.falseFrames), total((v) => v.nonSpeechFrames)),
    falseOnsets: total((v) => v.falseOnsets),
    nonSpeechHours,
    falseOnsetsPerHour: ratio(total((v) => v.falseOnsets), nonSpeechHours),
    endDelayMs: latencyStats(all.flatMap((v) => v.endDelayMs)),
  };
}

/** Wilson score interval: unlike the normal one it stays inside [0, 1] at 0 or n correct. */
function wilson95(correct: number, n: number): [number, number] {
  const p = correct / n;
  const z2 = Z_95 * Z_95;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z_95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

function poolEndpoint(scored: readonly Scored[], classifier: boolean): PooledEndpoint | NoClassifier | undefined {
  const outcomes = scored.flatMap((s) => (s.score.endpoint ? [s.score.endpoint] : []));
  if (outcomes.length === 0) return undefined;
  if (!classifier) return { n: outcomes.length, notApplicable: true };
  const correct = outcomes.filter((o) => o === "tp" || o === "tn").length;
  const [accuracyLow95, accuracyHigh95] = wilson95(correct, outcomes.length);
  const { precision, recall } = endpointClassifierScore(outcomes);
  return { n: outcomes.length, correct, accuracy: correct / outcomes.length, accuracyLow95, accuracyHigh95, precision, recall };
}

function noteValues(scored: readonly Scored[], key: string): number[] {
  return scored.flatMap((s) => s.events.flatMap((e) => (e.kind === "note" && typeof e.attrs?.[key] === "number" ? [e.attrs[key]] : [])));
}

const peakMb = (bytes: readonly number[]): number | undefined => (bytes.length === 0 ? undefined : Math.max(...bytes) / 2 ** 20);

function poolResources(scored: readonly Scored[]): PooledResources | undefined {
  const cpu = noteValues(scored, "cpu");
  const load = noteValues(scored, "load_ms");
  if (cpu.length === 0 && load.length === 0) return undefined;
  const childCpu = noteValues(scored, "child_cpu");
  const childRssPeakMb = peakMb(noteValues(scored, "child_rss"));
  return {
    cpuPct: latencyStats(cpu),
    rssPeakMb: peakMb(noteValues(scored, "rss")),
    ...(childCpu.length > 0 ? { childCpuPct: latencyStats(childCpu) } : {}),
    ...(childRssPeakMb === undefined ? {} : { childRssPeakMb }),
    ...(load.length > 0 ? { loadMs: sum(load) } : {}),
  };
}

interface PoolOptions {
  vadThreshold: number;
  segmenter: SegmenterOpts;
  keywordWindowUs: number;
  endpointer: boolean;
  classifier: boolean;
  phrases?: readonly string[];
}

function setRow(set: string, origin: Origin, scored: readonly Scored[], options: PoolOptions): SetRow {
  const hours = sum(scored.map((s) => s.clip.format.durationUs)) / 3_600_000_000;
  const wakes = sum(scored.map((s) => s.events.filter((e) => e.kind === "wake").length));
  return {
    set,
    origin,
    clips: scored.length,
    ...poolText(scored),
    ...poolTurns(scored, options.endpointer),
    wakesPerHour: hours > 0 ? wakes / hours : 0,
    latenessP99Ms: percentile(scored.flatMap((s) => latenessMs(s.events)), 0.99),
    ...poolBench(scored, options),
  };
}

function poolBench(scored: readonly Scored[], options: PoolOptions): Pick<SetRow, "endpointClassifier" | "transcript" | "vad" | "keyword" | "resources"> {
  const endpointClassifier = poolEndpoint(scored, options.classifier);
  const transcript = poolTranscript(scored);
  const vad = poolVad(scored, options);
  const keyword = poolKeyword(scored, { windowUs: options.keywordWindowUs, ...(options.phrases && { phrases: options.phrases }) });
  const resources = poolResources(scored);
  return { ...(endpointClassifier && { endpointClassifier }), ...(transcript && { transcript }), ...(vad && { vad }), ...(keyword && { keyword }), ...(resources && { resources }) };
}

/** Keywords are scored on every clip once the run is a keyword run, so a silent clip still counts its hours. */
function clipOptions(clips: readonly Clip[], byClip: ReadonlyMap<string, readonly ReplayEvent[]>, terms: readonly Term[], options: ScoreSetsOptions) {
  const wakes = [...byClip.values()].some((events) => events.some((e) => e.kind === "wake"));
  const labelled = clips.some((c) => byClip.has(c.id) && c.labels.events?.some((e) => e.kind === "keyword"));
  const keywordWindowUs = options.keywordWindowUs ?? (wakes || labelled ? KEYWORD_WINDOW_US : undefined);
  const { vadThreshold, phrases } = options;
  return {
    terms,
    ...(vadThreshold === undefined ? {} : { vadThreshold }),
    ...(keywordWindowUs === undefined ? {} : { keywordWindowUs }),
    ...(phrases && { keywordPhrases: phrases }),
  };
}

interface Group {
  set: string;
  origin: Origin;
  scored: Scored[];
}

function groupBySetAndOrigin(clips: readonly Clip[], byClip: ReadonlyMap<string, readonly ReplayEvent[]>, scoring: ScoreClipOptions): Group[] {
  const known = new Map(clips.map((clip) => [clip.id, clip]));
  const groups = new Map<string, Group>();
  for (const [id, events] of byClip) {
    const clip = known.get(id);
    if (!clip) throw new Error(`the log names clip ${id}, which the manifest does not list`);
    const origin = originOf(clip);
    const key = `${clip.set}\0${origin}`;
    const group = groups.get(key) ?? { set: clip.set, origin, scored: [] };
    group.scored.push({ clip, events, score: scoreClip(clip, events, scoring) });
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** One row per set and origin, from every clip the log names; a clip the manifest lacks is an error. */
export function scoreSets(clips: readonly Clip[], byClip: ReadonlyMap<string, readonly ReplayEvent[]>, terms: readonly Term[], options: ScoreSetsOptions = {}): SetRow[] {
  const scoring = clipOptions(clips, byClip, terms, options);
  const logs = [...byClip.values()];
  const pool: PoolOptions = {
    endpointer: options.endpointer ?? logs.some((events) => events.some((e) => e.kind === "endpoint")),
    classifier: options.classifier ?? logs.some((events) => classifierDecisions(events).length > 0),
    vadThreshold: options.vadThreshold ?? DEFAULT_VAD_THRESHOLD,
    segmenter: options.segmenter ?? {},
    keywordWindowUs: scoring.keywordWindowUs ?? KEYWORD_WINDOW_US,
    ...(options.phrases && { phrases: options.phrases }),
  };
  return groupBySetAndOrigin(clips, byClip, scoring).map(({ set, origin, scored }) => setRow(set, origin, scored, pool));
}
