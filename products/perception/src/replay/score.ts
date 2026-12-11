import { latencyStats, scoreClip, vadScore, type Clip, type ClipScore, type LatencyStats, type ReplayEvent, type VadScore } from "@titan-design/media-replay";
import type { Term } from "@titan-design/speech-stt";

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
}

export interface PooledVad {
  speechRecall: number | undefined;
  falseSpeechRate: number | undefined;
  falseOnsets: number;
  nonSpeechHours: number;
  falseOnsetsPerHour: number | undefined;
  endDelayMs: LatencyStats;
}

export interface PooledKeyword {
  spoken: number;
  hits: number;
  falseAccepts: number;
  hours: number;
  falseAcceptsPerHour: number;
  /** One-sided 95% Poisson bound, so zero false accepts in a few hours never reads as a bare 0. */
  falseAcceptsPerHourUpper95: number;
}

export interface PooledResources {
  cpuPct: LatencyStats;
  rssPeakMb: number | undefined;
  childCpuPct?: LatencyStats;
  childRssPeakMb?: number;
  loadMs?: number;
}

export interface ScoreSetsOptions {
  vadThreshold?: number;
  /** Set to score keywords on every clip, so clips with no wake still count their hours. */
  keywordWindowUs?: number;
}

/** media-replay's own default keyword window, used when a run has wakes but no params row set one. */
const KEYWORD_WINDOW_US = 1_500_000;
const DEFAULT_VAD_THRESHOLD = 0.5;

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

function poolTurns(scored: readonly Scored[]) {
  const turns = scored.flatMap((s) => (s.score.turnEnds ? [s.score.turnEnds] : []));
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

/** A clip with no `turns` label (a noise bed) still counts its false onsets, scored as all non-speech. */
function clipVad(s: Scored, threshold: number): VadScore | undefined {
  return s.score.vad ?? (s.clip.labels.turns ? undefined : vadScore([], s.events, { threshold }));
}

function poolVad(scored: readonly Scored[], threshold: number): PooledVad | undefined {
  const all = scored.flatMap((s) => clipVad(s, threshold) ?? []);
  if (all.length === 0) return undefined;
  const total = (pick: (v: VadScore) => number) => sum(all.map(pick));
  const nonSpeechHours = total((v) => v.nonSpeechHours);
  return {
    speechRecall: ratio(total((v) => v.speechHits), total((v) => v.speechFrames)),
    falseSpeechRate: ratio(total((v) => v.falseFrames), total((v) => v.nonSpeechFrames)),
    falseOnsets: total((v) => v.falseOnsets),
    nonSpeechHours,
    falseOnsetsPerHour: ratio(total((v) => v.falseOnsets), nonSpeechHours),
    endDelayMs: latencyStats(all.flatMap((v) => v.endDelayMs)),
  };
}

function poissonCdf(k: number, lambda: number): number {
  let logFactorial = 0;
  let total = 0;
  for (let i = 0; i <= k; i++) {
    if (i > 0) logFactorial += Math.log(i);
    total += Math.exp(-lambda + (i === 0 ? 0 : i * Math.log(lambda)) - logFactorial);
  }
  return total;
}

/** The rate whose chance of `k` or fewer events is 5%: 3.0 for none, the rule of three. */
export function poissonUpper95(k: number): number {
  let lo = k;
  let hi = k + 10 * Math.sqrt(k + 1) + 10;
  for (let step = 0; step < 60; step++) {
    const mid = (lo + hi) / 2;
    if (poissonCdf(k, mid) > 0.05) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function poolKeyword(scored: readonly Scored[]): PooledKeyword | undefined {
  const all = scored.flatMap((s) => (s.score.keyword ? [s.score.keyword] : []));
  if (all.length === 0) return undefined;
  const falseAccepts = sum(all.map((k) => k.falseAccepts));
  const hours = sum(all.map((k) => k.hours));
  return {
    spoken: sum(all.map((k) => k.spoken)),
    hits: sum(all.map((k) => k.hits)),
    falseAccepts,
    hours,
    falseAcceptsPerHour: falseAccepts / hours,
    falseAcceptsPerHourUpper95: poissonUpper95(falseAccepts) / hours,
  };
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

function setRow(set: string, origin: Origin, scored: readonly Scored[], options: ScoreSetsOptions): SetRow {
  const hours = sum(scored.map((s) => s.clip.format.durationUs)) / 3_600_000_000;
  const wakes = sum(scored.map((s) => s.events.filter((e) => e.kind === "wake").length));
  return {
    set,
    origin,
    clips: scored.length,
    ...poolText(scored),
    ...poolTurns(scored),
    wakesPerHour: hours > 0 ? wakes / hours : 0,
    latenessP99Ms: percentile(scored.flatMap((s) => latenessMs(s.events)), 0.99),
    ...poolBench(scored, options),
  };
}

function poolBench(scored: readonly Scored[], options: ScoreSetsOptions): Pick<SetRow, "transcript" | "vad" | "keyword" | "resources"> {
  const transcript = poolTranscript(scored);
  const vad = poolVad(scored, options.vadThreshold ?? DEFAULT_VAD_THRESHOLD);
  const keyword = poolKeyword(scored);
  const resources = poolResources(scored);
  return { ...(transcript && { transcript }), ...(vad && { vad }), ...(keyword && { keyword }), ...(resources && { resources }) };
}

/** Keywords are scored on every clip once the run is a keyword run, so a silent clip still counts its hours. */
function clipOptions(clips: readonly Clip[], byClip: ReadonlyMap<string, readonly ReplayEvent[]>, terms: readonly Term[], options: ScoreSetsOptions) {
  const wakes = [...byClip.values()].some((events) => events.some((e) => e.kind === "wake"));
  const labelled = clips.some((c) => byClip.has(c.id) && c.labels.events?.some((e) => e.kind === "keyword"));
  const keywordWindowUs = options.keywordWindowUs ?? (wakes || labelled ? KEYWORD_WINDOW_US : undefined);
  const { vadThreshold } = options;
  return { terms, ...(vadThreshold === undefined ? {} : { vadThreshold }), ...(keywordWindowUs === undefined ? {} : { keywordWindowUs }) };
}

/** One row per set and origin, from every clip the log names; a clip the manifest lacks is an error. */
export function scoreSets(clips: readonly Clip[], byClip: ReadonlyMap<string, readonly ReplayEvent[]>, terms: readonly Term[], options: ScoreSetsOptions = {}): SetRow[] {
  const scoring = clipOptions(clips, byClip, terms, options);
  const known = new Map(clips.map((clip) => [clip.id, clip]));
  const groups = new Map<string, { set: string; origin: Origin; scored: Scored[] }>();
  for (const [id, events] of byClip) {
    const clip = known.get(id);
    if (!clip) throw new Error(`the log names clip ${id}, which the manifest does not list`);
    const origin = originOf(clip);
    const key = `${clip.set}\0${origin}`;
    const group = groups.get(key) ?? { set: clip.set, origin, scored: [] };
    group.scored.push({ clip, events, score: scoreClip(clip, events, scoring) });
    groups.set(key, group);
  }
  return [...groups.values()].map(({ set, origin, scored }) => setRow(set, origin, scored, options));
}
