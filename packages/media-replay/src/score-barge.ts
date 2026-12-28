import { latencyStats, type LatencyStats } from "./score.js";
import type { ReplySpan } from "./score-echo.js";

export type BargeTakeKind = "interruption" | "stop-word" | "backchannel" | "reply-only";

export interface BargeTake {
  kind: BargeTakeKind;
  /** Where the reply plays, on the scoring clock. */
  reply: ReplySpan;
  /** Owner speech onset on the scoring clock; required for every kind but `reply-only`. */
  onsetUs?: number;
  /** Instants the reply reached the duck gain, and reached zero gain. */
  ducksUs: readonly number[];
  stopsUs: readonly number[];
}

export interface BargeOptions {
  /** A duck later than this after onset is missed. */
  duckWindowUs: number;
  /** A stop later than this after onset is missed. */
  stopWindowUs: number;
  /** A duck or stop this close before onset still answers it; earlier ones are false. */
  preOnsetUs: number;
}

/** A proportion with its Wilson 95% interval. */
export interface Proportion {
  count: number;
  trials: number;
  rate: number;
  lower: number;
  upper: number;
}

/** Events per minute with an exact one-sided 95% Poisson upper bound, which stays above zero at a count of zero. */
export interface PerMinute {
  count: number;
  minutes: number;
  perMinute: number;
  upperPerMinute: number;
}

export interface InterruptionScore {
  takes: number;
  /** Takes stopped before the onset window; left out of the missed counts and latencies. */
  preEmpted: number;
  missedDuck: Proportion | undefined;
  missedStop: Proportion | undefined;
  duckLatencyMs: LatencyStats;
  stopLatencyMs: LatencyStats;
}

export interface BackchannelScore {
  takes: number;
  stopped: number;
  ducked: number;
  ignored: number;
}

export interface BargeInScore {
  interruption: InterruptionScore;
  /** A stop-word take whose first stop misses the duck window is a missed barge-in, counted in `missedDuck`. */
  stopWord: InterruptionScore;
  backchannel: BackchannelScore;
  /** Ducks and stops in reply audio heard before any owner onset window; `undefined` with no such audio. */
  falseDucks: PerMinute | undefined;
  falseStops: PerMinute | undefined;
}

const Z95 = 1.959963984540054;
const UPPER_TAIL = 0.05;
const US_PER_MINUTE = 60_000_000;

function wilson(count: number, trials: number): Proportion | undefined {
  if (trials === 0) return undefined;
  const rate = count / trials;
  const z2n = (Z95 * Z95) / trials;
  const centre = (rate + z2n / 2) / (1 + z2n);
  const half = (Z95 / (1 + z2n)) * Math.sqrt((rate * (1 - rate)) / trials + z2n / (4 * trials));
  return { count, trials, rate, lower: count === 0 ? 0 : centre - half, upper: count === trials ? 1 : centre + half };
}

function poissonCdf(count: number, mean: number): number {
  let term = Math.exp(-mean);
  let sum = term;
  for (let k = 1; k <= count; k++) sum += (term *= mean / k);
  return sum;
}

/** The mean whose chance of `count` or fewer events is 5%, by bisection. */
function poissonUpper(count: number): number {
  let lo = 0;
  let hi = count + 10 + 10 * Math.sqrt(count + 1);
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (poissonCdf(count, mid) > UPPER_TAIL) lo = mid;
    else hi = mid;
  }
  return hi;
}

function perMinute(count: number, exposureUs: number): PerMinute | undefined {
  const minutes = exposureUs / US_PER_MINUTE;
  if (minutes <= 0) return undefined;
  return { count, minutes, perMinute: count / minutes, upperPerMinute: poissonUpper(count) / minutes };
}

/** Reply audio that no owner onset window covers: all of a reply-only take, the stretch before the window otherwise. */
function exposure(take: BargeTake, options: BargeOptions): ReplySpan {
  if (take.kind === "reply-only") return take.reply;
  return { t0_us: take.reply.t0_us, t1_us: Math.min(take.reply.t1_us, onsetOf(take) - options.preOnsetUs) };
}

