import { termRecall, wordErrorRate, type Term, type TermRecall, type WordErrorRate } from "@titan-design/speech-stt";
import type { Clip, Labels, ReplayEvent } from "./schemas.js";
import { keywordScore, type KeywordScore } from "./score-keyword.js";
import { transcriptLatency, type TranscriptLatency } from "./score-transcript.js";
import { vadScore, type VadScore } from "./score-vad.js";

type TurnLabel = NonNullable<Labels["turns"]>[number];

export interface TurnEndScore {
  /** Complete turns closed by an endpoint, over complete turns; `undefined` with none labelled. */
  recall: number | undefined;
  /** Pauses with an endpoint inside the gap, over pauses; `undefined` with none labelled. */
  earlyCloseRate: number | undefined;
  hits: number;
  completeTurns: number;
  earlyCloses: number;
  pauses: number;
  /** Signed, per hit: endpoint `host_ns` minus that of the frame carrying `t1_us`. Negative is early. */
  latencyMs: number[];
}

export interface LatencyStats {
  n: number;
  p10: number | undefined;
  p50: number | undefined;
  p90: number | undefined;
  p95: number | undefined;
}

export interface WakeRates {
  wakesPerHour: number;
  /** Every wake counts as false on a clip labelled `addressed: false`; otherwise 0. */
  falseWakesPerHour: number;
}

export type EndpointOutcome = "tp" | "fp" | "fn" | "tn";

export interface ClipScore {
  clipId: string;
  wer?: WordErrorRate;
  terms?: TermRecall;
  turnEnds?: TurnEndScore;
  wakes: WakeRates;
  /** Present when the clip carries a clip-level `endpoint` label; predicted is the clip's last classifier decision. */
  endpoint?: EndpointOutcome;
  /** Present with labelled turns and a `partial` or `final` event. */
  transcript?: TranscriptLatency;
  /** Present with labelled turns (`[]` for a clip with no speech) and `vad` events. */
  vad?: VadScore;
  /** Present with labelled `keyword` events, a `wake` naming a phrase, or `keywordWindowUs` set. */
  keyword?: KeywordScore;
}

export interface ScoreClipOptions {
  matchWindowUs?: number;
  /** Aliases per term; a labelled term with no entry here matches only itself. */
  terms?: readonly Term[];
  /** Speech probability at or above which a `vad` frame counts as speech; default 0.5. */
  vadThreshold?: number;
  /** How far a `wake` may be from its labelled keyword; default 1.5 s. */
  keywordWindowUs?: number;
  /** The phrases the pipeline listens for; a wake inside any other labelled phrase is no false accept. */
  keywordPhrases?: readonly string[];
}

const US_PER_HOUR = 3_600_000_000;
const DEFAULT_MATCH_WINDOW_US = 200_000;
const DEFAULT_VAD_THRESHOLD = 0.5;
const DEFAULT_KEYWORD_WINDOW_US = 1_500_000;

const ofKind = (events: readonly ReplayEvent[], kind: ReplayEvent["kind"]) => events.filter((e) => e.kind === kind);

/** The host time of the last audio frame starting at or before `t_us`, i.e. the frame that carried it. */
function carryingFrameNs(frames: readonly ReplayEvent[], t_us: number): bigint | undefined {
  let found: ReplayEvent | undefined;
  for (const frame of frames) {
    if (frame.attrs?.track === "audio" && frame.clip_t_us <= t_us) found = frame;
  }
  return found ? BigInt(found.host_ns) : undefined;
}

function nextStartUs(turns: readonly TurnLabel[], i: number): number {
  return turns[i + 1]?.t0_us ?? Number.POSITIVE_INFINITY;
}

/**
 * A `complete` turn is a hit when the first endpoint at or after `t1_us - matchWindowUs` falls
 * before the next turn starts. An endpoint inside the gap after a `pause` turn is an early close.
 */
export function scoreTurnEnds(
  turns: readonly TurnLabel[],
  events: readonly ReplayEvent[],
  options: { matchWindowUs: number },
): TurnEndScore {
  const endpoints = ofKind(events, "endpoint");
  const frames = ofKind(events, "frame");
  const score: TurnEndScore = { recall: undefined, earlyCloseRate: undefined, hits: 0, completeTurns: 0, earlyCloses: 0, pauses: 0, latencyMs: [] };
  turns.forEach((turn, i) => {
    const next = nextStartUs(turns, i);
    if (turn.end === "pause") {
      score.pauses++;
      if (endpoints.some((e) => e.clip_t_us >= turn.t1_us && e.clip_t_us < next)) score.earlyCloses++;
      return;
    }
    score.completeTurns++;
    const endpoint = endpoints.find((e) => e.clip_t_us >= turn.t1_us - options.matchWindowUs);
    if (!endpoint || endpoint.clip_t_us >= next) return;
    score.hits++;
    const frameNs = carryingFrameNs(frames, turn.t1_us);
    if (frameNs !== undefined) score.latencyMs.push(Number(BigInt(endpoint.host_ns) - frameNs) / 1e6);
  });
  score.recall = ratio(score.hits, score.completeTurns);
  score.earlyCloseRate = ratio(score.earlyCloses, score.pauses);
  return score;
}

