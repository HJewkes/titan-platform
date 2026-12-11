import { latencyStats, scoreClip, type Clip, type ClipScore, type LatencyStats, type ReplayEvent } from "@titan-design/media-replay";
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
}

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

function setRow(set: string, origin: Origin, scored: readonly Scored[]): SetRow {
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
  };
}

/** One row per set and origin, from every clip the log names; a clip the manifest lacks is an error. */
export function scoreSets(clips: readonly Clip[], byClip: ReadonlyMap<string, readonly ReplayEvent[]>, terms: readonly Term[]): SetRow[] {
  const known = new Map(clips.map((clip) => [clip.id, clip]));
  const groups = new Map<string, { set: string; origin: Origin; scored: Scored[] }>();
  for (const [id, events] of byClip) {
    const clip = known.get(id);
    if (!clip) throw new Error(`the log names clip ${id}, which the manifest does not list`);
    const origin = originOf(clip);
    const key = `${clip.set}\0${origin}`;
    const group = groups.get(key) ?? { set: clip.set, origin, scored: [] };
    group.scored.push({ clip, events, score: scoreClip(clip, events, { terms }) });
    groups.set(key, group);
  }
  return [...groups.values()].map(({ set, origin, scored }) => setRow(set, origin, scored));
}