function onsetOf(take: BargeTake): number {
  if (take.onsetUs === undefined) throw new Error(`a ${take.kind} take needs onsetUs`);
  return take.onsetUs;
}

/** Signed microseconds from onset to the first instant inside `[onset - preOnsetUs, onset + windowUs]`. */
function answer(instants: readonly number[], onset: number, windowUs: number, preOnsetUs: number): number | undefined {
  const hit = instants.filter((t) => t >= onset - preOnsetUs && t <= onset + windowUs).sort((a, b) => a - b)[0];
  return hit === undefined ? undefined : hit - onset;
}

function preEmpted(take: BargeTake, options: BargeOptions): boolean {
  return take.stopsUs.some((t) => t < onsetOf(take) - options.preOnsetUs);
}

function interruptionScore(takes: readonly BargeTake[], options: BargeOptions, duckBy: "duck" | "stop"): InterruptionScore {
  const live = takes.filter((take) => !preEmpted(take, options));
  const ducks: number[] = [];
  const stops: number[] = [];
  let missedDucks = 0;
  let missedStops = 0;
  for (const take of live) {
    const onset = onsetOf(take);
    const duck = answer(duckBy === "duck" ? take.ducksUs : take.stopsUs, onset, options.duckWindowUs, options.preOnsetUs);
    const stop = answer(take.stopsUs, onset, options.stopWindowUs, options.preOnsetUs);
    if (duck === undefined) missedDucks++;
    else ducks.push(duck / 1000);
    if (stop === undefined) missedStops++;
    else stops.push(stop / 1000);
  }
  return {
    takes: takes.length,
    preEmpted: takes.length - live.length,
    missedDuck: wilson(missedDucks, live.length),
    missedStop: wilson(missedStops, live.length),
    duckLatencyMs: latencyStats(duckBy === "duck" ? ducks : []),
    stopLatencyMs: latencyStats(stops),
  };
}

function backchannelScore(takes: readonly BargeTake[], options: BargeOptions): BackchannelScore {
  const score: BackchannelScore = { takes: takes.length, stopped: 0, ducked: 0, ignored: 0 };
  for (const take of takes) {
    const onset = onsetOf(take);
    if (answer(take.stopsUs, onset, options.stopWindowUs, options.preOnsetUs) !== undefined) score.stopped++;
    else if (answer(take.ducksUs, onset, options.duckWindowUs, options.preOnsetUs) !== undefined) score.ducked++;
    else score.ignored++;
  }
  return score;
}

function falseRates(takes: readonly BargeTake[], options: BargeOptions): Pick<BargeInScore, "falseDucks" | "falseStops"> {
  let exposureUs = 0;
  let ducks = 0;
  let stops = 0;
  for (const take of takes) {
    const span = exposure(take, options);
    const inside = (t: number) => t >= span.t0_us && t < span.t1_us;
    exposureUs += Math.max(0, span.t1_us - span.t0_us);
    ducks += take.ducksUs.filter(inside).length;
    stops += take.stopsUs.filter(inside).length;
  }
  return { falseDucks: perMinute(ducks, exposureUs), falseStops: perMinute(stops, exposureUs) };
}

/**
 * Scores barge-in takes on one clock: missed ducks and stops with Wilson intervals, duck and stop
 * latency through `latencyStats`, and false ducks and stops per minute of reply audio.
 */
export function bargeInScore(takes: readonly BargeTake[], options: BargeOptions): BargeInScore {
  const ofKind = (kind: BargeTakeKind) => takes.filter((take) => take.kind === kind);
  return {
    interruption: interruptionScore(ofKind("interruption"), options, "duck"),
    stopWord: interruptionScore(ofKind("stop-word"), options, "stop"),
    backchannel: backchannelScore(ofKind("backchannel"), options),
    ...falseRates(takes, options),
  };
}