function ratio(numerator: number, denominator: number): number | undefined {
  return denominator === 0 ? undefined : numerator / denominator;
}

export function wakesPerHour(events: readonly ReplayEvent[], durationUs: number, addressed: boolean | undefined): WakeRates {
  if (durationUs <= 0) throw new Error("durationUs must be positive to rate wakes per hour");
  const rate = ofKind(events, "wake").length / (durationUs / US_PER_HOUR);
  return { wakesPerHour: rate, falseWakesPerHour: addressed === false ? rate : 0 };
}

/** Linear-interpolated percentiles of signed values; all `undefined` when `values` is empty. */
export function latencyStats(values: readonly number[]): LatencyStats {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number): number | undefined => {
    if (sorted.length === 0) return undefined;
    const rank = p * (sorted.length - 1);
    const lo = Math.floor(rank);
    const hi = Math.min(lo + 1, sorted.length - 1);
    return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (rank - lo);
  };
  return { n: sorted.length, p10: at(0.1), p50: at(0.5), p90: at(0.9), p95: at(0.95) };
}

/** Precision and recall over the clip-level endpoint outcomes of many clips. */
export function endpointClassifierScore(outcomes: readonly EndpointOutcome[]): { precision: number | undefined; recall: number | undefined } {
  const count = (o: EndpointOutcome) => outcomes.filter((x) => x === o).length;
  const tp = count("tp");
  return { precision: ratio(tp, tp + count("fp")), recall: ratio(tp, tp + count("fn")) };
}

/** The recogniser's final text: every `final` event's `attrs.text`, in order, joined by spaces. */
function finalText(events: readonly ReplayEvent[]): string {
  return ofKind(events, "final")
    .map((e) => e.attrs?.text)
    .filter((text): text is string => typeof text === "string")
    .join(" ");
}

/**
 * An end-of-turn classifier logs each decision as a `note` with a boolean `attrs.complete`. An `endpoint`
 * is no decision: a fallback timer or the run's appended tail silence closes every clip in the end.
 */
export function classifierDecisions(events: readonly ReplayEvent[]): boolean[] {
  return ofKind(events, "note").flatMap((e) => (typeof e.attrs?.complete === "boolean" ? [e.attrs.complete] : []));
}

/** The last decision is the one about how the clip ends; a clip with none was never called complete. */
function endpointOutcome(label: boolean, events: readonly ReplayEvent[]): EndpointOutcome {
  const predicted = classifierDecisions(events).at(-1) === true;
  if (label) return predicted ? "tp" : "fn";
  return predicted ? "fp" : "tn";
}

export function scoreClip(clip: Clip, events: readonly ReplayEvent[], options: ScoreClipOptions = {}): ClipScore {
  const { labels } = clip;
  const heard = finalText(events);
  const score: ClipScore = { clipId: clip.id, wakes: wakesPerHour(events, clip.format.durationUs, labels.addressed) };
  if (labels.transcript !== undefined) score.wer = wordErrorRate(labels.transcript, heard);
  if (labels.terms) {
    const aliases = new Map((options.terms ?? []).map((t) => [t.term, t]));
    score.terms = termRecall(labels.terms.map((term) => aliases.get(term) ?? { term, aliases: [term] }), heard);
  }
  if (labels.turns) {
    score.turnEnds = scoreTurnEnds(labels.turns, events, { matchWindowUs: options.matchWindowUs ?? DEFAULT_MATCH_WINDOW_US });
  }
  if (labels.endpoint !== undefined) score.endpoint = endpointOutcome(labels.endpoint, events);
  const transcript = transcriptLatency(clip, events);
  if (transcript) score.transcript = transcript;
  const vad = labels.turns && vadScore(labels.turns, events, { threshold: options.vadThreshold ?? DEFAULT_VAD_THRESHOLD });
  if (vad) score.vad = vad;
  const phrased = ofKind(events, "wake").some((e) => e.attrs?.phrase !== undefined);
  if (options.keywordWindowUs !== undefined || phrased || labels.events?.some((e) => e.kind === "keyword")) {
    const windowUs = options.keywordWindowUs ?? DEFAULT_KEYWORD_WINDOW_US;
    const listensFor = options.keywordPhrases && { listensFor: options.keywordPhrases };
    score.keyword = keywordScore(labels.events ?? [], events, { windowUs, durationUs: clip.format.durationUs, ...listensFor });
  }
  return score;
}
